import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import AxeBuilder from '@axe-core/playwright'
import { expect } from '@playwright/test'
import { chromium } from 'playwright'
import { readSheet } from 'read-excel-file/node'
import { p2bReviewData } from '../tests/fixtures/p2b-review-data.mjs'
import { chooseConfirmation } from './confirm-dialog.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'

const port = '1634'
const origin = 'http://127.0.0.1:' + port
const output = 'output/playwright/p5c-review'
const viewport = { width: 1440, height: 900 }
const { company, period, previous, voucher, storage, invoices } = p2bReviewData()
const label = '2026-11'
const day = date => label + '-' + date
const company_id = company.id
const stamp = day('01') + 'T10:00:00.000Z'
const bankName = '验收银行基本户'
const accounts = [['100201', bankName, 'asset'], ['6001', '主营业务收入', 'income']].map(([code, name, account_type]) => ({
  company_id, code, name, account_type, is_enabled: 1, is_detail: 1, level: 1, parent_code: null,
  normal_balance: account_type === 'asset' ? 'debit' : 'credit', has_quantity: 0, has_auxiliary: 0,
}))
const makeVoucher = (id, number, value, status = 'approved') => {
  const entries = [0, 1].map(i => ({ ...voucher.entries[0],
    id: id + '-' + i, voucher_id: id, line_num: i + 1, account_code: accounts[i].code, account_name: accounts[i].name,
    direction: (i === 0) === (value > 0) ? 'debit' : 'credit', amount: Math.abs(value),
    currency_id: null, exchange_rate: null, original_amount: null,
  }))
  return { ...voucher, id, sequence_num: number, voucher_number: '记-' + number, voucher_date: day('12'), entries, status, total_debit: Math.abs(value), total_credit: Math.abs(value) }
}
const vouchers = [
  makeVoucher('v-explicit', 1, 100), makeVoucher('v-diff', 2, 19), makeVoucher('v-unique', 3, 40),
  makeVoucher('v-amb-a', 4, 30), makeVoucher('v-amb-b', 5, 30), makeVoucher('v-book-out', 6, -8),
  makeVoucher('v-draft', 7, 12, 'draft'),
]
const bank = (serial_no, value, extra = {}) => ({
  ...storage['accounting-preview-agency-data-v1'].bankTransactions[0], id: 'bank-' + serial_no,
  serial_no, company_account_id: 'bank-account', account_name: bankName, transaction_date: day('12'),
  income_amount: Math.max(value, 0), expense_amount: Math.max(-value, 0), counterparty: null, balance: null, ...extra,
})
const settlementBank = (serial, amount, counterparty) => bank(serial, amount, { counterparty, company_account_id: 'other-account', account_name: '往来收付账户' })
const banks = [
  bank('B-EXPLICIT', 100, { voucher_id: 'v-explicit', voucher_number: '记-1' }),
  bank('B-DIFF', 20, { voucher_id: 'v-diff', voucher_number: '记-2' }),
  bank('B-UNIQUE', 40), bank('B-AMB', 30), bank('B-IN', 9), bank('B-OUT', -15),
  settlementBank('AR-FIFO', 91.03, ' 远航Ａ公司 '), settlementBank('AR-EXTRA', 60.02, '海岚客户'),
  settlementBank('AP-USED', -19.01, '远帆供应商'), settlementBank('AP-NEW', -65.01, '远帆供应商'),
]
const invoice = (type, invoice_no, total_amount, party, date, status = 'verified') => ({
  ...invoices.find(row => row.invoice_type === type), id: invoice_no, invoice_no, total_amount,
  amount: total_amount, tax_amount: 0, tax_rate: 0, invoice_date: day(date), status,
  [type === 'input' ? 'seller_name' : 'buyer_name']: party,
})
const testInvoices = [
  invoice('output', 'OUT-02', 50.02, '远航A公司', '05', 'matched'), invoice('output', 'OUT-01', 60.01, '远航A公司', '04'),
  invoice('output', 'OUT-EXTRA', 25.02, '海岚客户', '06'), invoice('output', 'OUT-OPEN', 17.01, '山海客户', '08'),
  invoice('output', 'OUT-PENDING', 100, '远航A公司', '07', 'pending'),
  invoice('input', 'IN-OLD', 93.03, '远帆供应商', '01'), invoice('input', 'IN-NEW', 35.01, '远帆供应商', '03'),
]
const history = {
  id: 'closed-ap', companyId: company_id, period: '2026-10', settlementType: 'payable', settlementNo: 'AP-HISTORY',
  settlementDate: '2026-10-20', counterparty: '远帆供应商', invoiceNo: 'IN-OLD', transactionNo: 'AP-USED',
  totalAmount: 93.03, settledAmount: 19.01, balanceAmount: 74.02, settlementMethod: '人工登记',
  owner: '验收人员', status: '部分核销', sourceDocument: '历史采购', createdAt: '2026-10-20T10:00:00.000Z', updatedAt: '2026-10-20T10:00:00.000Z',
}
const payable = {
  ...history, id: 'open-ap', period: label, settlementDate: day('02'), settlementNo: 'AP-OPEN', invoiceNo: 'IN-OPEN', transactionNo: null,
  totalAmount: 50, settledAmount: 20, balanceAmount: 30, createdAt: stamp, updatedAt: stamp,
}
const original = {
  id: 'existing-reconcile', company_id, period: label, reconciliation_date: day('12'), reconciliation_no: 'REC-REVIEW-001',
  bank_transaction_id: 'bank-B-EXPLICIT', account_name: bankName, transaction_no: 'B-EXPLICIT', summary: null,
  bank_amount: 100, book_amount: 0, difference_amount: 100, voucher_no: null, match_status: '待人工对账', owner: '验收人员',
  status: '待处理', note: null, created_at: stamp, updated_at: stamp,
}
Object.assign(storage, {
  'accounting-preview-account-code-data-v1': accounts,
  'accounting-preview-company-accounts-v2': [{ id: 'bank-account', company_id, account_name: bankName,
    account_type: '银行账户', account_number: '0001', subject_code: '100201', bank_name: '验收银行', opening_balance: 0, status: '启用' }],
  'accounting-preview-vouchers-v1': vouchers,
  'accounting-preview-invoices-v1': testInvoices,
  'accounting-preview-invoice-lines-v1': [],
  'accounting-preview-bank-reconciliations-v1': [original],
  'accounting-preview-settlement-data-v1': [history, payable],
})
storage['accounting-preview-agency-data-v1'].bankTransactions = banks

