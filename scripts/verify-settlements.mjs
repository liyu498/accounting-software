import { chooseConfirmation } from './confirm-dialog.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'

const baseUrl = process.env.SETTLEMENT_TEST_URL || 'http://127.0.0.1:1438'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl)
  server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch { /* Starting. */ }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  if (!ready) { await stopProcessTree(server); throw new Error('Settlement test server did not start') }
}
const browser = await chromium.launch({ headless: true })
fs.mkdirSync('output/playwright', { recursive: true })
try {
  const data = accountingLayoutData()
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await context.addInitScript(data => {
    sessionStorage.setItem('auth_token', crypto.randomUUID())
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    window.__settlementCalls = []; window.__settlementUnexpected = []; window.__settlementCompleted = []; window.__settlementSaved = []
    const records = args => {
      const prefix = args.settlementType === 'receivable' ? 'YS' : 'YF'
      const row = (index, period, total, settled) => ({ id: args.settlementType + index, company_id: args.companyId, period, settlement_type: args.settlementType, settlement_no: prefix + index, settlement_date: period + '-12', counterparty: index === 3 ? '其他登记方' : '同名登记方', invoice_no: 'FP' + index, transaction_no: 'LS' + index, total_amount: total, settled_amount: settled, balance_amount: index === 1 ? 0.3 - 0.29 : Number((total - settled).toFixed(2)), settlement_method: '人工登记', owner: '登记经办人', source_document: '原始合同', status: '待确认', created_at: '', updated_at: '' })
      const base = args.period ? [row(1, args.period, 0.3, 0.29), row(2, args.period, 1, 0), row(3, args.period, 2, 2)] : [row(1, '2026-11', 0.3, 0.29), row(2, '2026-11', 1, 0), row(3, '2026-11', 2, 2), row(0, '2026-10', 10, 0)]
      const saved = window.__settlementSaved.filter(row => row.company_id === args.companyId && (!args.period || row.period === args.period) && row.settlement_type === args.settlementType)
      return [...base.map(row => saved.find(item => item.id === row.id && item.period === row.period) || row), ...saved.filter(row => !base.some(item => item.id === row.id))].map(row => ({ ...row, company_id: window.__settlementForeign ? 'foreign' : row.company_id, balance_amount: window.__settlementBadBalance ? null : row.balance_amount }))
    }
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__settlementCalls.push({ command, args })
      if (command === 'get_companies') return [data.company, { ...data.company, id: 'company-b', name: '其他模拟账套' }]
      if (['ensure_periods', 'get_accounting_periods'].includes(command)) return [{ ...data.period, id: 'settlement-october', company_id: args.companyId, period_month: 10, start_date: '2026-10-01', end_date: '2026-10-31', status: 'closed' }, { ...data.period, company_id: args.companyId }]
      if (command === 'get_settlement_records') {
        if (args.period === '2026-10' && window.__settlementDelayOld) { await new Promise(resolve => setTimeout(resolve, 500)); window.__settlementCompleted.push('old-read') }
        if (window.__settlementReadFail) throw new Error('模拟核销读取失败')
        return records(args)
      }
      if (['create_settlement_record', 'update_settlement_record'].includes(command)) {
        if (window.__settlementHoldWrite) await new Promise(resolve => window.__releaseSettlementWrite = resolve)
        if (window.__settlementWriteFail) throw new Error('模拟核销保存失败')
        window.__settlementCompleted.push('write')
        const prior = window.__settlementSaved.find(row => row.id === args.input.id)
        const type = args.input.settlement_type || prior?.settlement_type || (args.input.id?.startsWith('payable') ? 'payable' : 'receivable')
        const row = { ...args.input, id: args.input.id || 'created-' + args.input.settlement_no, period: args.input.period || args.input.settlement_date.slice(0, 7), settlement_type: type, invoice_no: args.input.invoice_no ?? null, transaction_no: args.input.transaction_no ?? null, owner: args.input.owner ?? null, source_document: args.input.source_document ?? null, balance_amount: Number((args.input.total_amount - args.input.settled_amount).toFixed(2)), created_at: '', updated_at: '' }
        window.__settlementSaved = [row, ...window.__settlementSaved.filter(saved => saved.id !== row.id)]
        return row
      }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') return { ...args.input, id: 'settlement-export', operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:'2026-11-30T00:00:00Z', expires_at: null }
      window.__settlementUnexpected.push(command); throw new Error('Unexpected settlement IPC: ' + command)
    } }
  }, data)
  const page = await context.newPage(); page.setDefaultTimeout(8000)
  const errors = []; page.on('pageerror', error => { errors.push(error.message); console.error(error) })
  await page.route('**/__settlement-test', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
    import {injectIntoGlobalHook} from '/@react-refresh'; injectIntoGlobalHook(window); window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type;
    const {useAuthStore}=await import('/src/stores/authStore.ts'); useAuthStore.setState({isAuthenticated:true,user:{id:'settlement-actor',username:'ui-reviewer',realName:'隔离验收员',role:'admin',roleId:null,permissions:[]}});
    history.replaceState(null,'','/settlement/receivable'); await import('/src/main.tsx');
  </script></body></html>` }))
  await page.goto(baseUrl + '/__settlement-test')
  await expect(page.getByText('YS1', { exact: true }).first()).toBeVisible()
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' })
  const navigate = path => page.evaluate(path => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')) }, path)
  const setPeriod = id => page.evaluate(async id => { const { usePeriodStore } = await import('/src/stores/periodStore.ts'); usePeriodStore.setState({ currentPeriodId: id }) }, id)
  const refresh = () => page.getByRole('button', { name: '刷新', exact: true }).click()
  let scenes = 0; let xlsxDownloads = 0
  const audit = async (label, dialog = false) => {
    if (process.env.SETTLEMENT_SKIP_AUDIT === '1') return
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
      for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: 1000 })
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, label + ': page overflow')
        if (dialog) assert.equal(await page.getByRole('dialog').evaluate(node => node.scrollWidth > node.clientWidth + 1), false, label + ': dialog overflow')
        const result = await new AxeBuilder({ page }).include(dialog ? 'dialog[open]' : 'main main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
        assert.deepEqual(result.violations.map(row => ({ id: row.id, targets: row.nodes.map(node => node.target) })), [], label + ': accessibility')
        await page.screenshot({ path: 'output/playwright/settlements-' + label + '-' + theme + '-' + width + '.png', fullPage: true }); scenes++
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 }); await page.evaluate(() => document.documentElement.classList.remove('dark'))
  }
  for (const route of [{ path: '/settlement/receivable', kind: 'receivable', noun: '应收核销', code: 'YS1', prior: 'YS0' }, { path: '/settlement/payable', kind: 'payable', noun: '应付核销', code: 'YF1', prior: 'YF0' }]) {
    console.log('Checking ' + route.path); await navigate(route.path)
    const view = () => page.getByRole('button', { name: '查看' + route.noun + ' ' + route.code, exact: true }).first()
    const edit = () => page.getByRole('button', { name: '编辑' + route.noun + ' ' + route.code, exact: true }).first()
    const editor = () => page.getByRole('dialog', { name: route.noun + '编辑', exact: true })
    await expect(view()).toBeVisible(); await audit(route.kind + '-ledger')
    const downloadEvent = page.waitForEvent('download'); await page.getByRole('button', { name: '导出Excel', exact: true }).click()
    const download = await downloadEvent; await download.saveAs('output/playwright/settlements-' + route.kind + '.xlsx')
    const parsed = await readXlsxFile(await download.path()); const exported = Array.isArray(parsed[0]?.data) ? parsed[0].data : parsed
    assert.ok(exported.some(row => row.includes(route.code) && row.includes(0.3) && row.includes(0.29) && row.includes(0.01) && row.includes('FP1') && row.includes('LS1'))); xlsxDownloads++
    await page.getByRole('complementary', { name: '登记单位目录', exact: true }).getByRole('button', { name: /同名登记方/ }).click()
    await expect(view()).toBeVisible(); await expect(page.getByRole('button', { name: '查看' + route.noun + ' ' + (route.kind === 'receivable' ? 'YS3' : 'YF3'), exact: true })).toHaveCount(0)
    await page.getByRole('complementary', { name: '登记单位目录', exact: true }).getByRole('button', { name: '全部登记单位', exact: true }).click()
    await page.getByRole('combobox', { name: '金额状态', exact: true }).selectOption('部分核销'); await expect(view()).toBeVisible()
    await page.getByRole('combobox', { name: '金额状态', exact: true }).selectOption('all')
    await page.getByRole('textbox', { name: '搜索核销登记', exact: true }).fill('不存在的核销')
    await expect(view()).toHaveCount(0); await expect(page.getByText('没有符合条件的核销登记。')).toBeVisible(); await audit(route.kind + '-empty-filter')
    await page.getByRole('textbox', { name: '搜索核销登记', exact: true }).fill('')
    await view().click()
    const detail = page.getByRole('dialog', { name: route.noun + '详情', exact: true })
    await expect(detail).toBeVisible(); await expect(detail.getByRole('button', { name: /保存/ })).toHaveCount(0)
    await expect(detail).toContainText('FP1'); await expect(detail).toContainText('LS1'); await expect(detail).toContainText('0.01')
    await audit(route.kind + '-detail', true)
    await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
    const recordId = route.kind + '1'
    await navigate(route.path + '?recordId=' + encodeURIComponent(recordId))
    await expect(detail).toBeVisible(); await expect(detail).toContainText(route.code)
    await expect(detail.getByRole('button', { name: /保存/ })).toHaveCount(0)
    await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
    assert.equal(new URL(page.url()).searchParams.has('recordId'), false)
    await navigate(route.path + '?recordId=foreign-source')
    await expect(page.getByRole('status').filter({ hasText: '未找到当前范围的核销登记' })).toBeVisible()
    await expect(detail).toHaveCount(0)
    await navigate(route.path)
    await page.getByRole('button', { name: '全部账期当前未清', exact: true }).click()
    const priorView = page.getByRole('button', { name: '查看' + route.noun + ' ' + route.prior, exact: true }).first()
    await expect(priorView).toBeVisible(); await expect(edit()).toBeDisabled()
    await expect(page.getByRole('button', { name: '新增' + route.noun, exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: '查看' + route.noun + ' ' + (route.kind === 'receivable' ? 'YS3' : 'YF3'), exact: true })).toHaveCount(0)
    const query = await page.evaluate(() => window.__settlementCalls.filter(row => row.command === 'get_settlement_records').at(-1).args)
    assert.equal(query.period, undefined); assert.equal(query.settlementType, route.kind)
    await audit(route.kind + '-outstanding')
    const allDownloadEvent = page.waitForEvent('download'); await page.getByRole('button', { name: '导出Excel', exact: true }).click()
    const allDownload = await allDownloadEvent; await allDownload.saveAs('output/playwright/settlements-' + route.kind + '-outstanding.xlsx')
    const allParsed = await readXlsxFile(await allDownload.path()); const allExported = Array.isArray(allParsed[0]?.data) ? allParsed[0].data : allParsed
    assert.ok(allExported.some(row => row.includes(route.prior) && row.includes('2026-10') && row.includes(10))); xlsxDownloads++
    await priorView.click(); await expect(detail).toContainText('2026-10-12'); await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
    await page.getByRole('button', { name: '本期登记', exact: true }).click(); await expect(edit()).toBeEnabled()
    await edit().click(); await editor().getByLabel('经办人登记', { exact: true }).fill('已修改登记经办人')
    await page.evaluate(() => window.__settlementWriteFail = true)
    await editor().getByRole('button', { name: '保存核销登记', exact: true }).click()
    await expect(editor().getByRole('alert')).toContainText('模拟核销保存失败')
    await expect(editor().getByLabel('经办人登记', { exact: true })).toHaveValue('已修改登记经办人')
    await audit(route.kind + '-edit-failed', true)
    const payload = await page.evaluate(() => window.__settlementCalls.filter(row => row.command === 'update_settlement_record').at(-1).args.input)
    assert.equal(payload.invoice_no, 'FP1'); assert.equal(payload.transaction_no, 'LS1'); assert.equal(payload.source_document, '原始合同'); assert.equal(payload.settled_amount, 0.29); assert.equal(payload.total_amount, 0.3)
    await page.evaluate(() => window.__settlementWriteFail = false)
    await editor().getByRole('button', { name: '保存核销登记', exact: true }).click(); await expect(editor()).toHaveCount(0)
    await view().click(); await expect(detail).toContainText('已修改登记经办人'); await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
    await page.getByRole('button', { name: '新增' + route.noun, exact: true }).click()
    await editor().getByLabel('核销编号', { exact: true }).fill(route.kind + '-NEW')
    await editor().getByLabel('登记日期', { exact: true }).fill('2026-10-12')
    await editor().getByLabel(route.kind === 'receivable' ? '客户登记' : '供应商登记', { exact: true }).fill('新增登记方')
    await editor().getByLabel(route.kind === 'receivable' ? '应收单据总额' : '应付单据总额', { exact: true }).fill('0.30')
    await editor().getByLabel('累计核销额', { exact: true }).fill('0.29')
    const createsBefore = await page.evaluate(() => window.__settlementCalls.filter(row => row.command === 'create_settlement_record').length)
    await editor().getByRole('button', { name: '保存核销登记', exact: true }).click(); await expect(editor().getByRole('alert')).toContainText('当前账期')
    assert.equal(await page.evaluate(() => window.__settlementCalls.filter(row => row.command === 'create_settlement_record').length), createsBefore)
    await editor().getByLabel('登记日期', { exact: true }).fill('2026-11-12')
    await editor().getByLabel('累计核销额', { exact: true }).fill('0.31')
    await editor().getByRole('button', { name: '保存核销登记', exact: true }).click(); await expect(editor().getByRole('alert')).toContainText('介于零')
    assert.equal(await page.evaluate(() => window.__settlementCalls.filter(row => row.command === 'create_settlement_record').length), createsBefore)
    await editor().getByLabel('累计核销额', { exact: true }).fill('0.29')
    await page.evaluate(() => window.__settlementWriteFail = true)
    await editor().getByRole('button', { name: '保存核销登记', exact: true }).click(); await expect(editor().getByRole('alert')).toContainText('模拟核销保存失败')
    await audit(route.kind + '-create-failed', true)
    await page.evaluate(() => window.__settlementWriteFail = false)
    await editor().getByRole('button', { name: '保存核销登记', exact: true }).click(); await expect(editor()).toHaveCount(0)
    await expect(page.getByRole('button', { name: '查看' + route.noun + ' ' + route.kind + '-NEW', exact: true }).first()).toBeVisible()
    for (const [flag, message] of [['__settlementReadFail', '模拟核销读取失败'], ['__settlementBadBalance', '金额'], ['__settlementForeign', '不属于当前账套']]) {
      await page.evaluate(flag => window[flag] = true, flag); await refresh(); await expect(page.getByRole('alert')).toContainText(message)
      await expect(view()).toHaveCount(0); await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
      await expect(page.getByRole('button', { name: '新增' + route.noun, exact: true })).toBeDisabled()
      if (flag === '__settlementReadFail') await audit(route.kind + '-read-failed')
      await page.evaluate(flag => window[flag] = false, flag); await refresh(); await expect(edit()).toBeEnabled()
    }
    await setPeriod('settlement-october'); await expect(edit()).toBeDisabled()
    await expect(page.getByRole('button', { name: '新增' + route.noun, exact: true })).toBeDisabled(); await audit(route.kind + '-closed-period')
    await setPeriod(data.period.id); await expect(edit()).toBeEnabled()
    const oldReads = await page.evaluate(() => window.__settlementCompleted.filter(row => row === 'old-read').length)
    await page.evaluate(() => window.__settlementDelayOld = true); await setPeriod('settlement-october')
    await page.waitForFunction(() => window.__settlementCalls.at(-1)?.command === 'get_settlement_records' && window.__settlementCalls.at(-1)?.args.period === '2026-10')
    await setPeriod(data.period.id); await expect(edit()).toBeEnabled()
    await page.waitForFunction(count => window.__settlementCompleted.filter(row => row === 'old-read').length > count, oldReads)
    await view().click(); await expect(detail).toContainText('2026-11-12'); await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
    await page.evaluate(() => window.__settlementDelayOld = false)
    await edit().click(); await page.evaluate(() => { window.__settlementHoldWrite = true; window.__releaseSettlementWrite = null })
    await editor().getByRole('button', { name: '保存核销登记', exact: true }).click(); await page.waitForFunction(() => typeof window.__releaseSettlementWrite === 'function')
    await setPeriod('settlement-october'); await expect(edit()).toBeDisabled(); await setPeriod(data.period.id); await expect(edit()).toBeEnabled()
    await edit().click(); await editor().getByLabel('经办人登记', { exact: true }).fill('新表单不被旧保存关闭')
    const writes = await page.evaluate(() => window.__settlementCompleted.filter(row => row === 'write').length)
    await page.evaluate(() => { window.__settlementHoldWrite = false; window.__releaseSettlementWrite() })
    await page.waitForFunction(count => window.__settlementCompleted.filter(row => row === 'write').length > count, writes)
    await expect(editor().getByLabel('经办人登记', { exact: true })).toHaveValue('新表单不被旧保存关闭')
     await editor().getByRole('button', { name: '取消', exact: true }).click(); await chooseConfirmation(page);
  }
  assert.deepEqual(errors, []); assert.deepEqual(await page.evaluate(() => window.__settlementUnexpected), [])
  const previewContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await previewContext.addInitScript(data => {
    localStorage.setItem('accounting-preview-companies-v1', JSON.stringify([data.company]))
    localStorage.setItem('accounting-preview-periods-v1', JSON.stringify([data.period]))
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    if (localStorage.getItem('accounting-preview-settlement-data-v1') === null) localStorage.setItem('accounting-preview-settlement-data-v1', JSON.stringify(['receivable', 'payable'].map(kind => ({ id: 'prior-' + kind, companyId: data.company.id, period: '2026-10', settlementType: kind, settlementNo: 'OLD-' + kind, settlementDate: '2026-10-12', counterparty: '前期登记方', totalAmount: 10, settledAmount: 0, balanceAmount: 10, invoiceNo: null, transactionNo: null, owner: null, sourceDocument: null, settlementMethod: '人工登记', status: '待核销', createdAt: '', updatedAt: '', extra: 'retained metadata' }))))
  }, data)
  const preview = await previewContext.newPage(); preview.setDefaultTimeout(8000); preview.on('pageerror', error => { errors.push(error.message); console.error(error) })
  for (const [kind, noun, party, amountLabel, invoiceLabel, transactionLabel] of [['receivable', '应收核销', '客户登记', '应收单据总额', '销项发票号登记', '收款流水号登记'], ['payable', '应付核销', '供应商登记', '应付单据总额', '进项发票号登记', '付款流水号登记']]) {
    await preview.goto(baseUrl + '/settlement/' + kind)
    await preview.getByRole('button', { name: '新增' + noun, exact: true }).click()
    const editor = preview.getByRole('dialog', { name: noun + '编辑', exact: true })
    await editor.getByLabel('核销编号', { exact: true }).fill('PREVIEW-' + kind)
    await editor.getByLabel(party, { exact: true }).fill('预览登记方')
    await editor.getByLabel(amountLabel, { exact: true }).fill('0.30'); await editor.getByLabel('累计核销额', { exact: true }).fill('0.29')
    await editor.getByLabel(invoiceLabel, { exact: true }).fill('PREVIEW-FP'); await editor.getByLabel(transactionLabel, { exact: true }).fill('PREVIEW-LS')
    await editor.getByLabel('来源单据登记', { exact: true }).fill('预览原始合同')
    await editor.getByRole('button', { name: '保存核销登记', exact: true }).click(); await expect(editor).toHaveCount(0)
    await preview.getByRole('button', { name: '编辑' + noun + ' PREVIEW-' + kind, exact: true }).first().click()
    await editor.getByLabel('经办人登记', { exact: true }).fill('已修改预览经办人')
    await editor.getByRole('button', { name: '保存核销登记', exact: true }).click(); await expect(editor).toHaveCount(0)
    await preview.getByRole('button', { name: '查看' + noun + ' PREVIEW-' + kind, exact: true }).first().click()
    const detail = preview.getByRole('dialog', { name: noun + '详情', exact: true })
    await expect(detail).toContainText('已修改预览经办人'); await expect(detail).toContainText('PREVIEW-FP'); await expect(detail).toContainText('PREVIEW-LS'); await expect(detail).toContainText('0.01')
    await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
    await preview.getByRole('button', { name: '全部账期当前未清', exact: true }).click()
    await expect(preview.getByRole('button', { name: '查看' + noun + ' OLD-' + kind, exact: true }).first()).toBeVisible()
    await expect(preview.getByRole('button', { name: '编辑' + noun + ' OLD-' + kind, exact: true }).first()).toBeDisabled()
    await preview.getByRole('button', { name: '本期登记', exact: true }).click()
  }
  const persisted = await preview.evaluate(() => JSON.parse(localStorage.getItem('accounting-preview-settlement-data-v1')))
  assert.equal(persisted.length, 4)
  for (const kind of ['receivable', 'payable']) {
    assert.equal(persisted.find(row => row.id === 'prior-' + kind).extra, 'retained metadata')
    const row = persisted.find(row => row.settlementNo === 'PREVIEW-' + kind)
    assert.equal(row.balanceAmount, 0.01); assert.equal(row.totalAmount, 0.3); assert.equal(row.settledAmount, 0.29); assert.equal(row.status, '部分核销'); assert.equal(row.sourceDocument, '预览原始合同')
  }
  await preview.evaluate(() => localStorage.setItem('accounting-preview-settlement-data-v1', '{bad'))
  await preview.getByRole('button', { name: '刷新', exact: true }).click(); await expect(preview.getByRole('alert')).toBeVisible()
  await expect(preview.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
  await expect(preview.getByRole('button', { name: '新增应付核销', exact: true })).toBeDisabled()
  assert.deepEqual(errors, []); await previewContext.close()
  console.log(JSON.stringify({ result: 'passed', scenes, xlsxDownloads, browserPreview: 'passed', scope: 'isolated IPC and disposable browser storage' }))
} finally { await browser.close(); if (server) await stopProcessTree(server) }
