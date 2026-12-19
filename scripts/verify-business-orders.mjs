import { chooseConfirmation } from './confirm-dialog.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'

const baseUrl = process.env.ORDER_TEST_URL || 'http://127.0.0.1:1437'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl)
  server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch { /* Starting. */ }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  if (!ready) { await stopProcessTree(server); throw new Error('Order test server did not start') }
}
const browser = await chromium.launch({ headless: true })
fs.mkdirSync('output/playwright', { recursive: true })
try {
  const data = accountingLayoutData()
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await context.addInitScript(data => {
    sessionStorage.setItem('auth_token', crypto.randomUUID())
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    window.__orderCalls = []; window.__orderUnexpected = []; window.__orderCompleted = []; window.__orderSaved = []
    const rows = args => {
      const purchase = args.orderType === 'purchase'
      const base = [1, 2].map(index => ({ id: args.orderType + index, company_id: args.companyId, period: args.period, order_type: args.orderType, order_no: (purchase ? 'CG' : 'XS') + index, business_date: args.period + '-12', counterparty: purchase ? '模拟供应商' : '模拟客户', goods_name: index === 1 ? '测试材料' : '测试服务', amount: index === 1 ? 0.29 : 0.01, fulfillment_status: purchase ? '待入库' : '待出库', invoice_status: purchase ? '待收票' : '待开票', settlement_status: purchase ? '未付款' : '未收款', status: '处理中', source_document: '原始合同', voucher_id: null, voucher_number: null, created_at: '', updated_at: '' }))
      const saved = window.__orderSaved.filter(row => row.company_id === args.companyId && row.period === args.period && row.order_type === args.orderType)
      return [...base.map(row => saved.find(item => item.id === row.id) || row), ...saved.filter(row => !base.some(item => item.id === row.id))].map(row => ({ ...row, company_id: window.__orderForeign ? 'foreign' : row.company_id, amount: window.__orderBadMoney ? null : row.amount, voucher_id: window.__orderLinked ? 'linked-order-voucher' : null, voucher_number: window.__orderLinked ? '记1' : null }))
    }
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__orderCalls.push({ command, args })
      if (command === 'get_trial_balance') return { items: [], total_opening_debit: 0, total_opening_credit: 0, total_period_debit: 0, total_period_credit: 0, total_cumulative_debit: 0, total_cumulative_credit: 0, total_closing_debit: 0, total_closing_credit: 0, is_balanced: true }
      if (command === 'get_companies') return [data.company, { ...data.company, id: 'company-b', name: '其他模拟账套' }]
      if (['ensure_periods', 'get_accounting_periods'].includes(command)) return [{ ...data.period, id: 'order-october', company_id: args.companyId, period_month: 10, start_date: '2026-10-01', end_date: '2026-10-31', status: 'closed' }, { ...data.period, company_id: args.companyId }]
      if (command === 'get_business_orders') {
        if (args.period === '2026-10' && window.__orderDelayOld) { await new Promise(resolve => setTimeout(resolve, 500)); window.__orderCompleted.push('old-read') }
        if (window.__orderReadFail) throw new Error('模拟订单读取失败')
        return rows(args)
      }
      if (['create_business_order', 'update_business_order'].includes(command)) {
        if (window.__orderHoldWrite) await new Promise(resolve => window.__releaseOrderWrite = resolve)
        if (window.__orderWriteFail) throw new Error('模拟订单保存失败')
        window.__orderCompleted.push('write')
        const prior = window.__orderSaved.find(row => row.id === args.input.id)
        const type = args.input.order_type || prior?.order_type || (args.input.id?.startsWith('sales') ? 'sales' : 'purchase')
        const row = { ...args.input, id: args.input.id || 'created-' + args.input.order_no, period: args.input.period || args.input.business_date.slice(0, 7), order_type: type, source_document: args.input.source_document ?? null, voucher_id: null, voucher_number: null, created_at: '', updated_at: '' }
        window.__orderSaved = [row, ...window.__orderSaved.filter(saved => saved.id !== row.id)]
        return row
      }
      if (command === 'get_account_codes') return ['1405', '2202', '1122', '5001'].map(code => ({ company_id: args.companyId, code, name: '测试科目' + code, account_type: 'asset', normal_balance: 'debit', parent_code: null, level: 1, is_detail: 1, is_enabled: 1, has_auxiliary: 0, auxiliary_type: null }))
      if (command === 'get_voucher_words') return [{ id: 'word', company_id: args.companyId, word_code: '记', word_name: '记', is_default: 1, is_enabled: 1 }]
      if (['get_all_auxiliary_items', 'get_currencies', 'get_common_digests', 'get_voucher_template_types', 'get_business_tags', 'get_account_auxiliary_links', 'get_local_file_records'].includes(command)) return []
      if (command === 'get_account_auxiliary_setup') return null
      if (command === 'get_next_voucher_number') return '记字第001号'
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') return { ...args.input, id: 'order-export', operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:'2026-11-30T00:00:00Z', expires_at: null }
      window.__orderUnexpected.push(command); throw new Error('Unexpected order IPC: ' + command)
    } }
  }, data)
  const page = await context.newPage(); page.setDefaultTimeout(8000)
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  await page.route('**/__order-test', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
    import {injectIntoGlobalHook} from '/@react-refresh'; injectIntoGlobalHook(window); window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type;
    const {useAuthStore}=await import('/src/stores/authStore.ts'); useAuthStore.setState({isAuthenticated:true,user:{id:'order-actor',username:'ui-reviewer',realName:'隔离验收员',role:'admin',roleId:null,permissions:[]}});
    history.replaceState(null,'','/purchase'); await import('/src/main.tsx');
  </script></body></html>` }))
  await page.goto(baseUrl + '/__order-test')
  await expect(page.getByText('CG1', { exact: true }).first()).toBeVisible()
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' })
  const navigate = path => page.evaluate(path => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')) }, path)
  const setPeriod = id => page.evaluate(async id => { const { usePeriodStore } = await import('/src/stores/periodStore.ts'); usePeriodStore.setState({ currentPeriodId: id }) }, id)
  const refresh = () => page.getByRole('button', { name: '刷新', exact: true }).click()
  let scenes = 0; let xlsxDownloads = 0
  const audit = async (label, dialog = false) => {
    if (process.env.ORDER_SKIP_AUDIT === '1') return
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
      for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: 1000 })
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, label + ': page overflow')
        if (dialog) assert.equal(await page.getByRole('dialog').evaluate(node => node.scrollWidth > node.clientWidth + 1), false, label + ': dialog overflow')
        const result = await new AxeBuilder({ page }).include(dialog ? 'dialog[open]' : 'main main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
        assert.deepEqual(result.violations.map(row => ({ id: row.id, targets: row.nodes.map(node => node.target) })), [], label + ': accessibility')
        await page.screenshot({ path: `output/playwright/orders-${label}-${theme}-${width}.png`, fullPage: true }); scenes++
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 }); await page.evaluate(() => document.documentElement.classList.remove('dark'))
  }
  for (const route of [{ path: '/purchase', kind: 'purchase', noun: '采购订单', code: 'CG1' }, { path: '/sales', kind: 'sales', noun: '销售订单', code: 'XS1' }]) {
    console.log('Checking ' + route.path)
    await navigate(route.path)
    const view = () => page.getByRole('button', { name: '查看' + route.noun + ' ' + route.code, exact: true }).first()
    const edit = () => page.getByRole('button', { name: '编辑' + route.noun + ' ' + route.code, exact: true }).first()
    const editor = () => page.getByRole('dialog', { name: route.noun + '编辑', exact: true })
    await expect(view()).toBeVisible()
    await expect(page.getByRole('button', { name: route.kind === 'purchase' ? /查看销售订单/ : /查看采购订单/ })).toHaveCount(0)
    await audit(route.kind + '-ledger')
    const downloadEvent = page.waitForEvent('download'); await page.getByRole('button', { name: '导出Excel', exact: true }).click()
    const download = await downloadEvent; await download.saveAs('output/playwright/orders-' + route.kind + '.xlsx')
    const parsed = await readXlsxFile(await download.path()); const exported = Array.isArray(parsed[0]?.data) ? parsed[0].data : parsed
    assert.ok(exported.some(row => row.includes(route.code) && row.includes(0.29) && row.includes('原始合同'))); xlsxDownloads++
    await page.getByRole('textbox', { name: '搜索订单', exact: true }).fill('不存在的订单')
    await expect(view()).toHaveCount(0); await expect(page.getByText('没有符合条件的订单。')).toBeVisible()
    await audit(route.kind + '-empty-filter')
    await page.getByRole('textbox', { name: '搜索订单', exact: true }).fill('')
    await view().click()
    const detail = page.getByRole('dialog', { name: route.noun + '详情', exact: true })
    await expect(detail).toBeVisible(); await expect(detail.getByRole('button', { name: /保存/ })).toHaveCount(0)
    await expect(detail).toContainText('原始合同')
    await audit(route.kind + '-detail', true)
    await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
    const party = route.kind === 'purchase' ? '供应商' : '客户'
    await edit().click(); await editor().getByLabel(party, { exact: true }).fill('已修改的登记方')
    await page.evaluate(() => window.__orderWriteFail = true)
    await editor().getByRole('button', { name: '保存订单', exact: true }).click()
    await expect(editor().getByRole('alert')).toContainText('模拟订单保存失败')
    await expect(editor().getByLabel(party, { exact: true })).toHaveValue('已修改的登记方')
    await audit(route.kind + '-edit-failed', true)
    const updated = await page.evaluate(() => window.__orderCalls.filter(row => row.command === 'update_business_order').at(-1).args.input)
    assert.equal(updated.source_document, '原始合同'); assert.equal(updated.amount, 0.29)
    await page.evaluate(() => window.__orderWriteFail = false)
    await editor().getByRole('button', { name: '保存订单', exact: true }).click(); await expect(editor()).toHaveCount(0)
    await view().click(); await expect(detail).toContainText('已修改的登记方'); await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
    await page.getByRole('button', { name: '新增' + route.noun, exact: true }).click()
    await editor().getByLabel('订单编号', { exact: true }).fill(route.kind + '-NEW')
    await editor().getByLabel('业务日期', { exact: true }).fill('2026-10-12')
    await editor().getByLabel(party, { exact: true }).fill('新登记方')
    await editor().getByLabel('商品 / 服务', { exact: true }).fill('新测试商品')
    await editor().getByLabel('订单金额', { exact: true }).fill('0.29')
    const createsBefore = await page.evaluate(() => window.__orderCalls.filter(row => row.command === 'create_business_order').length)
    await editor().getByRole('button', { name: '保存订单', exact: true }).click()
    await expect(editor().getByRole('alert')).toContainText('当前账期')
    assert.equal(await page.evaluate(() => window.__orderCalls.filter(row => row.command === 'create_business_order').length), createsBefore)
    await editor().getByLabel('业务日期', { exact: true }).fill('2026-11-12')
    await page.evaluate(() => window.__orderWriteFail = true)
    await editor().getByRole('button', { name: '保存订单', exact: true }).click()
    await expect(editor().getByRole('alert')).toContainText('模拟订单保存失败')
    await audit(route.kind + '-create-failed', true)
    await page.evaluate(() => window.__orderWriteFail = false)
    await editor().getByRole('button', { name: '保存订单', exact: true }).click(); await expect(editor()).toHaveCount(0)
    await expect(page.getByRole('button', { name: '查看' + route.noun + ' ' + route.kind + '-NEW', exact: true }).first()).toBeVisible()
    for (const [flag, message] of [['__orderReadFail', '模拟订单读取失败'], ['__orderBadMoney', '金额'], ['__orderForeign', '不属于当前账套']]) {
      await page.evaluate(flag => window[flag] = true, flag); await refresh()
      await expect(page.getByRole('alert')).toContainText(message)
      await expect(view()).toHaveCount(0)
      await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
      await expect(page.getByRole('button', { name: '新增' + route.noun, exact: true })).toBeDisabled()
      if (flag === '__orderReadFail') await audit(route.kind + '-read-failed')
      await page.evaluate(flag => window[flag] = false, flag); await refresh(); await expect(edit()).toBeEnabled()
    }
    await setPeriod('order-october'); await expect(edit()).toBeDisabled()
    await expect(page.getByRole('button', { name: '新增' + route.noun, exact: true })).toBeDisabled()
    await audit(route.kind + '-closed-period')
    await setPeriod(data.period.id); await expect(edit()).toBeEnabled()
    await page.evaluate(() => window.__orderLinked = true); await refresh()
    await expect(edit()).toBeDisabled(); await expect(page.getByRole('link', { name: '查看凭证', exact: true }).first()).toHaveAttribute('href', '/vouchers/detail/linked-order-voucher')
    await audit(route.kind + '-linked')
    await page.evaluate(() => window.__orderLinked = false); await refresh(); await expect(edit()).toBeEnabled()
    const oldCount = await page.evaluate(() => window.__orderCompleted.filter(row => row === 'old-read').length)
    await page.evaluate(() => window.__orderDelayOld = true); await setPeriod('order-october')
    await page.waitForFunction(() => window.__orderCalls.at(-1)?.command === 'get_business_orders' && window.__orderCalls.at(-1)?.args.period === '2026-10')
    await setPeriod(data.period.id); await expect(edit()).toBeEnabled()
    await page.waitForFunction(count => window.__orderCompleted.filter(row => row === 'old-read').length > count, oldCount)
    await view().click(); await expect(detail).toContainText('2026-11-12'); await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
    await page.evaluate(() => window.__orderDelayOld = false)
    await edit().click(); await page.evaluate(() => { window.__orderHoldWrite = true; window.__releaseOrderWrite = null })
    await editor().getByRole('button', { name: '保存订单', exact: true }).click()
    await page.waitForFunction(() => typeof window.__releaseOrderWrite === 'function')
    await setPeriod('order-october'); await expect(edit()).toBeDisabled(); await setPeriod(data.period.id); await expect(edit()).toBeEnabled()
    await edit().click(); await editor().getByLabel('来源单据登记', { exact: true }).fill('新表单不被旧保存关闭')
    const writes = await page.evaluate(() => window.__orderCompleted.filter(row => row === 'write').length)
    await page.evaluate(() => { window.__orderHoldWrite = false; window.__releaseOrderWrite() })
    await page.waitForFunction(count => window.__orderCompleted.filter(row => row === 'write').length > count, writes)
    await expect(editor().getByLabel('来源单据登记', { exact: true })).toHaveValue('新表单不被旧保存关闭')
     await editor().getByRole('button', { name: '取消', exact: true }).click(); await chooseConfirmation(page);
    await page.getByRole('button', { name: '生成凭证', exact: true }).first().click()
    const voucher = page.getByRole('table', { name: '凭证分录', exact: true })
    await expect(voucher.getByLabel('分录 1 会计科目', { exact: true })).toHaveValue(route.kind === 'purchase' ? '1405 · 测试科目1405' : '1122 · 测试科目1122')
    await expect(voucher.getByLabel('分录 2 会计科目', { exact: true })).toHaveValue(route.kind === 'purchase' ? '2202 · 测试科目2202' : '5001 · 测试科目5001')
    assert.equal(Number(await voucher.getByLabel('分录 1 借方金额', { exact: true }).inputValue()), 0.29)
    await navigate(route.path); await expect(edit()).toBeEnabled()
  }
  assert.deepEqual(errors, []); assert.deepEqual(await page.evaluate(() => window.__orderUnexpected), [])
  const previewContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await previewContext.addInitScript(data => {
    localStorage.setItem('accounting-preview-companies-v1', JSON.stringify([data.company]))
    localStorage.setItem('accounting-preview-periods-v1', JSON.stringify([data.period]))
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    if (localStorage.getItem('accounting-preview-document-business-data-v2') === null) localStorage.setItem('accounting-preview-document-business-data-v2', JSON.stringify({ documentRecords: [{ id: 'retained-document' }], businessOrders: [], extra: 'retained metadata' }))
    localStorage.setItem('accounting-preview-account-code-data-v1', JSON.stringify(['1405', '2202', '1122', '5001'].map(code => ({ code, company_id: data.company.id, name: '测试科目' + code, account_type: 'asset', normal_balance: 'debit', level: 1, parent_code: null, is_detail: 1, is_enabled: 1, has_auxiliary: 0, has_quantity: 0 }))))
  }, data)
  const preview = await previewContext.newPage(); preview.setDefaultTimeout(8000); preview.on('pageerror', error => errors.push(error.message))
  for (const [path, noun, party, code, debit] of [['/purchase', '采购订单', '供应商', 'PREVIEW-CG', '1405'], ['/sales', '销售订单', '客户', 'PREVIEW-XS', '1122']]) {
    await preview.goto(baseUrl + path)
    await preview.getByRole('button', { name: '新增' + noun, exact: true }).click()
    const editor = preview.getByRole('dialog', { name: noun + '编辑', exact: true })
    await editor.getByLabel('订单编号', { exact: true }).fill(code)
    await editor.getByLabel(party, { exact: true }).fill('预览登记方')
    await editor.getByLabel('商品 / 服务', { exact: true }).fill('预览商品服务')
    await editor.getByLabel('订单金额', { exact: true }).fill('0.29')
    await editor.getByLabel('来源单据登记', { exact: true }).fill('跨模块原始合同')
    await editor.getByRole('button', { name: '保存订单', exact: true }).click(); await expect(editor).toHaveCount(0)
    await preview.getByRole('button', { name: '编辑' + noun + ' ' + code, exact: true }).first().click()
    await editor.getByLabel(party, { exact: true }).fill('已修改预览方')
    await editor.getByRole('button', { name: '保存订单', exact: true }).click(); await expect(editor).toHaveCount(0)
    await preview.getByRole('button', { name: '查看' + noun + ' ' + code, exact: true }).first().click()
    const detail = preview.getByRole('dialog', { name: noun + '详情', exact: true })
    await expect(detail).toContainText('已修改预览方'); await expect(detail).toContainText('跨模块原始合同')
    await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
    await preview.getByRole('button', { name: '生成凭证', exact: true }).first().click()
    const voucher = preview.getByRole('table', { name: '凭证分录', exact: true })
    await expect(voucher.getByLabel('分录 1 会计科目', { exact: true })).toHaveValue(debit + ' · 测试科目' + debit)
    assert.equal(Number(await voucher.getByLabel('分录 1 借方金额', { exact: true }).inputValue()), 0.29)
  }
  const persisted = await preview.evaluate(() => JSON.parse(localStorage.getItem('accounting-preview-document-business-data-v2')))
  assert.equal(persisted.documentRecords[0].id, 'retained-document'); assert.equal(persisted.extra, 'retained metadata'); assert.equal(persisted.businessOrders.length, 2)
  assert.deepEqual(errors, []); await previewContext.close()
  console.log(JSON.stringify({ result: 'passed', scenes, xlsxDownloads, browserPreview: 'passed', scope: 'isolated IPC and disposable browser storage' }))
} finally { await browser.close(); if (server) await stopProcessTree(server) }