const screenshots = [], audits = [], errors = [], external = [], observations = []
const server = spawnNpm(['run', 'dev', '--', '--host', '127.0.0.1', '--port', port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
let browser
try {
  let ready = false
  for (let i = 0; i < 100 && server.exitCode === null; i++) {
    try { if ((await fetch(origin)).ok) { ready = true; break } } catch {}
    await delay(200)
  }
  assert.ok(ready, 'P5-C review server did not start')
  await mkdir(output, { recursive: true })
  browser = await chromium.launch()
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport, colorScheme: theme })
    await context.grantPermissions(['local-network-access'], { origin })
    await context.addInitScript(({ storage, theme }) => {
      if (sessionStorage.getItem('p5c-ready')) return
      for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, JSON.stringify(value))
      localStorage.setItem('app-theme-mode', theme)
      sessionStorage.setItem('p5c-ready', '1')
    }, { storage, theme })
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) { external.push(url.href); return route.abort() }
      return route.continue()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    page.on('dialog', dialog => { errors.push('Unexpected native dialog: ' + dialog.type()); void dialog.dismiss() })
    const go = path => page.goto(origin + path)
    const popup = name => page.getByRole('dialog', { name, exact: true })
    const bankDialog = popup('银企自动对账')
    const settlementDialog = popup('单据自动核销')
    const open = async title => {
      const button = page.getByRole('button', { name: title, exact: true })
      await expect(button).toBeEnabled()
      await button.click()
      await expect(popup(title)).toBeVisible()
    }
    const confirm = async (button, choice = 'confirm') => {
      await expect(button).toBeEnabled()
      await button.click()
      await expect(page.getByRole('alertdialog')).toContainText('不生成、审核或过账凭证')
      await chooseConfirmation(page, choice)
    }
    const waitWritten = async dialog => {
      try { await expect(dialog).toHaveCount(0) }
      catch (error) { throw new Error((await dialog.innerText()) + '\n' + error.message) }
    }
    const read = () => page.evaluate(() => {
      const get = key => JSON.parse(localStorage.getItem(key))
      return {
        bank: get('accounting-preview-bank-reconciliations-v1'), settlements: get('accounting-preview-settlement-data-v1'),
        audit: get('accounting-preview-agency-data-v1').operationAuditLogs || [],
        vouchers: get('accounting-preview-vouchers-v1'), invoices: get('accounting-preview-invoices-v1'),
      }
    })
    const dialogSelector = 'dialog[open]:not([role="alertdialog"])'
    async function audit(name, selector, screenshot = true) {
      const root = page.locator(selector)
      await expect(root).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      const layout = await root.evaluate(el => ({
        dark: document.documentElement.classList.contains('dark'), pageOverflow: document.documentElement.scrollWidth - innerWidth,
        rootOverflow: el.scrollWidth - el.clientWidth,
      }))
      assert.equal(layout.dark, theme === 'dark')
      assert.ok(layout.pageOverflow <= 0 && layout.rootOverflow <= 1, name + ': ' + JSON.stringify(layout))
      const result = await new AxeBuilder({ page }).include(selector).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
      assert.deepEqual(result.violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => ({ target: node.target, reason: node.failureSummary })) })), [], name + ' Axe ' + theme)
      audits.push({ name, theme, width: page.viewportSize().width, violations: result.violations.length, ...layout })
      if (!screenshot) return
      const path = join(output, name + '-' + theme + '.png')
      const png = await page.screenshot({ path, animations: 'disabled' })
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1440, 900])
      screenshots.push(path)
      console.log(path)
    }

    await go('/bank/reconciliation')
    await open('银企自动对账')
    const adjustment = bankDialog.getByRole('table', { name: '1002 余额调节表' })
    await expect(adjustment).toContainText('未提供对账单余额')
    await expect(bankDialog).toContainText('待补对账单余额')
    await expect(bankDialog).toContainText('含草稿 1 张')
    for (const text of ['企业已收、银行未收', '企业已付、银行未付', '银行已收、企业未收', '银行已付、企业未付']) await expect(adjustment).toContainText(text)
    await expect(adjustment.getByRole('row', { name: /企业已收、银行未收/ })).toContainText('91.00')
    await expect(adjustment.getByRole('row', { name: /企业已付、银行未付/ })).toContainText('8.00')
    const showDrafts = bankDialog.getByRole('checkbox', { name: '账面口径包含待审核草稿凭证' })
    await showDrafts.uncheck()
    await expect(adjustment.getByRole('row', { name: /企业已收、银行未收/ })).toContainText('79.00')
    await expect(bankDialog).toContainText('仅已审核')
    await showDrafts.check()
    await bankDialog.getByRole('textbox', { name: '对账单期末余额（元）' }).fill('184')
    await expect(bankDialog).toContainText('调节相符')
    await expect(adjustment.getByRole('row', { name: /调节后银行存款余额/ })).toContainText('267.00')
    const downloadEvent = page.waitForEvent('download')
    await bankDialog.getByRole('button', { name: '导出余额调节表' }).click()
    const download = await downloadEvent
    assert.equal(download.suggestedFilename(), '银行存款余额调节表-2026-11.xlsx')
    const exported = await readSheet(await download.path())
    assert.ok(exported.some(row => row[0] === '调节后银行存款余额' && row[1] === 267 && row[3] === 267))
    const bankTable = bankDialog.getByRole('table', { name: '银行对账写入预览' })
    await expect(bankTable.getByRole('row', { name: /B-EXPLICIT/ })).toContainText('已匹配 · 更新')
    await expect(bankTable.getByRole('row', { name: /B-DIFF/ })).toContainText('金额不符')
    await expect(bankTable.getByRole('row', { name: /B-UNIQUE/ })).toContainText('自动同额匹配')
    await expect(bankTable.getByRole('row', { name: /B-AMB/ })).toContainText('记-4、记-5')
    await audit('bank-balance-adjustment-preview', dialogSelector)
    await page.setViewportSize({ width: 390, height: 844 })
    await audit('bank-preview-narrow', dialogSelector, false)
    await page.setViewportSize(viewport)
    await bankDialog.getByRole('checkbox', { name: /同步将企业已记账/ }).check()
    await expect(bankTable).toContainText('BOOK-记-6-1')
    const writeBank = bankDialog.getByRole('button', { name: '写入对账清单' })
    await confirm(writeBank, 'cancel')
    assert.deepEqual((await read()).bank, [original])
    const changeSource = summary => page.evaluate(summary => {
      const key = 'accounting-preview-agency-data-v1'
      const agency = JSON.parse(localStorage.getItem(key))
      agency.bankTransactions.find(row => row.serial_no === 'B-IN').summary = summary
      localStorage.setItem(key, JSON.stringify(agency))
    }, summary)
    await changeSource('预检后修改')
    await confirm(writeBank)
    await expect(bankDialog.getByRole('alert')).toContainText('来源或已登记记录已变化')
    assert.deepEqual((await read()).bank, [original])
    await changeSource(banks.find(row => row.serial_no === 'B-IN').summary)
    await bankDialog.getByRole('button', { name: '重新预检' }).click()
    await confirm(writeBank)
    await waitWritten(bankDialog)
    await expect(page.getByRole('table', { name: '银行对账清单' })).toContainText('B-UNIQUE')
    await audit('bank-reconciliation-after-auto-match', 'main main')
    const saved = (await read()).bank
    assert.equal(saved.length, 11)
    assert.equal(saved.find(row => row.id === original.id).status, '已完成')
    assert.equal(saved.find(row => row.transaction_no === 'B-DIFF').difference_amount, 1)
    assert.equal(saved.find(row => row.transaction_no === 'B-AMB').match_status, '待人工对账')
    assert.equal(saved.find(row => row.transaction_no === 'BOOK-记-6-1').bank_transaction_id, null)
    await open('银企自动对账')
    await bankDialog.getByRole('checkbox', { name: /同步将企业已记账/ }).check()
    await expect(bankTable).toContainText('已存在跳过')
    await expect(writeBank).toBeDisabled()
    assert.deepEqual((await read()).bank, saved)
    await bankDialog.getByRole('button', { name: '关闭窗口' }).click()

    await go('/settlement/receivable')
    await open('单据自动核销')
    const table = settlementDialog.getByRole('table', { name: '核销写入预览' })
    const row = id => table.getByRole('row', { name: new RegExp(id) })
    const writeSettlement = settlementDialog.getByRole('button', { name: /^写入核销登记/ })
    await expect(row('OUT-01')).toContainText('AR-FIFO ¥60.01')
    await expect(row('OUT-02')).toContainText('AR-FIFO ¥31.02')
    await expect(row('OUT-02')).toContainText('部分核销')
    await expect(row('OUT-02')).toContainText('19.00')
    await expect(settlementDialog).toContainText('收款超出本期可核销单据 ¥35.00，超出部分未自动冲抵')
    await expect(settlementDialog).toContainText('待复核发票')
    await audit('receivable-auto-settlement-preview', dialogSelector)
    await page.setViewportSize({ width: 390, height: 844 })
    await audit('receivable-preview-narrow', dialogSelector, false)
    await page.setViewportSize(viewport)
    const hang = settlementDialog.getByRole('checkbox', { name: /同时登记尚无收付款/ })
    await expect(row('OUT-OPEN').getByRole('checkbox')).toBeChecked()
    await hang.uncheck()
    await expect(row('OUT-OPEN').getByRole('checkbox')).toHaveCount(0)
    await expect(writeSettlement).toHaveText('写入核销登记（3）')
    await row('OUT-01').getByRole('checkbox').uncheck()
    await expect(row('OUT-02').getByRole('checkbox')).not.toBeChecked()
    await row('OUT-02').getByRole('checkbox').check()
    await expect(row('OUT-01').getByRole('checkbox')).toBeChecked()
    await settlementDialog.getByRole('combobox', { name: '预检筛选' }).selectOption('异常与跳过')
    await expect(row('OUT-PENDING')).toContainText('发票待复核')
    await expect(row('OUT-01')).toHaveCount(0)
    await confirm(writeSettlement)
    await waitWritten(settlementDialog)
    const receivable = (await read()).settlements.filter(item => item.settlementType === 'receivable')
    assert.deepEqual(receivable.map(item => [item.invoiceNo, item.settledAmount, item.balanceAmount]).sort(), [['OUT-01', 60.01, 0], ['OUT-02', 31.02, 19], ['OUT-EXTRA', 25.02, 0]])
    await open('单据自动核销')
    await settlementDialog.getByRole('checkbox', { name: /同时登记尚无收付款/ }).uncheck()
    await expect(writeSettlement).toBeDisabled()
    await settlementDialog.getByRole('button', { name: '关闭窗口' }).click()

    await go('/settlement/payable')
    await open('单据自动核销')
    await expect(settlementDialog).toContainText('含历史已结账未清记录，不自动跨期改写')
    await expect(row('IN-OLD').filter({ hasText: /含历史/ }).getByRole('checkbox')).toHaveCount(0)
    await expect(row('IN-OPEN')).toContainText('AP-NEW ¥30.00')
    await expect(row('IN-NEW')).toContainText('AP-NEW ¥35.01')
    await audit('payable-preview', dialogSelector, false)
    await confirm(writeSettlement)
    await waitWritten(settlementDialog)
    await expect(page.getByRole('table', { name: '应付核销金额台账' })).toContainText('IN-NEW')
    await audit('payable-settlement-after-auto-match', 'main main')
    const final = await read()
    assert.deepEqual(final.settlements.find(item => item.id === history.id), history)
    assert.equal(final.settlements.find(item => item.id === payable.id).settledAmount, 50)
    assert.equal(final.settlements.find(item => item.invoiceNo === 'IN-NEW').settledAmount, 35.01)
    assert.equal(final.audit.filter(item => item.module_name === '银企自动对账').length, 11)
    assert.equal(final.audit.filter(item => item.module_name === '单据自动核销').length, 5)
    assert.ok(final.audit.every(item => item.operator && item.object_ref && item.created_at))
    assert.deepEqual(final.vouchers.map(row => [row.id, row.status]), vouchers.map(row => [row.id, row.status]))
    assert.deepEqual(final.invoices, testInvoices)

    // Try a direct IPC update against the closed period, then test the UI gate.
    const closed = await page.evaluate(async row => {
      const { settlementRecordApi } = await import('/src/lib/api/banking.ts')
      return settlementRecordApi.updateSettlementRecord({ ...row, settledAmount: row.totalAmount })
    }, history)
    assert.equal(closed.success, false)
    assert.match(closed.error, /未开放/)
    await page.getByRole('button', { name: '全部账期当前未清', exact: true }).click()
    await expect(page.getByRole('button', { name: '单据自动核销', exact: true })).toBeDisabled()
    assert.deepEqual((await read()).settlements.find(item => item.id === history.id), history)
    observations.push({ theme, bankRecords: saved.length, receivable: receivable.length, payableWritten: 2, auditEvents: final.audit.length })
    await context.close()
  }
  assert.equal(screenshots.length, 8)
  assert.deepEqual(errors, [])
  assert.deepEqual(external, [])
  console.log('P5-C verified: 8 screenshots, ' + audits.length + ' Axe/overflow checks, no browser errors or external requests.')
} finally {
  await mkdir(output, { recursive: true })
  await writeFile(join(output, 'report.json'), JSON.stringify({ screenshots, audits, errors, external, observations, priorPeriod: previous.id }, null, 2) + '\n')
  await browser?.close()
  await stopProcessTree(server)
}
