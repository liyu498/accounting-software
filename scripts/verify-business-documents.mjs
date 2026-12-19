import { chooseConfirmation } from './confirm-dialog.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { unzipSync } from 'fflate'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'

const baseUrl = process.env.DOCUMENT_TEST_URL || 'http://127.0.0.1:1436'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl)
  server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch { /* Starting. */ }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  if (!ready) { await stopProcessTree(server); throw new Error('Document test server did not start') }
}
const browser = await chromium.launch({ headless: true })
fs.mkdirSync('output/playwright', { recursive: true })
try {
  const data = accountingLayoutData()
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await context.addInitScript(data => {
    sessionStorage.setItem('auth_token', crypto.randomUUID())
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    window.__documentCalls = []; window.__documentUnexpected = []; window.__documentCompleted = []
    window.__documentSaved = []
    const records = args => {
      const base = [['DOC-C', '合同', 0.29], ['EXP-E', '业务招待', 0.01], ['RCPT-R', '收款票据', 10], ['EXP-T', '差旅报销', 20]].map(([code, businessType, amount], index) => ({ id: 'document' + index, company_id: args.companyId, period: args.period, business_date: args.period + '-12', document_code: code, business_type: businessType, partner: '登记往来方', owner: '登记经办人', amount, attachment_status: index === 2 ? '已归档' : '待复核', stamp_tax_item: '原登记税目', stamp_tax_rate: 0.0003, voucher_id: null, voucher_number: null, status: '待审核', created_at: '', updated_at: '' }))
      const saved = window.__documentSaved.filter(row => row.company_id === args.companyId && row.period === args.period)
      return [...base.map(row => saved.find(saved => saved.id === row.id) || row), ...saved.filter(row => !base.some(base => base.id === row.id))].map(row => ({ ...row, company_id: window.__documentForeign ? 'foreign' : row.company_id, amount: window.__documentBadMoney ? null : row.amount, voucher_id: window.__documentLinked ? 'linked-document-voucher' : null, voucher_number: window.__documentLinked ? '记1' : null }))
    }
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__documentCalls.push({ command, args })
      if (command === 'get_companies') return [data.company, { ...data.company, id: 'company-b', name: '其他模拟账套' }]
      if (['ensure_periods', 'get_accounting_periods'].includes(command)) return [{ ...data.period, id: 'document-october', company_id: args.companyId, period_month: 10, start_date: '2026-10-01', end_date: '2026-10-31', status: 'closed' }, { ...data.period, company_id: args.companyId }]
      if (command === 'get_document_records') {
        if (args.period === '2026-10' && window.__documentDelayOld) { await new Promise(resolve => setTimeout(resolve, 500)); window.__documentCompleted.push('old-read') }
        if (window.__documentReadFail) throw new Error('模拟单据读取失败')
        return records(args)
      }
      if (['create_document_record', 'update_document_record'].includes(command)) {
        if (window.__documentHoldWrite) await new Promise(resolve => window.__releaseDocumentWrite = resolve)
        if (window.__documentWriteFail) throw new Error('模拟单据保存失败')
        window.__documentCompleted.push('write')
        const row = { ...args.input, id: args.input.id || 'created-' + args.input.document_code, period: args.input.period || args.input.business_date.slice(0, 7), partner: args.input.partner ?? null, owner: args.input.owner ?? null, stamp_tax_item: args.input.stamp_tax_item ?? null, stamp_tax_rate: args.input.stamp_tax_rate ?? null, voucher_id: null, voucher_number: null, status: '待审核', created_at: '', updated_at: '' }
        window.__documentSaved = [row, ...window.__documentSaved.filter(saved => saved.id !== row.id)]
        return row
      }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') return { ...args.input, id: 'document-export', operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:'2026-11-30T00:00:00Z', expires_at: null }
      window.__documentUnexpected.push(command); throw new Error('Unexpected document IPC: ' + command)
    } }
  }, data)
  const page = await context.newPage(); page.setDefaultTimeout(8000)
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  await page.route('**/__document-test', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
    import {injectIntoGlobalHook} from '/@react-refresh'; injectIntoGlobalHook(window); window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type;
    const {useAuthStore}=await import('/src/stores/authStore.ts'); useAuthStore.setState({isAuthenticated:true,user:{id:'document-actor',username:'ui-reviewer',realName:'隔离验收员',role:'admin',roleId:null,permissions:[]}});
    history.replaceState(null,'','/documents'); await import('/src/main.tsx');
  </script></body></html>` }))
  await page.goto(baseUrl + '/__document-test')
  await expect(page.getByText('DOC-C', { exact: true }).first()).toBeVisible()
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' })
  const navigate = path => page.evaluate(path => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')) }, path)
  const setPeriod = id => page.evaluate(async id => { const { usePeriodStore } = await import('/src/stores/periodStore.ts'); usePeriodStore.setState({ currentPeriodId: id }) }, id)
  const refresh = () => page.getByRole('button', { name: '刷新', exact: true }).click()
  let scenes = 0; let xlsxDownloads = 0
  const audit = async (label, dialog = false) => {
    if (process.env.DOCUMENT_SKIP_AUDIT === '1') return
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
      for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: 1000 })
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, label + ': page overflow')
        if (dialog) assert.equal(await page.getByRole('dialog').evaluate(node => node.scrollWidth > node.clientWidth + 1), false, label + ': dialog overflow')
        const result = await new AxeBuilder({ page }).include(dialog ? 'dialog[open]' : 'main main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
        assert.deepEqual(result.violations.map(row => ({ id: row.id, targets: row.nodes.map(node => node.target) })), [], label + ': accessibility')
        await page.screenshot({ path: `output/playwright/documents-${label}-${theme}-${width}.png`, fullPage: true }); scenes++
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 }); await page.evaluate(() => document.documentElement.classList.remove('dark'))
  }
  const routes = [
    { key: 'register', path: '/documents', noun: '单据', code: 'DOC-C', amount: 0.29, editor: '单据登记编辑', partner: '往来单位/部门', create: '登记单据', newType: '其他' },
    { key: 'expense', path: '/expenses/reimbursements', noun: '报销单', code: 'EXP-E', amount: 0.01, editor: '费用报销编辑', partner: '报销人登记', create: '新增报销单', newType: '业务招待' },
    { key: 'receipt', path: '/receipts', noun: '票据', code: 'RCPT-R', amount: 10, editor: '票据编辑', partner: '出票/收款方', create: '登记票据', newType: '收款票据' },
  ]
  for (const route of routes) {
    console.log('Checking ' + route.path)
    await navigate(route.path)
    const view = () => page.getByRole('button', { name: '查看' + route.noun + ' ' + route.code, exact: true }).first()
    const edit = () => page.getByRole('button', { name: '编辑' + route.noun + ' ' + route.code, exact: true }).first()
    const editor = () => page.getByRole('dialog', { name: route.editor, exact: true })
    await expect(view()).toBeVisible()
    if (route.key !== 'register') await expect(page.getByRole('button', { name: /查看.*DOC-C/ })).toHaveCount(0)
    if (route.key === 'expense') await expect(page.getByRole('button', { name: /查看.*RCPT-R/ })).toHaveCount(0)
    await audit(route.key + '-ledger')
    const downloadEvent = page.waitForEvent('download'); await page.getByRole('button', { name: '导出Excel', exact: true }).click()
    const download = await downloadEvent; await download.saveAs('output/playwright/documents-' + route.key + '.xlsx')
    const parsed = await readXlsxFile(await download.path()); const exported = Array.isArray(parsed[0]?.data) ? parsed[0].data : parsed
    assert.ok(exported.some(row => row.includes(route.code) && row.includes(route.amount)), route.key + ': numeric export'); xlsxDownloads++
    if (route.key === 'register') {
      const files = unzipSync(fs.readFileSync(await download.path()))
      const xml = { styles: new TextDecoder().decode(files['xl/styles.xml']), sheet: new TextDecoder().decode(files['xl/worksheets/sheet1.xml']) }
      const rateFormat = await page.evaluate(xml => {
        const styles = new DOMParser().parseFromString(xml.styles, 'text/xml')
        const sheet = new DOMParser().parseFromString(xml.sheet, 'text/xml')
        const cell = [...sheet.getElementsByTagName('c')].find(node => node.getAttribute('r') === 'I5')
        const xfs = styles.getElementsByTagName('cellXfs')[0]
        const style = xfs.children[Number(cell.getAttribute('s'))]
        const format = [...styles.getElementsByTagName('numFmt')].find(node => node.getAttribute('numFmtId') === style.getAttribute('numFmtId'))
        return format?.getAttribute('formatCode')
      }, xml)
      assert.equal(rateFormat, '0.########%', 'registered tax rate must not render as a two-decimal money amount')
    }
    await view().click()
    const detail = page.getByRole('dialog', { name: route.noun + '详情', exact: true })
    await expect(detail).toBeVisible(); await expect(detail.getByRole('button', { name: /保存/ })).toHaveCount(0)
    await expect(detail.getByText('原登记税目', { exact: true })).toBeVisible()
    await audit(route.key + '-detail', true)
    await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
    await edit().click(); await editor().getByLabel(route.partner, { exact: true }).fill('修改后保留的资料')
    await page.evaluate(() => window.__documentWriteFail = true)
    await editor().getByRole('button', { name: '保存' + route.noun, exact: true }).click()
    await expect(editor().getByRole('alert')).toContainText('模拟单据保存失败')
    await expect(editor().getByRole('alert')).not.toContainText('Error:')
    await expect(editor().getByLabel(route.partner, { exact: true })).toHaveValue('修改后保留的资料')
    const payload = await page.evaluate(() => window.__documentCalls.filter(row => row.command === 'update_document_record').at(-1).args.input)
    assert.equal(payload.stamp_tax_rate, 0.0003); assert.equal(payload.stamp_tax_item, '原登记税目'); assert.equal(payload.company_id, data.company.id)
    await audit(route.key + '-edit-failed', true)
    await page.evaluate(() => window.__documentWriteFail = false)
    await editor().getByRole('button', { name: '保存' + route.noun, exact: true }).click(); await expect(editor()).toHaveCount(0)
    await view().click(); await expect(detail).toContainText('修改后保留的资料'); await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
    await page.getByRole('button', { name: route.create, exact: true }).click()
    await editor().getByLabel('单据编号', { exact: true }).fill('NEW-' + route.key)
    await editor().getByLabel('业务类型', { exact: true }).selectOption(route.newType)
    await editor().getByLabel('金额', { exact: true }).fill('0.29')
    await editor().getByLabel(route.partner, { exact: true }).fill('新增登记人')
    await editor().getByLabel('业务日期', { exact: true }).fill('2026-12-01')
    const countBefore = await page.evaluate(() => window.__documentCalls.filter(row => row.command === 'create_document_record').length)
    await editor().getByRole('button', { name: '保存' + route.noun, exact: true }).click()
    await expect(editor().getByRole('alert')).toContainText('当前账期')
    assert.equal(await page.evaluate(() => window.__documentCalls.filter(row => row.command === 'create_document_record').length), countBefore)
    await editor().getByLabel('业务日期', { exact: true }).fill('2026-11-13')
    await page.evaluate(() => window.__documentWriteFail = true)
    await editor().getByRole('button', { name: '保存' + route.noun, exact: true }).click()
    await expect(editor().getByRole('alert')).toContainText('模拟单据保存失败')
    await audit(route.key + '-create-failed', true)
    await page.evaluate(() => window.__documentWriteFail = false)
    await editor().getByRole('button', { name: '保存' + route.noun, exact: true }).click(); await expect(editor()).toHaveCount(0)
    await expect(page.getByRole('button', { name: '查看' + route.noun + ' NEW-' + route.key, exact: true }).first()).toBeVisible()
    await page.evaluate(() => window.__documentReadFail = true); await refresh()
    await expect(page.getByRole('alert')).toContainText('模拟单据读取失败'); await expect(view()).toHaveCount(0)
    await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: route.create, exact: true })).toBeDisabled()
    await audit(route.key + '-read-failed')
    await page.evaluate(() => window.__documentReadFail = false); await refresh(); await expect(edit()).toBeEnabled()
    for (const flag of ['__documentForeign', '__documentBadMoney']) {
      await page.evaluate(flag => window[flag] = true, flag); await refresh(); await expect(page.getByRole('alert')).toBeVisible()
      await expect(view()).toHaveCount(0); await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
      await page.evaluate(flag => window[flag] = false, flag); await refresh(); await expect(edit()).toBeEnabled()
    }
    await setPeriod('document-october'); await expect(edit()).toBeDisabled(); await expect(page.getByRole('button', { name: route.create, exact: true })).toBeDisabled()
    await setPeriod(data.period.id); await expect(edit()).toBeEnabled()
    await page.evaluate(() => window.__documentLinked = true); await refresh(); await expect(edit()).toBeDisabled()
    await expect(page.getByRole('link', { name: '查看凭证', exact: true }).first()).toHaveAttribute('href', '/vouchers/detail/linked-document-voucher')
    await page.evaluate(() => window.__documentLinked = false); await refresh(); await expect(edit()).toBeEnabled()
    const oldCount = await page.evaluate(() => window.__documentCompleted.filter(value => value === 'old-read').length)
    await page.evaluate(() => window.__documentDelayOld = true); await setPeriod('document-october')
    await page.waitForFunction(() => window.__documentCalls.at(-1)?.command === 'get_document_records' && window.__documentCalls.at(-1)?.args.period === '2026-10')
    await setPeriod(data.period.id); await expect(edit()).toBeEnabled()
    await page.waitForFunction(count => window.__documentCompleted.filter(value => value === 'old-read').length > count, oldCount)
    await expect(view().locator('..')).toContainText('2026-11-12'); await page.evaluate(() => window.__documentDelayOld = false)
    await edit().click(); await page.evaluate(() => { window.__documentHoldWrite = true; window.__releaseDocumentWrite = null })
    await editor().getByRole('button', { name: '保存' + route.noun, exact: true }).click(); await page.waitForFunction(() => typeof window.__releaseDocumentWrite === 'function')
    await setPeriod('document-october'); await expect(edit()).toBeDisabled(); await setPeriod(data.period.id); await expect(edit()).toBeEnabled()
    await edit().click(); await editor().getByLabel(route.partner, { exact: true }).fill('新表单不得被关闭')
    const completed = await page.evaluate(() => window.__documentCompleted.filter(value => value === 'write').length)
    await page.evaluate(() => { window.__documentHoldWrite = false; window.__releaseDocumentWrite() })
    await page.waitForFunction(count => window.__documentCompleted.filter(value => value === 'write').length > count, completed)
    await expect(editor().getByLabel(route.partner, { exact: true })).toHaveValue('新表单不得被关闭')
     await editor().getByRole('button', { name: '取消', exact: true }).click(); await chooseConfirmation(page);
  }
  assert.deepEqual(errors, [])
  assert.deepEqual(await page.evaluate(() => window.__documentUnexpected), [])
  const previewContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await previewContext.addInitScript(data => {
    localStorage.setItem('accounting-preview-companies-v1', JSON.stringify([data.company]))
    localStorage.setItem('accounting-preview-periods-v1', JSON.stringify([data.period]))
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    localStorage.setItem('accounting-preview-document-business-data-v2', JSON.stringify({ documentRecords: [], businessOrders: [{ id: 'preserved-order' }], extra: 'preserved metadata' }))
  }, data)
  const preview = await previewContext.newPage(); preview.setDefaultTimeout(8000)
  preview.on('pageerror', error => errors.push(error.message))
  await preview.goto(baseUrl + '/expenses/reimbursements')
  await preview.getByRole('button', { name: '新增报销单', exact: true }).click()
  const previewEditor = preview.getByRole('dialog', { name: '费用报销编辑', exact: true })
  await previewEditor.getByLabel('单据编号', { exact: true }).fill('PREVIEW-EXPENSE')
  await previewEditor.getByLabel('业务类型', { exact: true }).selectOption('业务招待')
  await previewEditor.getByLabel('报销人登记', { exact: true }).fill('预览登记人')
  await previewEditor.getByLabel('金额', { exact: true }).fill('0.29')
  await previewEditor.getByText('税务登记', { exact: true }).click()
  await previewEditor.getByLabel('印花税税目', { exact: true }).fill('预览登记税目')
  await previewEditor.getByLabel('登记印花税率（%）', { exact: true }).fill('0.07')
  await previewEditor.getByRole('button', { name: '保存报销单', exact: true }).click(); await expect(previewEditor).toHaveCount(0)
  await expect(preview.getByRole('button', { name: '查看报销单 PREVIEW-EXPENSE', exact: true }).first()).toBeVisible()
  await preview.getByRole('button', { name: '编辑报销单 PREVIEW-EXPENSE', exact: true }).first().click()
  await previewEditor.getByLabel('报销人登记', { exact: true }).fill('修改预览登记人')
  await previewEditor.getByRole('button', { name: '保存报销单', exact: true }).click(); await expect(previewEditor).toHaveCount(0)
  const persisted = await preview.evaluate(() => JSON.parse(localStorage.getItem('accounting-preview-document-business-data-v2')))
  assert.equal(persisted.documentRecords[0].stampTaxRate, 0.0007)
  assert.equal(persisted.documentRecords[0].stampTaxItem, '预览登记税目')
  assert.equal(persisted.businessOrders[0].id, 'preserved-order'); assert.equal(persisted.extra, 'preserved metadata')
  await preview.getByRole('navigation', { name: '原始资料', exact: true }).getByRole('link', { name: '单据登记', exact: true }).click()
  await preview.getByRole('button', { name: '查看单据 PREVIEW-EXPENSE', exact: true }).first().click()
  await expect(preview.getByRole('dialog', { name: '单据详情', exact: true })).toContainText('0.07%')
  await previewContext.close()
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ result: 'passed', scenes, xlsxDownloads, browserPreview: 'passed', scope: 'isolated IPC and disposable browser storage' }))
} finally { await browser.close(); if (server) await stopProcessTree(server) }
