import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import AxeBuilder from '@axe-core/playwright'
import { expect } from '@playwright/test'
import { chromium } from 'playwright'
import { p2bReviewData } from '../tests/fixtures/p2b-review-data.mjs'
import { chooseConfirmation } from './confirm-dialog.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'

const origin = 'http://127.0.0.1:1624'
const output = 'output/playwright/p5b-review'
const viewport = { width: 1440, height: 900 }
const { company, period, storage, invoices } = p2bReviewData()
const accounts = [
  ['100201', '规则验收基本户', 'asset'], ['112201', '应收账款-客户', 'asset'], ['220201', '应付账款-供应商', 'liability'],
  ['22210101', '应交增值税销项税额', 'liability'], ['22210102', '应交增值税进项税额', 'liability'],
  ['6001', '主营业务收入', 'income'], ['6051', '其他业务收入', 'income'], ['6602', '管理费用', 'expense'], ['660201', '采购服务费', 'expense'],
].map(([code, name, account_type]) => ({
  company_id: company.id, code, name, account_type, level: 1, parent_code: { '112201': '1122', '220201': '2202' }[code] || null,
  normal_balance: ['asset', 'expense'].includes(account_type) ? 'debit' : 'credit', has_auxiliary: 0, has_quantity: 0, is_enabled: 1, is_detail: 1,
}))
const account = { id: 'p5b-bank-account', company_id: company.id, account_name: accounts[0].name, account_type: '银行账户', account_number: '0001', subject_code: '100201', opening_balance: 0, status: '启用', bank_name: '界面验收银行' }
const outputInvoices = ['OUT-A','OUT-B'].map((ref, i) => ({
  ...invoices[1], id: 'p5b-' + ref, invoice_no: 'P5B-' + ref, status: 'pending', amount: 100 + i, tax_amount: 13, total_amount: 113 + i, remarks: '技术服务销售 ' + ref,
}))
const inputInvoice = { ...invoices[0], id: 'p5b-input', invoice_no: 'P5B-IN-PAST', invoice_date: '2026-10-30', seller_name: '财务部', remarks: '前期运维采购', status: 'pending' }
const testInvoices = [...outputInvoices, inputInvoice]
const testLines = testInvoices.map(invoice => ({
  ...storage['accounting-preview-invoice-lines-v1'][0], id: 'item-' + invoice.id, invoice_id: invoice.id, item_name: invoice.invoice_type === 'output' ? '技术支持' : '运维费',
  amount: invoice.amount, tax_amount: invoice.tax_amount,
}))
const makeBank = (id, serial_no, summary, income_amount, expense_amount) => ({
  ...storage['accounting-preview-agency-data-v1'].bankTransactions[0], id, serial_no, summary, income_amount, expense_amount,
  company_account_id: account.id, account_name: account.account_name, status: '待匹配',
})
const banks = [
  makeBank('p5b-conflict', 'BANK-CONFLICT', '冲突款项', 19, 0),
  makeBank('p5b-auto', 'BANK-AUTO', '自动放行试验收款', 105.21, 0),
  makeBank('p5b-review', 'BANK-REVIEW', '审批后登记付款', 0, 37.02),
  makeBank('p5b-direct', 'BANK-DIRECT', '规则生成草稿的流水', 82.77, 0),
]
const makeRule = (id, name, rule_scope, priority, condition_text, target_account_code) => ({
  id, name, company_id: company.id, rule_scope, priority, condition_text, target_account_code, is_enabled: 1, hit_count: 0,
  action_text: '生成本地草稿',
})
const rules = [
  makeRule('invoice-out', '销项技术服务', 'invoice', 30, '方向:销项；商品:技术|运维', '6001'),
  makeRule('fallback', '运维费用训练规则', 'ai_training', 40, '方向:进项；项目:运维费', '6602'),
  makeRule('conflict-a', '冲突规则甲', 'bill', 90, '摘要:冲突', '6001'),
  makeRule('conflict-b', '冲突规则乙', 'bill', 90, '摘要:冲突', '6051'),
  makeRule('bank-in', '收款一般规则', 'bill', 20, '方向:收入／收款', '6001'),
  makeRule('bank-out', '付款费用规则', 'bill', 20, '类型:付款', '660201'),
]
Object.assign(storage, {
  'accounting-preview-account-code-data-v1': accounts,
  'accounting-preview-company-accounts-v2': [account],
  'accounting-preview-invoices-v1': testInvoices,
  'accounting-preview-invoice-lines-v1': testLines,
  'accounting-preview-matching-rules-v1': rules,
  'accounting-preview-vouchers-v1': [],
})
storage['accounting-preview-agency-data-v1'].bankTransactions = banks
const shots = [], audits = [], errors = [], external = [], observations = []
const server = spawnNpm(['run', 'dev', '--', '--host', '127.0.0.1', '--port', '1624', '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
let browser
try {
  let ready = false
  for (let i = 0; i < 100 && server.exitCode === null; i++) {
    try { if ((await fetch(origin)).ok) { ready = true; break } } catch {}
    await delay(200)
  }
  assert.ok(ready, 'P5-B review server did not start')
  await mkdir(output, { recursive: true })
  browser = await chromium.launch({ headless: true })
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport, colorScheme: theme })
    await context.grantPermissions(['local-network-access'], { origin })
    await context.addInitScript(({ storage, theme }) => {
      if (sessionStorage.getItem('p5b-ready')) return
      for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, JSON.stringify(value))
      localStorage.setItem('app-theme-mode', theme)
      sessionStorage.setItem('p5b-ready', '1')
    }, { storage, theme })
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) {
        external.push(url.href)
        return route.abort()
      }
      return route.continue()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(12000)
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    page.on('dialog', dialog => { errors.push('Unexpected native dialog: ' + dialog.type()); void dialog.dismiss() })
    const goto = path => page.goto(origin + path)
    const dialog = page.getByRole('dialog', { name: '规则制证', exact: true })
    const draft = dialog.getByRole('button', { name: /^生成草稿凭证/ })
    const push = dialog.getByRole('button', { name: /^推送至 AI 凭证建议/ })
    const openRule = () => page.getByRole('button', { name: '规则制证', exact: true }).click()
    const state = () => page.evaluate(() => ({
      invoices: JSON.parse(localStorage.getItem('accounting-preview-invoices-v1') || '[]'),
      vouchers: JSON.parse(localStorage.getItem('accounting-preview-vouchers-v1') || '[]'),
      data: JSON.parse(localStorage.getItem('accounting-preview-agency-data-v1') || '{}'),
    }))
    async function audit(name, selector, screenshot = true) {
      const root = page.locator(selector)
      await expect(root).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      const sizes = await root.evaluate(el => [document.documentElement.classList.contains('dark'), document.documentElement.scrollWidth - innerWidth, el.scrollWidth - el.clientWidth])
      assert.equal(sizes[0], theme === 'dark')
      assert.ok(sizes[1] <= 0 && sizes[2] <= 1, name + ' overflow: ' + sizes.join(', '))
      const result = await new AxeBuilder({ page }).include(selector).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze()
      assert.deepEqual(result.violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => ({ target: node.target, reason: node.failureSummary })) })), [], name + ' Axe ' + theme)
      audits.push({ name, theme, width: page.viewportSize().width })
      if (!screenshot) return
      const path = join(output, name + '-' + theme + '.png')
      const png = await page.screenshot({ path, animations: 'disabled' })
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1440, 900])
      shots.push(path)
      console.log(path)
    }
    const dialogSelector = 'dialog[open]:not([role="alertdialog"])'
    const requireDraft = async () => {
      try { await expect(draft).toBeEnabled() }
      catch (error) { throw Error((await dialog.innerText()) + '\n' + error.message) }
    }
    const nowConfirm = async (button, text) => {
      await button.click()
      await expect(page.getByRole('alertdialog')).toContainText(text)
      await chooseConfirmation(page)
    }
    async function review(path) {
      await goto(path)
      await expect(page.getByRole('button', { name: '规则制证', exact: true })).toBeDisabled()
      await page.getByRole('checkbox', { name: '全选本页可处理记录' }).check()
      await nowConfirm(page.getByRole('button', { name: /^批量复核/ }), '非外部税局联网认证')
      await expect(page.getByText(/批量本地复核：成功/)).toBeVisible()
      assert.ok((await state()).invoices.filter(row => row.invoice_type === (path.endsWith('input') ? 'input' : 'output')).every(row => row.status === 'verified'))
    }
    await review('/invoices/output')
    await openRule()
    await requireDraft()
    await expect(dialog.getByRole('table')).toContainText('销项技术服务')
    await expect(dialog.getByRole('table')).toContainText('22210101')
    await audit('invoice-rule-batch-preview', dialogSelector)
    await draft.click()
    await expect(page.getByRole('alertdialog')).toContainText('不审核、不记账、不对外提交')
    await chooseConfirmation(page, 'cancel')
    assert.equal((await state()).vouchers.length, 0)
    await nowConfirm(draft, '本地草稿')
    await expect(dialog).toHaveCount(0)
    const out = await state()
    assert.equal(out.vouchers.length, 2)
    assert.ok(out.invoices.filter(row => row.invoice_type === 'output').every(row => row.status === 'matched' && out.vouchers.some(voucher => voucher.id === row.voucher_id && voucher.status === 'draft')))

    await review('/invoices/input')
    await openRule()
    await requireDraft()
    await expect(dialog.getByRole('table')).toContainText('运维费用训练规则')
    await expect(dialog.getByRole('table')).toContainText('已绑定辅助')
    await nowConfirm(draft, '本地草稿')
    await expect(dialog).toHaveCount(0)
    const inState = await state()
    const savedInput = inState.invoices.find(row => row.id === inputInvoice.id)
    assert.equal(savedInput.invoice_date, '2026-10-30')
    assert.equal(inState.vouchers.find(voucher => voucher.id === savedInput.voucher_id).voucher_date, '2026-11-30')

    const policy = enabled => page.evaluate(async ({ id, enabled }) => {
      const { approvalsApi } = await import('/src/lib/api/approvals.ts')
      return await approvalsApi.setL1AutoAllowPolicy({ companyId: id, actionCode: 'suggest_voucher_draft', enabled })
    }, { id: company.id, enabled })
    assert.equal((await policy(true)).success, true)
    await goto('/bank')
    await page.getByRole('checkbox', { name: '选择 BANK-CONFLICT', exact: true }).check()
    await page.getByRole('checkbox', { name: '选择 BANK-AUTO', exact: true }).check()
    await openRule()
    await expect(dialog).toContainText('L1 自动放行已开启')
    await expect(dialog.getByRole('table')).toContainText('同优先级规则冲突')
    await expect(draft).toHaveText('生成草稿凭证（1 张）')
    await dialog.getByRole('checkbox', { name: '勾选 BANK-CONFLICT' }).check()
    await expect(push).toHaveText('推送至 AI 凭证建议（2 条）')
    await audit('bank-rule-batch-ambiguous', dialogSelector)
    await page.setViewportSize({ width: 390, height: 844 })
    await audit('bank-rule-narrow', dialogSelector, false)
    await page.setViewportSize(viewport)
    await nowConfirm(push, '歧义只登记失败')
    await expect(dialog).toHaveCount(0)
    const firstJobs = (await state()).data.automationJobs
    assert.ok(firstJobs.some(row => row.source_id === 'p5b-conflict' && row.status === 'failed' && row.failure_category === 'match_ambiguous'))
    assert.ok(firstJobs.some(row => row.source_id === 'p5b-auto' && row.status === 'confirmed' && !row.generated_voucher_id))

    assert.equal((await policy(false)).success, true)
    await goto('/bills')
    await page.getByRole('checkbox', { name: '选择 BANK-REVIEW', exact: true }).check()
    await openRule()
    await expect(dialog).toContainText('L1 需人工审批')
    await nowConfirm(push, 'L1 待人工审批')
    await expect(dialog).toHaveCount(0)
    const waiting = (await state()).data.automationJobs.find(row => row.source_id === 'p5b-review')
    assert.equal(waiting.status, 'waiting_confirmation')
    const approval = await page.evaluate(async ({ companyId, period, jobId }) => {
      const { approvalsApi } = await import('/src/lib/api/approvals.ts')
      const result = await approvalsApi.getRecords({ companyId, period, actionCode: 'suggest_voucher_draft', status: 'pending' })
      if (!result.success) throw Error(result.error)
      return result.data.find(record => record.targetIds.includes(jobId))
    }, { companyId: company.id, period: '2026-11', jobId: waiting.id })
    assert.equal(approval.status, 'pending')
    assert.equal(approval.summary.count, 1)
    assert.match(approval.summary.title, /BANK-REVIEW/)
    assert.ok(approval.summary.keyword)
    await goto('/ai/jobs')
    await expect(page.getByRole('table', { name: 'AI任务队列台账' }).getByText('匹配不确定', { exact: true })).toBeVisible()
    await expect(page.getByRole('region', { name: '智能体待审批' }).getByRole('button', { name: '查看审批 ' + approval.id, exact: true })).toBeVisible()

    await goto('/ai/suggestions')
    await page.getByRole('button', { name: '查看建议 ' + waiting.id, exact: true }).click()
    const reviewDrawer = page.getByRole('dialog', { name: '凭证建议复核单' })
    assert.equal(await reviewDrawer.locator('input,select,textarea').count(), 0)
    await reviewDrawer.getByRole('button', { name: '确认建议', exact: true }).click()
    const reviewDialog = page.getByRole('dialog', { name: '确认人工复核', exact: true })
    await reviewDialog.getByRole('checkbox').check()
    await reviewDialog.getByRole('button', { name: '保存复核结论', exact: true }).click()
    await expect(reviewDialog.getByRole('alert')).toContainText('须先在 AI 任务队列的待审批面板批准')
    assert.equal((await state()).data.automationJobs.find(row => row.id === waiting.id).status, 'waiting_confirmation')
    const decision = await page.evaluate(async record => {
      const { approvalsApi } = await import('/src/lib/api/approvals.ts')
      return await approvalsApi.decideRecord({ id: record.id, expectedCompanyId: record.companyId, expectedPeriod: record.period, expectedSnapshotFingerprint: record.snapshotFingerprint, authorizationLevel: 'L1', decision: 'approved' })
    }, approval)
    assert.equal(decision.success, true)
    await reviewDialog.getByRole('button', { name: '保存复核结论', exact: true }).click()
    await expect(reviewDialog).toHaveCount(0)
    assert.equal((await state()).data.automationJobs.find(row => row.id === waiting.id).status, 'confirmed')
    await page.getByRole('checkbox', { name: '全选本页可处理记录' }).check()
    const batch = page.getByRole('button', { name: '批量生成凭证草稿（2）', exact: true })
    await expect(batch).toBeEnabled()
    await audit('ai-suggestions-batch-draft', 'main [data-operational-export-root]')
    await nowConfirm(batch, '不自动审核或过账')
    await expect(page.getByText(/批量生成凭证草稿：成功 2 条，异常 0 条/)).toBeVisible()
    const ai = await state()
    assert.equal(ai.vouchers.length, 5)
    assert.ok(ai.data.automationJobs.filter(row => row.job_type === 'voucher_suggestion').every(job => job.status === 'completed' && ai.vouchers.some(voucher => voucher.id === job.generated_voucher_id && voucher.status === 'draft')))
    assert.ok(ai.data.bankTransactions.filter(row => ['p5b-auto', 'p5b-review'].includes(row.id)).every(row => row.voucher_id === ai.data.automationJobs.find(job => job.source_id === row.id).generated_voucher_id))

    await goto('/bank')
    await page.getByRole('checkbox', { name: '选择 BANK-DIRECT', exact: true }).check()
    await openRule()
    await nowConfirm(draft, '本地草稿')
    await expect(dialog).toHaveCount(0)
    const finish = await state()
    assert.ok(finish.data.bankTransactions.find(row => row.id === 'p5b-direct').voucher_id)
    assert.equal(finish.vouchers.length, 6)
    for (const voucher of finish.vouchers) {
      assert.equal(voucher.status, 'draft')
      assert.equal(Math.round(voucher.total_debit * 100), Math.round(voucher.total_credit * 100))
    }
    await goto('/vouchers')
    await expect(page.getByText('规则生成草稿的流水', { exact: true }).first()).toBeVisible()
    await audit('voucher-list-after-rule-batch', 'main main')
    observations.push({ theme, drafts: finish.vouchers.length, invoiceLinks: 3, bankLinks: 3, aiLinks: 2, ambiguousFailure: true, approvalRequired: true })
    await context.close()
  }
  assert.equal(shots.length, 8)
  assert.deepEqual(errors, [])
  assert.deepEqual(external, [])
  console.log('Rule batch passed:', JSON.stringify({ observations, screenshots: shots.length, audits: audits.length }))
} finally {
  await browser?.close()
  await stopProcessTree(server)
  await writeFile(join(output, 'report.json'), JSON.stringify({ viewport, observations, shots, audits, errors, external }, null, 2) + '\n')
}
