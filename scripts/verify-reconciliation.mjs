import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium } from 'playwright'
import { expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'

const baseUrl = process.env.RECONCILIATION_TEST_URL || 'http://127.0.0.1:1432'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl)
  server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch { /* Starting. */ }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  if (!ready) { await stopProcessTree(server); throw new Error('Reconciliation test server did not start') }
}
const browser = await chromium.launch({ headless: true })
fs.mkdirSync('output/playwright', { recursive: true })
try {
  const data = accountingLayoutData()
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await context.addInitScript(data => {
    sessionStorage.setItem('auth_token', crypto.randomUUID())
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    window.__reviewCalls = []; window.__reviewCompleted = []; window.__reviewUnexpected = []
    const invoice = (status, index, args) => ({ id: 'review-i' + index, company_id: args.companyId, period_id: args.periodId, invoice_type: 'input', invoice_no: 'INV-' + index, invoice_code: 'CODE', invoice_date: '2026-11-10', amount: window.__reviewTinyAmounts ? 0.26 : 100, tax_amount: window.__reviewTinyAmounts ? 0.03 : 13, total_amount: window.__reviewTinyAmounts ? 0.29 : 113, tax_rate: 0.13, seller_name: '对账供应商', buyer_name: '购方', status, voucher_id: status === 'matched' ? (index === 1 ? window.__reviewLinkedTarget : 'review-v1') : null, remarks: '', created_at: '', updated_at: '' })
    const voucher = (index, args) => ({ id: 'review-v' + index, company_id: args.company_id, period_id: args.period_id, voucher_word_id: 'word', voucher_number: '记字第' + index + '号', sequence_num: index, voucher_date: '2026-11-10', summary: index === 205 ? '最后一张可关联草稿' : '对账验收', attachment_count: 0, status: index === 2 ? 'approved' : index === 3 ? 'reversed' : 'draft', total_debit: window.__reviewTinyAmounts ? (index === 204 ? 0.28 : 0.29) : index === 204 ? 120 : 113, total_credit: window.__reviewTinyAmounts ? (index === 204 ? 0.28 : 0.29) : index === 204 ? 120 : 113, is_deleted: 0, entries: [0, 1].map(line => ({ id: `review-e${index}-${line}`, voucher_id: 'review-v' + index, line_num: line + 1, account_code: line ? '2202' : '1002', account_name: line ? '应付账款' : '银行存款', direction: line ? 'credit' : 'debit', amount: window.__reviewTinyAmounts ? (index === 204 ? 0.28 : 0.29) : index === 204 ? 120 : 113 })) })
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__reviewCalls.push({ command, args })
      if (command === 'get_companies') return [data.company]
      if (command === 'ensure_periods' || command === 'get_accounting_periods') return [{ ...data.period, id: 'review-october', period_month: 10, start_date: '2026-10-01', end_date: '2026-10-31', status: 'closed' }, data.period]
      if (command === 'get_invoices') { if (args.periodId === 'review-october') { await new Promise(resolve => setTimeout(resolve, 350)); window.__reviewCompleted.push('october') } if (window.__reviewFailInvoices) throw new Error('模拟发票取数失败'); return ['verified', 'pending', 'matched'].map((status, index) => ({ ...invoice(window.__reviewLinked && index === 0 ? 'matched' : status, index + 1, args), ...(args.periodId === 'review-october' ? { invoice_no: 'OLD-INV-' + index } : {}) })) }
      if (command === 'query_vouchers') {
        if (window.__reviewFailVouchers) throw new Error('模拟凭证取数失败')
        const all = Array.from({ length: 205 }, (_, index) => voucher(index + 1, args.input))
        return { total: all.length, vouchers: all.slice((args.input.page - 1) * args.input.page_size, args.input.page * args.input.page_size) }
      }
      if (command === 'get_company_accounts') return [{ id: 'review-account', company_id: args.companyId, account_name: '基本户', account_type: '银行账户', bank_name: '模拟银行', account_number: '0001', subject_code: 'BANK-A', opening_balance: 0, status: '启用' }]
      if (command === 'get_account_codes') return [{ company_id: args.companyId, code: 'BANK-A', name: '银行明细', is_detail: 1, is_enabled: 1, parent_code: null }]
      if (command === 'get_bank_transactions') {
        if (args.period === '2026-10') { await new Promise(resolve => setTimeout(resolve, 350)); window.__reviewCompleted.push('october') }
        if (window.__reviewFailBank) throw new Error('模拟流水取数失败')
        return [0, 1].map(index => ({ id: 'review-bank' + index, company_id: window.__reviewForeignSource ? 'foreign' : args.companyId, period: args.period, company_account_id: 'review-account', account_name: '基本户', serial_no: (args.period === '2026-10' ? 'OLD-BANK-' : 'BANK-') + (index + 1), transaction_date: args.period + '-10', counterparty: '对账客户', summary: '收款', income_amount: 500, expense_amount: 0, balance: index ? 0 : null, receipt_status: index ? '已上传' : '待上传', voucher_id: null, voucher_number: null, match_result: null, status: '待匹配', created_at: '', updated_at: '' }))
      }
      if (command === 'get_bank_reconciliation_records') {
        if (args.period === '2026-10') { await new Promise(resolve => setTimeout(resolve, 350)); window.__reviewCompleted.push('october') }
        if (window.__reviewFailReconciliation) throw new Error('模拟对账取数失败')
        return [{ id: 'review-rc', company_id: args.companyId, period: args.period, reconciliation_no: args.period === '2026-10' ? 'OLD-RC' : 'RC-001', reconciliation_date: args.period + '-10', bank_transaction_id: 'review-bank0', account_name: '基本户', transaction_no: 'BANK-1', summary: '对账摘要', bank_amount: 500, book_amount: window.__reviewZeroDifference ? 500 : 450, difference_amount: window.__reviewBadDifference ? 999 : window.__reviewZeroDifference ? 0 : 50, voucher_no: '手填凭证号', match_status: '金额不符', owner: '验收员', status: '待处理', note: '待核对差额', created_at: '', updated_at: '' }]
      }
      if (['get_external_bank_sync_items', 'get_invoice_tax_events'].includes(command)) return []
      if (command === 'get_invoice_lines') return [{ id: 'review-line', company_id: args.companyId, invoice_id: args.invoiceId, line_no: 1, item_name: '服务器租赁', amount: 100, tax_amount: 13, tax_rate: 0.13, quantity: 1, unit_price: 100 }]
      if (command === 'match_invoice_to_voucher') { if (window.__reviewWriteFail) throw new Error('模拟关联失败'); window.__reviewLinked = true; window.__reviewLinkedTarget = args.voucherId; return null }
      if (['create_bank_reconciliation_record', 'update_bank_reconciliation_record', 'update_bank_transaction'].includes(command)) { if (window.__reviewWriteFail) throw new Error('模拟保存失败'); return { ...args.input, id: args.input.id || 'review-created', difference_amount: args.input.bank_amount - args.input.book_amount, created_at: '', updated_at: '' } }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') return { ...args.input, id: 'review-export', operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at: '2026-11-30T00:00:00Z', expires_at: null }
      window.__reviewUnexpected.push(command)
      throw new Error('Unexpected isolated review IPC: ' + command)
    } }
  }, data)
  const page = await context.newPage(); page.setDefaultTimeout(10000)
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  await page.route('**/__review-test', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
    import {injectIntoGlobalHook} from '/@react-refresh'; injectIntoGlobalHook(window); window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type;
    const {useAuthStore}=await import('/src/stores/authStore.ts'); useAuthStore.setState({isAuthenticated:true,user:{id:'review-actor',username:'ui-reviewer',realName:'隔离验收员',role:'admin',roleId:null,permissions:[]}});
    history.replaceState(null,'','/matching'); await import('/src/main.tsx');
  </script></body></html>` }))
  await page.goto(baseUrl + '/__review-test')
  await expect(page.getByRole('heading', { name: '票据凭证匹配', exact: true })).toBeVisible()
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' })
  const navigate = path => page.evaluate(path => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')) }, path)
  let scenes = 0; let downloadedXlsx = 0
  const auditScene = async (label, dialog = false) => {
    if (process.env.REVIEW_SKIP_AUDIT === '1') return
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
      for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: 1000 })
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, label + ': page overflow')
        if (dialog) assert.equal(await page.getByRole('dialog').evaluate(node => node.scrollWidth > node.clientWidth + 1), false, label + ': dialog overflow')
        const audit = await new AxeBuilder({ page }).include(dialog ? 'dialog[open], [role="dialog"][aria-modal="true"]' : 'main main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
        assert.deepEqual(audit.violations.map(row => ({ id: row.id, targets: row.nodes.map(node => node.target) })), [], label + ': accessibility')
        await page.screenshot({ path: `output/playwright/review-${label}-${theme}-${width}.png`, fullPage: true }); scenes += 1
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.evaluate(() => document.documentElement.classList.remove('dark'))
  }
  const routes = [
    ['matching', '/matching', 'INV-1', '刷新候选', '__reviewFailVouchers'],
    ['bank', '/bank/reconciliation', 'RC-001', '刷新', '__reviewFailReconciliation'],
    ['bills', '/bills', 'BANK-1', '刷新', '__reviewFailBank'],
  ].filter(row => !process.env.REVIEW_TEST_TARGET || row[0] === process.env.REVIEW_TEST_TARGET)
  for (const [name, path, value, refresh, flag] of routes) {
    console.log('Checking ' + path)
    await navigate(path)
    await expect(page.locator('main table').getByText(value, { exact: true }).first()).toBeVisible()
    await page.evaluate(flag => { window[flag] = true }, flag)
    await page.getByRole('button', { name: refresh, exact: true }).click()
    await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
    await expect(page.locator('main table').getByText(value, { exact: true })).toHaveCount(0)
    await page.evaluate(flag => { window[flag] = false }, flag)
    await page.getByRole('button', { name: refresh, exact: true }).click()
    await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeEnabled()
    await auditScene(name + '-list')
    const downloadEvent = page.waitForEvent('download')
    await page.getByRole('button', { name: '导出Excel', exact: true }).click()
    const download = await downloadEvent
    await download.saveAs('output/playwright/review-' + name + '.xlsx')
    const parsed = await readXlsxFile(await download.path())
    const rows = Array.isArray(parsed[0]?.data) ? parsed[0].data : parsed
    assert.ok(rows.some(row => row.includes(value) && row.includes(name === 'matching' ? 113 : 500)), 'export preserves numeric money')
    if (name === 'bills') assert.ok(rows.some(row => row.includes(value) && row.includes(0) && row.includes('未提供')))
    downloadedXlsx += 1
    if (name === 'matching') {
      await page.evaluate(() => { window.__reviewTinyAmounts = true })
      await page.getByRole('button', { name: '刷新候选', exact: true }).click()
      await page.getByRole('button', { name: '复核发票 INV-1', exact: true }).click()
      await page.getByRole('combobox', { name: '目标凭证', exact: true }).selectOption('review-v204')
      let confirmation = ''
      page.once('dialog', dialog => { confirmation = dialog.message(); return dialog.dismiss() })
      await page.getByRole('button', { name: '确认人工关联', exact: true }).click()
      assert.match(confirmation, /金额差异为 0\.01 元/, 'one cent is a difference, not a reconciled amount')
      page.once('dialog', dialog => dialog.accept())
      await page.getByRole('button', { name: '确认人工关联', exact: true }).click()
      const row = page.getByRole('table').locator('tbody tr').filter({ has: page.getByRole('button', { name: '复核发票 INV-1', exact: true }) })
      await expect(row).toContainText('差异复核')
      const tinyDownloadEvent = page.waitForEvent('download')
      await page.getByRole('button', { name: '导出Excel', exact: true }).click()
      const tinyDownload = await tinyDownloadEvent
      await tinyDownload.saveAs('output/playwright/review-matching-cent.xlsx')
      const tinyParsed = await readXlsxFile(await tinyDownload.path())
      const tinyRows = Array.isArray(tinyParsed[0]?.data) ? tinyParsed[0].data : tinyParsed
      assert.ok(tinyRows.some(row => row.includes('INV-1') && row.includes(0.01) && row.includes('差异复核')))
      downloadedXlsx += 1
      await auditScene('matching-cent-difference')
      await page.evaluate(() => { window.__reviewTinyAmounts = false; window.__reviewLinked = false })
      await page.getByRole('button', { name: '刷新候选', exact: true }).click()
      assert.deepEqual(await page.evaluate(() => window.__reviewCalls.filter(row => row.command === 'query_vouchers').slice(0, 3).map(row => row.args.input.page)), [1, 2, 3])
      await page.getByRole('button', { name: '复核发票 INV-2', exact: true }).click()
      await expect(page.getByRole('button', { name: '确认人工关联', exact: true })).toBeDisabled()
      await page.getByRole('button', { name: '复核发票 INV-3', exact: true }).click()
      await expect(page.getByRole('combobox', { name: '目标凭证', exact: true })).toHaveCount(0)
      await page.getByRole('button', { name: '复核发票 INV-1', exact: true }).click()
      const target = page.getByRole('combobox', { name: '目标凭证', exact: true })
      await expect(target.locator('option[value="review-v2"]')).toHaveCount(0)
      await expect(target.locator('option[value="review-v3"]')).toHaveCount(0)
      await page.getByRole('searchbox', { name: '搜索目标凭证', exact: true }).fill('最后一张')
      await target.selectOption('review-v205')
      await auditScene('matching-candidate')
      const before = await page.evaluate(() => window.__reviewCalls.filter(row => row.command === 'match_invoice_to_voucher').length)
      page.once('dialog', dialog => dialog.dismiss())
      await page.getByRole('button', { name: '确认人工关联', exact: true }).click()
      assert.equal(await page.evaluate(() => window.__reviewCalls.filter(row => row.command === 'match_invoice_to_voucher').length), before)
      await page.evaluate(() => { window.__reviewWriteFail = true })
      page.once('dialog', dialog => dialog.accept())
      await page.getByRole('button', { name: '确认人工关联', exact: true }).click()
      await expect(page.getByRole('status').filter({ hasText: '模拟关联失败' })).toBeVisible()
      await expect(target).toHaveValue('review-v205')
      await page.evaluate(() => { window.__reviewWriteFail = false })
      page.once('dialog', dialog => dialog.accept())
      await page.getByRole('button', { name: '确认人工关联', exact: true }).click()
      await expect(page.locator('main table a[href="/vouchers/detail/review-v205"]')).toBeVisible()
      await page.getByRole('button', { name: '查看发票 INV-1', exact: true }).click()
      const detail = page.getByRole('dialog', { name: '进项发票详情', exact: true })
      await expect(detail.getByRole('rowheader', { name: /服务器租赁/ })).toBeVisible()
      await auditScene('matching-invoice-detail', true)
      await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
    } else if (name === 'bank') {
      await page.getByRole('button', { name: '查看对账 RC-001', exact: true }).click()
      const detail = page.getByRole('dialog', { name: '银行对账详情', exact: true })
      await expect(detail.getByRole('button', { name: '保存对账', exact: true })).toHaveCount(0)
      await expect(detail.getByText('待核对差额', { exact: true })).toBeVisible()
      await auditScene('bank-detail', true)
      await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
      await page.getByRole('button', { name: '编辑对账', exact: true }).click()
      const editor = page.getByRole('dialog', { name: '银行对账编辑', exact: true })
      await expect(editor.getByLabel('银行金额 *', { exact: true })).toHaveAttribute('readonly', '')
      await editor.getByLabel('对账日期 *', { exact: true }).fill('2026-10-10')
      await editor.getByRole('button', { name: '保存对账', exact: true }).click()
      await expect(editor.getByRole('alert')).toContainText('对账日期不属于当前账期')
      await editor.getByLabel('对账日期 *', { exact: true }).fill('2026-11-10')
      await editor.getByRole('combobox', { name: '处理状态', exact: true }).selectOption('已完成')
      await editor.getByRole('button', { name: '保存对账', exact: true }).click()
      await expect(editor.getByRole('alert')).toContainText('有差异')
      await editor.getByRole('combobox', { name: '处理状态', exact: true }).selectOption('待处理')
      await editor.getByLabel('差异说明', { exact: true }).fill('保存失败后保留输入')
      await page.evaluate(() => { window.__reviewWriteFail = true })
      await editor.getByRole('button', { name: '保存对账', exact: true }).click()
      await expect(editor.getByRole('alert')).toContainText('模拟保存失败')
      await expect(editor.getByLabel('差异说明', { exact: true })).toHaveValue('保存失败后保留输入')
      await auditScene('bank-editor', true)
      await page.evaluate(() => { window.__reviewWriteFail = false })
      await editor.getByRole('button', { name: '保存对账', exact: true }).click()
      await expect(editor).toHaveCount(0)
      await page.getByRole('button', { name: '查看来源流水', exact: true }).click()
      await expect(page.getByRole('dialog', { name: '银行流水详情', exact: true })).toBeVisible()
      await page.getByRole('dialog').getByRole('button', { name: '关闭窗口', exact: true }).click()
      await page.evaluate(() => { window.__reviewZeroDifference = true })
      await page.getByRole('button', { name: '刷新', exact: true }).click()
      await expect(page.getByRole('table').locator('tbody tr').first()).toContainText('待核对')
      await expect(page.getByRole('table').locator('tbody tr').first()).not.toContainText('已核对')
      for (const flag of ['__reviewBadDifference', '__reviewForeignSource']) {
        await page.evaluate(flag => { window[flag] = true }, flag)
        await page.getByRole('button', { name: '刷新', exact: true }).click()
        await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
        await expect(page.getByRole('table')).toHaveCount(0)
        await page.evaluate(flag => { window[flag] = false }, flag)
        await page.getByRole('button', { name: '刷新', exact: true }).click()
        await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeEnabled()
      }
      await page.evaluate(() => { window.__reviewZeroDifference = false })
    } else {
      await page.getByRole('button', { name: '待补回单', exact: true }).click()
      await expect(page.getByRole('button', { name: '查看流水 BANK-1', exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '查看流水 BANK-2', exact: true })).toHaveCount(0)
      await page.getByRole('button', { name: '查看流水 BANK-1', exact: true }).click()
      await auditScene('bill-detail', true)
      await page.getByRole('dialog').getByRole('button', { name: '关闭窗口', exact: true }).click()
      await page.getByRole('button', { name: '关联回单', exact: true }).count().then(count => assert.equal(count, 0, 'a text flag must not pretend to attach a receipt file'))
      await page.getByRole('group', { name: 'BANK-1操作', exact: true }).getByRole('button', { name: '编辑', exact: true }).click()
      const editor = page.getByRole('dialog', { name: '银行流水编辑', exact: true })
      await auditScene('bill-editor', true)
      await editor.getByRole('button', { name: '关闭窗口', exact: true }).click()
    }
    await page.evaluate(() => { window.__reviewLinked = false })
    const choosePeriod = month => page.evaluate(async month => { const { usePeriodStore } = await import('/src/stores/periodStore.ts'); const state = usePeriodStore.getState(); state.setCurrentPeriod(state.periods.find(row => row.period_month === month).id) }, month)
    await choosePeriod(10)
    await expect(page.getByText('已结账', { exact: true }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeEnabled()
    if (name === 'matching') {
      await page.getByRole('button', { name: '复核发票 OLD-INV-0', exact: true }).click()
      await page.getByRole('combobox', { name: '目标凭证', exact: true }).selectOption('review-v205')
      await expect(page.getByRole('button', { name: '确认人工关联', exact: true })).toBeDisabled()
    } else if (name === 'bank') {
      await expect(page.getByRole('button', { name: '新建对账', exact: true })).toBeDisabled()
      await expect(page.getByRole('button', { name: '编辑对账', exact: true }).first()).toBeDisabled()
    } else {
      await expect(page.getByRole('button', { name: '登记账单', exact: true })).toBeDisabled()
      await expect(page.getByRole('button', { name: '生成凭证', exact: true }).first()).toBeDisabled()
    }
    await choosePeriod(11)
    await expect(page.locator('main table').getByText(value, { exact: true }).first()).toBeVisible()
    const completed = await page.evaluate(() => window.__reviewCompleted.length)
    const calls = await page.evaluate(() => window.__reviewCalls.length)
    await choosePeriod(10)
    await page.waitForFunction(count => window.__reviewCalls.slice(count).some(row => ['get_invoices', 'get_bank_reconciliation_records', 'get_bank_transactions'].includes(row.command)), calls)
    await choosePeriod(11)
    await expect(page.locator('main table').getByText(value, { exact: true }).first()).toBeVisible()
    await page.waitForFunction(count => window.__reviewCompleted.length > count, completed)
    await expect(page.locator('main table').getByText(/^OLD-/)).toHaveCount(0)
  }
  assert.deepEqual(errors, [])
  assert.deepEqual(await page.evaluate(() => window.__reviewUnexpected), [])
  console.log(JSON.stringify({ result: 'passed', scenes, downloadedXlsx }))
} finally { await browser.close(); await stopProcessTree(server) }
