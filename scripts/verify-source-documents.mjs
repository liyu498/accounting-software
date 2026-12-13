import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium } from 'playwright'
import { expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'

const baseUrl = process.env.SOURCE_DOCUMENT_TEST_URL || 'http://127.0.0.1:1431'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl)
  server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch { /* Starting. */ }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  if (!ready) { await stopProcessTree(server); throw new Error('Source document test server did not start') }
}
const browser = await chromium.launch({ headless: true })
fs.mkdirSync('output/playwright', { recursive: true })
try {
  const data = accountingLayoutData()
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await context.addInitScript(data => {
    sessionStorage.setItem('auth_token', crypto.randomUUID())
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    window.__sourceCalls = []; window.__sourceCompleted = []; window.__sourceReviewed = false
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      window.__sourceCalls.push({ command, args })
      if (command === 'get_companies') return [data.company, { ...data.company, id: 'source-other-company', name: '另一隔离账套', code: 'QA-OTHER' }]
      if (command === 'ensure_periods' || command === 'get_accounting_periods') return [{ ...data.period, id: args.companyId + '-october', company_id: args.companyId, period_month: 10, start_date: '2026-10-01', end_date: '2026-10-31', status: 'closed' }, { ...data.period, id: args.companyId === data.company.id ? data.period.id : args.companyId + '-november', company_id: args.companyId }]
      if (['get_external_invoice_sync_items', 'get_external_bank_sync_items'].includes(command)) { if (window.__sourceStageFail) throw new Error('模拟待复核读取失败'); return [] }
      if (command === 'get_invoices') {
        if (window.__sourceFail) throw new Error('模拟发票读取失败')
        if (args.periodId.endsWith('-october')) { await new Promise(resolve => setTimeout(resolve, 350)); window.__sourceCompleted.push('october') }
        const company = args.companyId; const type = args.invoiceType
        return ['pending', 'verified', 'matched'].map((status, index) => ({ id: type + '-' + status, company_id: window.__sourceForeign ? 'foreign-company' : company, period_id: args.periodId, invoice_type: type, invoice_no: type + '-' + (index + 1), invoice_code: 'CODE', invoice_date: args.periodId.endsWith('-october') ? '2026-10-10' : '2026-11-10', amount: window.__sourceBadMoney ? null : (index + 1) * 100, tax_amount: (index + 1) * 13, total_amount: (index + 1) * 113, tax_rate: 0.13, seller_name: '隔离供应商', seller_tax_id: 'QA-SELLER', buyer_name: '隔离购方', buyer_tax_id: 'QA-BUYER', status: type === 'input' && index === 0 && window.__sourceReviewed ? 'verified' : status, voucher_id: status === 'matched' ? 'source-voucher' : null, remarks: '原始备注', created_at: '2026-11-10', updated_at: '2026-11-10' }))
      }
      if (command === 'get_invoice_lines') {
        if (window.__sourceLineFail) throw new Error('模拟发票明细读取失败')
        const amount = args.invoiceId.endsWith('pending') ? 100 : args.invoiceId.endsWith('verified') ? 200 : 300
        return [0.6, 0.4].map((share, index) => ({ id: args.invoiceId + '-line-' + index, invoice_id: window.__sourceBadLine ? 'foreign-invoice' : args.invoiceId, company_id: args.companyId, line_no: index + 1, item_name: index ? '数据库维护' : '服务器租赁', specification: '标准规格', unit: '项', quantity: 1, unit_price: amount * share, amount: amount * share, tax_rate: 0.13, tax_amount: amount * share * 0.13, tax_classification_code: 'QA-CODE', created_at: '', updated_at: '' }))
      }
      if (command === 'get_invoice_tax_events') { if (window.__sourceTaxFail) throw new Error('模拟税务历史读取失败'); return [] }
      if (command === 'create_invoice_tax_event') {
        window.__sourceReviewed = true
        return { ...args.input, id: 'tax-event-1', invoice_id: args.invoiceId, company_id: args.companyId, occurred_at: '2026-11-10', operator: '隔离验收员' }
      }
      if (['update_invoice_with_lines', 'update_bank_transaction'].includes(command)) {
        if (window.__sourceWriteFail) throw new Error('模拟保存失败')
        if (window.__sourceHoldWrite) await new Promise(resolve => { window.__releaseSourceWrite = resolve })
        window.__sourceCompleted.push('write')
        return { ...args.input, id: args.id || args.input.id, invoice_type: args.input.invoice_type || 'input', total_amount: (args.input.amount || 0) + (args.input.tax_amount || 0), status: 'pending', created_at: '', updated_at: '' }
      }
      if (command === 'create_export_job') return { ...args.input, id: 'source-export', operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at: '2026-11-10T00:00:00Z', expires_at: null }
      if (command === 'get_company_accounts') return [{ id: 'source-account', company_id: args.companyId, account_name: '基本户', account_type: '银行账户', bank_name: '模拟银行', account_number: '0001', subject_code: 'BANK-A', opening_balance: 0, status: '启用' }]
      if (command === 'get_account_codes') return [{ company_id: args.companyId, code: 'BANK-A', name: '银行明细', is_detail: 1, is_enabled: 1, parent_code: null }]
      if (command === 'get_bank_transactions') {
        if (window.__sourceFail) throw new Error('模拟流水读取失败')
        if (args.period === '2026-10') { await new Promise(resolve => setTimeout(resolve, 350)); window.__sourceCompleted.push('october') }
        return [{ id: 'bank1', company_id: window.__sourceForeign ? 'foreign' : args.companyId, period: args.period, company_account_id: 'source-account', account_name: '基本户', serial_no: 'BANK-001', transaction_date: args.period + '-10', counterparty: '隔离客户', summary: '销售回款', income_amount: window.__sourceBadMoney ? null : 500, expense_amount: 0, balance: null, receipt_status: '待上传', match_result: null, voucher_id: null, voucher_number: null, status: '待匹配', created_at: '', updated_at: '' }]
      }
      throw new Error('Unexpected isolated source IPC: ' + command)
    } }
  }, data)
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  page.on('dialog', dialog => dialog.accept())
  await page.route('**/__source-test', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
    import {injectIntoGlobalHook} from '/@react-refresh'; injectIntoGlobalHook(window); window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type;
    const {useAuthStore}=await import('/src/stores/authStore.ts'); useAuthStore.setState({isAuthenticated:true,user:{id:'source-reviewer',username:'ui-reviewer',realName:'隔离验收员',role:'admin',roleId:null,permissions:[]}});
    history.replaceState(null,'','/invoices/input'); await import('/src/main.tsx');
  </script></body></html>` }))
  await page.goto(baseUrl + '/__source-test')
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' })
  const navigate = path => page.evaluate(path => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')) }, path)
  const choosePeriod = month => page.evaluate(async month => { const { usePeriodStore } = await import('/src/stores/periodStore.ts'); const state = usePeriodStore.getState(); state.setCurrentPeriod(state.periods.find(row => row.period_month === month).id) }, month)
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  let scenes = 0; let downloadedXlsx = 0
  const auditScene = async (label, dialog) => {
    if (process.env.SOURCE_DOCUMENT_SKIP_AUDIT === '1') return
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
      for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: 1000 })
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, label + ': page overflow')
        if (dialog) assert.equal(await page.getByRole('dialog').evaluate(element => element.scrollWidth > element.clientWidth + 1), false, label + ': dialog overflow')
        const audit = await new AxeBuilder({ page }).include(dialog ? 'dialog[open], [role="dialog"][aria-modal="true"]' : 'main main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
        assert.deepEqual(audit.violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target) })), [], label + ': accessibility')
        await page.screenshot({ path: `output/playwright/source-${label}-${theme}-${width}.png`, fullPage: true })
        scenes += 1
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.evaluate(() => document.documentElement.classList.remove('dark'))
  }
  for (const [path, value] of [['/invoices/input', 'input-1'], ['/invoices/output', 'output-1'], ['/bank', 'BANK-001']]) {
    console.log('Checking ' + path)
    await navigate(path)
    await expect(page.locator('main table').getByText(value, { exact: true }).first()).toBeVisible()
    if (path === '/bank') await expect(page.getByRole('navigation', { name: '已打开页面', exact: true }).locator('button[aria-current="page"]')).toHaveText('银行流水')
    await page.evaluate(() => { window.__sourceFail = true })
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await expect(page.locator('main table').getByText(value, { exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
    await page.evaluate(() => { window.__sourceFail = false })
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await expect(page.locator('main table').getByText(value, { exact: true }).first()).toBeVisible()
    for (const flag of ['__sourceForeign', '__sourceBadMoney']) {
      await page.evaluate(flag => { window[flag] = true }, flag)
      await page.getByRole('button', { name: '刷新', exact: true }).click()
      await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
      await expect(page.locator('main table').getByText(value, { exact: true })).toHaveCount(0)
      await page.evaluate(flag => { window[flag] = false }, flag)
      await page.getByRole('button', { name: '刷新', exact: true }).click()
      await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeEnabled()
    }
    await auditScene(value + '-ledger', false)
    const downloadEvent = page.waitForEvent('download')
    await page.getByRole('button', { name: '导出Excel', exact: true }).click()
    const download = await downloadEvent
    await download.saveAs(`output/playwright/source-${value}.xlsx`)
    const parsed = await readXlsxFile(await download.path())
    const rows = Array.isArray(parsed[0]?.data) ? parsed[0].data : parsed
    assert.ok(rows.some(row => row.includes(value) && row.includes(path === '/bank' ? 500 : 100) && row.includes(path === '/bank' ? 0 : 13)), 'export retains numeric values including zero')
    if (path === '/bank') assert.ok(rows.some(row => row.includes(value) && row.includes('未提供')), 'unknown bank balance is not exported as zero')
    downloadedXlsx += 1
    if (path.includes('invoices')) {
      const direction = path.endsWith('input') ? '进项' : '销项'
      await page.getByRole('button', { name: '查看发票 ' + value, exact: true }).first().click()
      const document = page.getByRole('dialog', { name: direction + '发票详情', exact: true })
      await expect(document.getByRole('rowheader', { name: /服务器租赁/ })).toBeVisible()
      await expect(document.getByRole('button', { name: '保存修改', exact: true })).toHaveCount(0)
      await auditScene(value + '-detail', true)
      await document.getByRole('button', { name: '关闭窗口', exact: true }).click()
      await page.evaluate(() => { window.__sourceLineFail = true })
      await page.getByRole('button', { name: '查看发票 ' + value, exact: true }).first().click()
      await expect(document.getByRole('alert')).toContainText('模拟发票明细读取失败')
      await expect(document.getByRole('table')).toHaveCount(0)
      await page.evaluate(() => { window.__sourceLineFail = false; window.__sourceBadLine = true })
      await document.getByRole('button', { name: '重试明细', exact: true }).click()
      await expect(document.getByRole('alert')).toContainText('不属于当前发票')
      await page.evaluate(() => { window.__sourceBadLine = false })
      await document.getByRole('button', { name: '重试明细', exact: true }).click()
      await expect(document.getByRole('rowheader', { name: /服务器租赁/ })).toBeVisible()
      await document.getByRole('button', { name: '关闭窗口', exact: true }).click()
      await page.evaluate(() => { window.__sourceLineFail = true })
      await page.getByRole('group', { name: value + '操作', exact: true }).getByRole('button', { name: '编辑', exact: true }).click()
      await expect(page.getByRole('dialog', { name: direction + '发票编辑', exact: true })).toHaveCount(0)
      await expect(page.getByText(/读取发票明细失败.*模拟发票明细读取失败/)).toBeVisible()
      await page.evaluate(() => { window.__sourceLineFail = false })
      await page.getByRole('group', { name: value + '操作', exact: true }).getByRole('button', { name: '编辑', exact: true }).click()
      const editor = page.getByRole('dialog', { name: direction + '发票编辑', exact: true })
      const lines = editor.locator('section').filter({ has: page.getByRole('heading', { name: '货物或服务明细', exact: true }) })
      const nameBox = await lines.getByLabel('第 1 行 · 名称 *', { exact: true }).boundingBox()
      const amountBox = await lines.getByLabel('不含税金额 *', { exact: true }).first().boundingBox()
      assert.ok(Math.abs(nameBox.y - amountBox.y) < 8, 'invoice item name and amount must share the same desktop row')
      await expect(lines.getByLabel('税额', { exact: true }).first()).toHaveValue('7.80')
      await auditScene(value + '-edit', true)
      await editor.getByLabel(path.endsWith('input') ? '业务备注' : '货物/服务或业务备注', { exact: true }).fill('保存失败后仍保留的修改')
      await page.evaluate(() => { window.__sourceWriteFail = true })
      await editor.getByRole('button', { name: '保存修改', exact: true }).click()
      await expect(editor.getByRole('alert')).toContainText('模拟保存失败')
      await expect(editor.getByLabel(path.endsWith('input') ? '业务备注' : '货物/服务或业务备注', { exact: true })).toHaveValue('保存失败后仍保留的修改')
      await page.evaluate(() => { window.__sourceWriteFail = false })
      await editor.getByRole('button', { name: '保存修改', exact: true }).click()
      await expect(editor).toHaveCount(0)
    } else {
      await page.getByRole('button', { name: '查看流水 ' + value, exact: true }).first().click()
      const detail = page.getByRole('dialog', { name: '银行流水详情', exact: true })
      await expect(detail.getByText('未提供', { exact: true })).toBeVisible()
      await expect(detail.getByRole('button', { name: '保存修改', exact: true })).toHaveCount(0)
      await auditScene(value + '-detail', true)
      await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
      await page.getByRole('group', { name: value + '操作', exact: true }).getByRole('button', { name: '编辑', exact: true }).click()
      const editor = page.getByRole('dialog', { name: '银行流水编辑', exact: true })
      await auditScene(value + '-edit', true)
      await editor.getByRole('button', { name: '支出', exact: true }).click()
      await expect(editor.getByLabel('交易金额', { exact: true })).toHaveValue('500')
      await editor.getByLabel('交易摘要', { exact: true }).fill('失败后保留的流水摘要')
      await page.evaluate(() => { window.__sourceWriteFail = true })
      await editor.getByRole('button', { name: '保存修改', exact: true }).click()
      await expect(editor.getByRole('alert')).toContainText('模拟保存失败')
      await expect(editor.getByLabel('交易摘要', { exact: true })).toHaveValue('失败后保留的流水摘要')
      await page.evaluate(() => { window.__sourceWriteFail = false })
      await editor.getByRole('button', { name: '保存修改', exact: true }).click()
      await expect(editor).toHaveCount(0)
      const payload = await page.evaluate(() => window.__sourceCalls.filter(row => row.command === 'update_bank_transaction').at(-1).args.input)
      assert.equal(payload.income_amount, 0); assert.equal(payload.expense_amount, 500)
    }
    // A write started in A cannot close a new editor after leaving and returning to A.
    const name = path === '/bank' ? '银行流水编辑' : (path.endsWith('input') ? '进项' : '销项') + '发票编辑'
    await page.getByRole('group', { name: value + '操作', exact: true }).getByRole('button', { name: '编辑', exact: true }).click()
    const editor = page.getByRole('dialog', { name, exact: true })
    await page.evaluate(() => { window.__sourceHoldWrite = true; window.__releaseSourceWrite = null })
    await editor.getByRole('button', { name: '保存修改', exact: true }).click()
    await page.waitForFunction(() => typeof window.__releaseSourceWrite === 'function')
    await choosePeriod(10)
    await expect(editor).toHaveCount(0)
    await choosePeriod(11)
    await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeEnabled()
    await page.getByRole('group', { name: value + '操作', exact: true }).getByRole('button', { name: '编辑', exact: true }).click()
    await expect(editor).toBeVisible()
    const completed = await page.evaluate(() => window.__sourceCompleted.filter(value => value === 'write').length)
    await page.evaluate(() => { window.__sourceHoldWrite = false; window.__releaseSourceWrite() })
    await page.waitForFunction(count => window.__sourceCompleted.filter(value => value === 'write').length > count, completed)
    await expect(editor).toBeVisible()
    await editor.getByRole('button', { name: '关闭窗口', exact: true }).click()
    if (path.endsWith('input')) {
      await page.evaluate(() => { window.__sourceTaxFail = true })
      await page.getByRole('button', { name: '发票 ' + value + ' 更多操作', exact: true }).first().click()
      await page.getByRole('menuitem', { name: '税务记录', exact: true }).click()
      const tax = page.getByRole('dialog', { name: '进项税务记录', exact: true })
      await expect(tax.getByRole('alert')).toContainText('模拟税务历史读取失败')
      await expect(tax.getByRole('button', { name: '追加记录', exact: true })).toBeDisabled()
      await page.evaluate(() => { window.__sourceTaxFail = false })
      await tax.getByRole('button', { name: '重试历史', exact: true }).click()
      await expect(tax.getByRole('button', { name: '追加记录', exact: true })).toBeEnabled()
      await auditScene(value + '-tax-history', true)
      await tax.getByRole('button', { name: '追加记录', exact: true }).click()
      await expect(tax).toHaveCount(0)
      await expect(page.getByRole('button', { name: '刷新', exact: true })).toBeEnabled()
      await page.getByRole('button', { name: '发票 ' + value + ' 更多操作', exact: true }).first().click()
      await page.getByRole('menuitem', { name: '税务记录', exact: true }).click()
      await expect(tax.getByRole('combobox', { name: '处理类型', exact: true })).toHaveValue('deduction_declared')
      await tax.getByRole('button', { name: '关闭窗口', exact: true }).click()
      await page.evaluate(() => { window.__sourceReviewed = false })
      await page.getByRole('button', { name: '刷新', exact: true }).click()
    }
    await choosePeriod(10)
    await expect(page.locator('main table').getByText(value, { exact: true }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: path === '/bank' ? '生成凭证' : '新建凭证', exact: true }).first()).toBeDisabled()
    await choosePeriod(11)
    await expect(page.locator('main table').getByText(value, { exact: true }).first()).toBeVisible()
    const priorRead = await page.evaluate(() => window.__sourceCompleted.filter(value => value === 'october').length)
    const priorCalls = await page.evaluate(() => window.__sourceCalls.length)
    await choosePeriod(10)
    await page.waitForFunction(count => window.__sourceCalls.slice(count).some(row => row.command === 'get_invoices' || row.command === 'get_bank_transactions'), priorCalls)
    await choosePeriod(11)
    await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeEnabled()
    await page.waitForFunction(count => window.__sourceCompleted.filter(value => value === 'october').length > count, priorRead)
    await expect(page.locator('main table').getByText('2026-10-10', { exact: true })).toHaveCount(0)
    if (path !== '/invoices/output') {
      await page.evaluate(() => { window.__sourceStageFail = true })
      await choosePeriod(10); await choosePeriod(11)
      await expect(page.getByRole('button', { name: /^(票池待复核|银行待复核)/ })).toBeVisible()
      await page.getByRole('button', { name: /^(票池待复核|银行待复核)/ }).click()
      await expect(page.getByRole('alert').filter({ hasText: '模拟待复核读取失败' })).toBeVisible()
      await page.evaluate(() => { window.__sourceStageFail = false })
      await page.getByRole('button', { name: path === '/bank' ? '重试待复核' : '重试票池', exact: true }).click()
      await expect(page.getByRole('alert').filter({ hasText: '模拟待复核读取失败' })).toHaveCount(0)
    }
    await page.evaluate(async () => { const { useCompanyStore } = await import('/src/stores/companyStore.ts'); useCompanyStore.getState().selectCompany('source-other-company') })
    await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeEnabled()
    const company = await page.evaluate(() => window.__sourceCalls.filter(row => ['get_invoices', 'get_bank_transactions'].includes(row.command)).at(-1).args.companyId)
    assert.equal(company, 'source-other-company')
    await page.evaluate(async id => { const { useCompanyStore } = await import('/src/stores/companyStore.ts'); useCompanyStore.getState().selectCompany(id) }, data.company.id)
    await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeEnabled()
  }
  assert.deepEqual(errors, [])
  assert.equal(await page.evaluate(() => window.__sourceCalls.some(row => /^(sync_external|submit_|confirm_tax)/.test(row.command))), false, 'no external adapter or tax submission writes')
  console.log(JSON.stringify({ result: 'passed', scenes, downloadedXlsx }, null, 2))
} finally { await browser.close(); await stopProcessTree(server) }
