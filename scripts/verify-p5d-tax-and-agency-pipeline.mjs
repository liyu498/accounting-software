import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import AxeBuilder from '@axe-core/playwright'
import { expect as playwrightExpect } from '@playwright/test'
import { chromium } from 'playwright'
import { p2bReviewData } from '../tests/fixtures/p2b-review-data.mjs'
import { chooseConfirmation } from './confirm-dialog.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'

const expect = playwrightExpect.configure({ timeout: 12000 })
const port = '1644', origin = 'http://127.0.0.1:' + port, output = 'output/playwright/p5d-review'
const viewport = { width: 1440, height: 900 }, narrow = { width: 390, height: 844 }
const { company, period, previous, voucher, invoices, storage } = p2bReviewData()
Object.assign(company, { tax_type: 'general', accounting_system: 'enterprise', name: '远航商贸（风险复核）' })
const peers = [
  ['collect', '海岚客户（收票）'], ['bookkeep', '南港服务（制证）'], ['review', '青禾制造（审核）'],
  ['tax', '山海设计（申报）'], ['done', '远帆咨询（闭环）'],
].map(([id, name], i) => ({ ...company, id, name, code: 'QA-' + (i + 2), tax_type: 'small', enable_year: 2026, enable_month: i === 1 ? 12 : 11 }))
const periods = [previous, period, ...[company, ...peers.filter(peer => peer.enable_month === 11)].map(peer => ({
  ...period, company_id: peer.id, id: 'closed-dec-' + peer.id, period_month: 12, start_date: '2026-12-01', end_date: '2026-12-31', status: 'closed',
})), ...peers.map(peer => ({ ...period, company_id: peer.id, id: 'period-' + peer.id,
  period_month: peer.enable_month, start_date: `2026-${peer.enable_month}-01`, end_date: peer.enable_month === 12 ? '2026-12-31' : '2026-11-30',
}))]
const label = '2026-11', now = '2026-11-18T10:00:00.000Z'
const bill = (id, type, amount, tax_amount, status = 'verified', company_id = company.id, period_id = period.id) => ({
  ...invoices.find(row => row.invoice_type === type), id, invoice_no: id, company_id, period_id, status,
  amount, tax_amount, total_amount: amount + tax_amount, tax_rate: tax_amount / amount,
})
const invoiceRows = [
  bill('VAT-OUT', 'output', 1000, 130), bill('VAT-IN', 'input', 1400, 182, 'matched'),
  bill('VAT-PENDING', 'output', 100, 13, 'pending'), bill('VAT-REJECTED', 'input', 100, 13, 'rejected'),
  ...peers.slice(1).map(peer => bill(peer.id + '-inv', 'output', 100, 3, 'matched', peer.id, 'period-' + peer.id)),
]
const ledger = (id, status, companyId = company.id, periodId = period.id) => {
  const entries = [['1002', '银行存款', 1000, 'debit'], ['6001', '主营业务收入', 1000, 'credit'],
    ['6401', '主营业务成本', 600, 'debit'], ['1002', '银行存款', 600, 'credit']]
    .map(([account_code, account_name, amount, direction], i) => ({ ...voucher.entries[0],
      id: id + '-' + i, voucher_id: id, line_num: i + 1, account_code, account_name, amount, direction,
      currency_id: null, exchange_rate: null, original_amount: null,
    }))
  return { ...voucher, id, company_id: companyId, period_id: periodId, status, voucher_number: id, entries, total_debit: 1600, total_credit: 1600 }
}
const voucherRows = [ledger('记-001', 'approved'), ledger('记-002', 'draft'),
  ...peers.slice(2).map(peer => ledger('记-' + peer.id, peer.id === 'review' ? 'draft' : 'approved', peer.id, 'period-' + peer.id))]
const task = (id, tax_type, form_name, declaration_status, company_id = company.id) => ({
  id, company_id, period: label, company_name: null, tax_type, form_name, declaration_status, collect_status: 'collected',
  validation_status: 'passed', source_snapshot: '原申报快照（只读验收资料）', taxable_amount: 120, deduction_amount: 2,
  payable_amount: 3, risk_count: 0, payment_status: declaration_status === 'completed' ? 'paid' : 'unrecorded',
  adapter_code: null, confirmed_by: declaration_status === 'confirmed' ? '验收复核' : null, confirmed_at: null,
  receipt_no: null, payment_no: null, receipt_received_at: null, snapshot_version: 3, snapshot_fingerprint: 'locked-' + id, created_at: now, updated_at: now,
})
const locked = [task('locked-iit', '扣缴个人所得税', '扣缴个人所得税报告表', 'confirmed'),
  task('locked-social', '社保费', '社会保险费申报表', 'submitted')]
const taskRows = [...locked, task('peer-closed', '增值税及附加', '增值税纳税申报表', 'completed', 'done')]
const personnel = { company_id: company.id, employee_id: 'staff-1', employee_name: '验收职员', period: label, status: '待确认', created_at: now, updated_at: now }
const payrollRecords = [{ ...personnel, id: 'p5d-wage', base_salary: 3221.23, bonus: 50.02, tax_amount: 19.02, social_personal: 20.01, net_salary: 3232.22 }]
const socialSecurityRecords = [{ ...personnel, id: 'p5d-social', contribution_base: 3800, company_amount: 300, personal_amount: 150, fund_amount: 260 }]
const stamp = (id, period = label, companyId = company.id) => ({
  id, companyId, period, businessDate: period + '-17', documentCode: id, businessType: '合同', partner: null, amount: 1,
  owner: null, attachmentStatus: '附件齐全', stampTaxItem: '合同', stampTaxRate: .005, voucherId: null, voucherNumber: null,
  status: '待确认', createdAt: now, updatedAt: now,
})
Object.assign(storage, {
  'accounting-preview-companies-v1': [company, ...peers], 'accounting-preview-periods-v1': periods,
  'accounting-preview-invoices-v1': invoiceRows, 'accounting-preview-invoice-lines-v1': [],
  'accounting-preview-vouchers-v1': voucherRows,
  'accounting-preview-agency-data-v1': { taxDeclarationTasks: taskRows, payrollRecords, socialSecurityRecords, collaborations: [] },
  'accounting-preview-document-business-data-v2': { documentRecords: [stamp('CT-1'), stamp('CT-2'), stamp('CT-HISTORY', '2026-10'), stamp('CT-OTHER', label, 'tax')], businessOrders: [] },
})

const screenshots = [], audits = [], errors = [], external = [], observations = []
const server = spawnNpm(['run', 'dev', '--', '--host', '127.0.0.1', '--port', port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
let browser
async function configure(context) {
  await context.grantPermissions(['local-network-access'], { origin })
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) { external.push(url.href); return route.abort() }
    return route.continue()
  })
}
function observe(page) {
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  page.on('dialog', dialog => { errors.push('Unexpected native dialog: ' + dialog.type()); void dialog.dismiss() })
}
const dialogSelector = 'dialog[open]:not([role="alertdialog"])'
async function audit(page, theme, name, selector) {
  for (const size of [viewport, narrow]) {
    await page.setViewportSize(size)
    const root = page.locator(selector)
    await expect(root).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    const layout = await root.evaluate(el => ({ dark: document.documentElement.classList.contains('dark'),
      pageOverflow: document.documentElement.scrollWidth - innerWidth, rootOverflow: el.scrollWidth - el.clientWidth }))
    assert.equal(layout.dark, theme === 'dark')
    assert.ok(layout.pageOverflow <= 0 && layout.rootOverflow <= 1, name + ': ' + JSON.stringify(layout))
    const result = await new AxeBuilder({ page }).include(selector).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    assert.deepEqual(result.violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => ({ target: node.target, reason: node.failureSummary })) })), [], name + ' Axe ' + theme + ' ' + size.width)
    audits.push({ name, theme, width: size.width, violations: 0, ...layout })
    if (size === viewport) {
      const path = join(output, name + '-' + theme + '.png')
      const png = await page.screenshot({ path, animations: 'disabled' })
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1440, 900])
      screenshots.push(path)
      console.log(path)
    }
  }
  await page.setViewportSize(viewport)
}
const openTax = async page => {
  await page.getByRole('button', { name: '账表自动取数', exact: true }).click()
  const modal = page.getByRole('dialog', { name: '账表自动取数', exact: true })
  await expect(modal).toBeVisible()
  await modal.getByRole('combobox', { name: '附加税率' }).selectOption('0.12')
  await modal.getByRole('combobox', { name: '企业所得税预估税率' }).selectOption('0.25')
  await expect(modal.getByRole('table', { name: '账表取数候选' })).toBeVisible()
  return modal
}
const confirmTax = async (page, modal, choice = 'confirm') => {
  await modal.getByRole('button', { name: '写入所选申报草稿' }).click()
  await expect(page.getByRole('alertdialog')).toContainText('不提交税局')
  await chooseConfirmation(page, choice)
}
const previewState = page => page.evaluate(() => JSON.parse(localStorage.getItem('accounting-preview-agency-data-v1')))

try {
  let ready = false
  for (let i = 0; i < 100 && server.exitCode === null; i++) {
    try { if ((await fetch(origin)).ok) { ready = true; break } } catch {}
    await delay(200)
  }
  assert.ok(ready, 'P5-D review server did not start')
  await mkdir(output, { recursive: true })
  browser = await chromium.launch()
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport, colorScheme: theme })
    await configure(context)
    await context.addInitScript(({ storage, theme }) => {
      if (sessionStorage.getItem('p5d-seeded')) return
      for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, JSON.stringify(value))
      localStorage.setItem('app-theme-mode', theme)
      sessionStorage.setItem('p5d-seeded', '1')
    }, { storage, theme })
    const page = await context.newPage()
    observe(page)
    await page.goto(origin + '/tax/workspace')
    const tax = await openTax(page)
    const row = name => tax.getByRole('row', { name: new RegExp(name) })
    await expect(row('增值税纳税申报表')).toContainText('期末留抵税额 ¥52.00')
    await expect(row('增值税纳税申报表')).toContainText('182.00')
    await expect(row('社会保险费申报表')).toContainText('公积金 ¥260.00 单列')
    await expect(row('扣缴个人所得税报告表')).toContainText('已确认/已提交锁定，跳过')
    await expect(row('社会保险费申报表').getByRole('checkbox')).toBeDisabled()
    await expect(tax.getByRole('list', { name: '来源风险明细' })).toContainText('未核验或已驳回发票 2 项')
    await expect(tax.getByRole('list', { name: '来源风险明细' })).toContainText('待审核草稿凭证 1 项')
    await expect(row('印花税纳税申报表')).toContainText('0.02')
    await expect(row('企业所得税月')).toContainText('科目余额表损益估算')
    await expect(row('企业所得税月')).toContainText('100.00')
    await tax.getByRole('combobox', { name: '附加税率' }).selectOption('0.1')
    await tax.getByRole('checkbox', { name: '小微/小规模减半征收（50%）' }).check()
    await tax.getByRole('combobox', { name: '企业所得税预估税率' }).selectOption('0.05')
    await tax.getByRole('button', { name: '按口径重算' }).click()
    await expect(row('城市维护建设税')).toContainText('附加税率 10%')
    await expect(row('城市维护建设税')).toContainText('减半征收（50%）')
    await expect(row('企业所得税月')).toContainText('20.00')
    await audit(page, theme, 'tax-auto-collection-preview', dialogSelector)
    await confirmTax(page, tax, 'cancel')
    assert.deepEqual((await previewState(page)).taxDeclarationTasks, taskRows)
    await row('财务报表报送登记').getByRole('checkbox').uncheck()
    await confirmTax(page, tax)
    try { await expect(tax).toHaveCount(0) } catch (error) { throw Error(await tax.innerText() + '\n' + error.message) }
    await expect(page.getByRole('status').filter({ hasText: '账表自动取数已写入 4 项本地申报草稿' })).toBeVisible()
    await audit(page, theme, 'tax-workspace-after-collection', 'main main')
    const result = await previewState(page)
    for (const original of locked) assert.deepEqual(result.taxDeclarationTasks.find(item => item.id === original.id), original)
    const written = result.taxDeclarationTasks.filter(item => item.company_id === company.id && item.declaration_status === 'draft')
    assert.equal(written.length, 4)
    assert.ok(written.every(item => item.collect_status === 'collected' && item.validation_status === 'review_required' && item.risk_count === 3))
    assert.equal(written.find(item => item.tax_type === '印花税').payable_amount, .02)
    assert.equal(written.find(item => item.tax_type === '企业所得税').payable_amount, 20)
    assert.ok(!written.some(item => item.form_name === '财务报表报送登记'))
    assert.equal(result.operationAuditLogs.filter(item => item.action === '账表自动取数计税预检').length, 1)

    await page.goto(origin + '/')
    const filters = page.getByRole('group', { name: '四岗流水线筛选' })
    await expect(filters.getByRole('button', { name: /^全部/ })).toHaveText(/全部\s*6/)
    const buckets = ['1 收票采集', '2 记账制证', '3 审核结账', '4 计税申报', '风险阻断', '本期已闭环']
    for (const filter of buckets) await expect(filters.getByRole('button', { name: new RegExp('^' + filter) })).toHaveText(new RegExp(filter + '\\s*1'))
    await audit(page, theme, 'agency-role-pipeline-board', 'main main')
    await filters.getByRole('button', { name: /^2 记账制证/ }).click()
    await expect(page.getByRole('button', { name: '直达制证' })).toHaveCount(1)
    await expect(page.getByRole('button', { name: '直达收票' })).toHaveCount(0)
    await page.getByRole('button', { name: '直达制证' }).click()
    await expect(page).toHaveURL(origin + '/vouchers')
    const selection = await page.evaluate(() => JSON.parse(localStorage.getItem('accounting-workspace-selection-v1')))
    assert.deepEqual([selection.companyId, selection.periodId], ['bookkeep', 'period-bookkeep'])

    await page.goto(origin + '/')
    await filters.getByRole('button', { name: /^4 计税申报/ }).click()
    await page.getByRole('button', { name: '直达报税' }).click()
    await expect(page).toHaveURL(origin + '/tax/workspace')
    const small = await openTax(page)
    const smallExempt = small.getByRole('checkbox', { name: '小微免征增值税测算模拟' })
    await expect(smallExempt).not.toBeChecked()
    await expect(row('增值税纳税申报表')).toContainText('不抵扣进项')
    await smallExempt.check()
    await expect(row('增值税纳税申报表')).toContainText('模拟全额免征')
    await small.getByRole('button', { name: '关闭窗口' }).click()

    await page.goto(origin + '/')
    await page.getByRole('button', { name: '账套 ' + peers[0].name + ' 操作', exact: true }).click()
    await page.getByRole('menuitem', { name: '岗位催办/派工' }).click()
    const dispatch = page.getByRole('dialog', { name: '岗位催办/派工', exact: true })
    await expect(dispatch.getByRole('combobox', { name: '目标岗位' })).toHaveValue('collect')
    await dispatch.getByRole('button', { name: '取消', exact: true }).click()
    await page.getByRole('checkbox', { name: '选择账套 ' + peers[0].name, exact: true }).check()
    await page.getByRole('checkbox', { name: '选择账套 ' + peers[1].name, exact: true }).check()
    await page.getByRole('button', { name: '批量岗位派工（2）', exact: true }).click()
    await dispatch.getByRole('combobox', { name: '目标岗位' }).selectOption('review')
    await dispatch.getByLabel('截止日期').fill('2026-12-31')
    await dispatch.getByRole('textbox', { name: '责任人备注' }).fill('本地复核员')
    await dispatch.getByRole('textbox', { name: '接收人备注' }).fill('财务内勤')
    await dispatch.getByRole('textbox', { name: '催办说明' }).fill('核对本期原始单据与分录。')
    await audit(page, theme, 'agency-pipeline-dispatch-dialog', dialogSelector)
    await dispatch.getByRole('button', { name: '登记岗位派工' }).click()
    await expect(page.getByRole('status').filter({ hasText: '已为 2 户创建本地岗位协同事项' })).toBeVisible()
    await expect(page.getByRole('checkbox', { name: '选择账套 ' + peers[0].name, exact: true })).not.toBeChecked()
    const saved = await page.evaluate(async () => {
      const { agencyApi } = await import('/src/lib/api/agency.ts')
      return agencyApi.getCollaborationItems({ status: 'pending' })
    })
    assert.equal(saved.success, true)
    assert.deepEqual(saved.data.map(row => row.companyId).sort(), ['bookkeep', 'collect'])
    assert.ok(saved.data.every(row => row.materialType === '审核结账岗' && row.todoTitle.includes('截止 2026-12-31') &&
      row.replyStatus === 'pending' && row.owner === '本地复核员' && row.customerContact === '财务内勤'))
    assert.equal((await previewState(page)).operationAuditLogs.filter(item => item.action === '岗位催办/派工').length, 2)
    observations.push({ theme, drafts: written.length, locked: locked.length, dispatches: saved.data.length, directPeriod: selection.periodId })
    await context.close()
  }

  const native = await browser.newContext({ viewport })
  await configure(native)
  await native.addInitScript(({ company, period, invoices, payrollRecords, socialSecurityRecords, voucherRows, locked, now }) => {
    sessionStorage.setItem('auth_token', crypto.randomUUID())
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: company.id, periodId: period.id }))
    window.__p5dCalls = []; window.__p5dUnexpected = []; window.__p5dTasks = structuredClone(locked)
    const sourceCommands = new Set(['get_invoices', 'get_payroll_records', 'get_social_security_records', 'get_document_records', 'get_trial_balance', 'get_balance_sheet', 'get_income_statement', 'query_vouchers'])
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__p5dCalls.push(command)
      if (sourceCommands.has(command) && !window.__p5dAllowSources) {
        window.__p5dUnexpected.push(command)
        throw Error('Cross-workspace source read before click: ' + command)
      }
      if (command === 'get_companies') return [company]
      if (['ensure_periods', 'get_accounting_periods'].includes(command)) return [period]
      if (['get_operation_audit_logs', 'get_adapter_authorizations', 'get_company_memos'].includes(command)) return []
      if (command === 'get_agency_company_progress') return [{ company_id: company.id, period: '2026-11', invoice_count: 4, invoice_pending_count: 2,
        voucher_count: 2, approved_voucher_count: 1, tax_task_count: 2, collected_tax_task_count: 2, declared_tax_task_count: 1, paid_tax_task_count: 0, risk_count: 2 }]
      if (command === 'get_tax_declaration_tasks') return structuredClone(window.__p5dTasks)
      if (command === 'get_invoices') return invoices.filter(row => row.company_id === args.companyId && row.period_id === args.periodId)
      if (command === 'get_payroll_records') return payrollRecords.filter(row => row.company_id === args.companyId && row.period === args.period)
      if (command === 'get_social_security_records') return socialSecurityRecords.filter(row => row.company_id === args.companyId && row.period === args.period)
      if (command === 'get_document_records') return []
      if (command === 'get_trial_balance') return { items: [], is_balanced: true }
      if (command === 'get_balance_sheet') return { period_id: args.periodId, items: [], total_assets: 400, is_balanced: true }
      if (command === 'get_income_statement') return { period_id: args.periodId, items: [{ item_name: '一、营业收入', item_level: 1, current_amount: 1000 }, { item_name: '减：营业成本', item_level: 1, current_amount: 600 }] }
      if (command === 'query_vouchers') {
        const vouchers = voucherRows.filter(row => row.company_id === args.input.company_id && row.period_id === args.input.period_id)
        return { vouchers, total: vouchers.length }
      }
      if (command === 'upsert_tax_declaration_task') {
        const row = { ...locked[0], ...args.input, id: 'p5d-mock-draft', confirmed_by: null, confirmed_at: null, snapshot_version: 1, snapshot_fingerprint: 'p5d-native-draft' }
        window.__p5dTasks.push(row)
        return row
      }
      if (command === 'write_operation_audit_log') return { ...args.input, id: 'p5d-audit', operator: '验收人员', created_at: now }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') return { ...args.input, id: 'p5d-export', operator: '验收人员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at: now }
      window.__p5dUnexpected.push(command)
      throw Error('Unexpected P5-D IPC: ' + command)
    } }
  }, { company, period, invoices: invoiceRows, payrollRecords, socialSecurityRecords, voucherRows, locked, now })
  const page = await native.newPage()
  observe(page)
  await page.route('**/__p5d-native-*', route => {
    const path = new URL(route.request().url()).pathname.endsWith('home') ? '/' : '/tax/workspace'
    return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
      import {injectIntoGlobalHook} from '/@react-refresh';injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;
      const {useAuthStore}=await import('/src/stores/authStore.ts');useAuthStore.setState({isAuthenticated:true,user:{id:'p5d-actor',username:'ui-reviewer',realName:'验收人员',role:'admin',roleId:null,permissions:[]}});
      history.replaceState(null,'',${JSON.stringify(path)});await import('/src/main.tsx');</script></body></html>` })
  })
  await page.goto(origin + '/__p5d-native-home')
  await expect(page.getByRole('button', { name: '直达风控' })).toBeVisible()
  assert.deepEqual(await page.evaluate(() => window.__p5dUnexpected), [])
  assert.ok(!(await page.evaluate(() => window.__p5dCalls)).includes('get_agency_collaboration_items'))
  await page.goto(origin + '/__p5d-native-tax')
  await expect(page.getByRole('button', { name: '账表自动取数', exact: true })).toBeEnabled()
  assert.deepEqual(await page.evaluate(() => window.__p5dUnexpected), [])
  assert.ok(!(await page.evaluate(() => window.__p5dCalls)).includes('query_vouchers'))
  await page.evaluate(() => { window.__p5dAllowSources = true })
  const tax = await openTax(page)
  await expect(tax.getByRole('row', { name: /企业所得税月/ })).toContainText('利润表取数')
  await page.evaluate(async () => {
    const { automationApi } = await import('/src/lib/api/automation.ts')
    const original = automationApi.upsertTaxDeclarationTask
    let count = 0
    automationApi.upsertTaxDeclarationTask = input => ++count === 2 ? Promise.resolve({ success: false, error: '隔离验收：第二项无法落库' }) : original(input)
  })
  await confirmTax(page, tax)
  await expect(tax.getByRole('alert')).toContainText('已写入 1 项，本次已停止。')
  await expect(tax.getByRole('alert')).toContainText('隔离验收：第二项无法落库')
  assert.deepEqual(await page.evaluate(() => window.__p5dUnexpected), [])
  const nativeCalls = await page.evaluate(() => window.__p5dCalls)
  assert.equal(nativeCalls.filter(command => command === 'upsert_tax_declaration_task').length, 1)
  assert.equal(nativeCalls.filter(command => command === 'write_operation_audit_log').length, 1)
  assert.ok(!nativeCalls.some(command => ['confirm_tax_declaration_task', 'submit_tax_declaration_task', 'sync_tax_declaration_receipt'].includes(command)))
  observations.push({ native: true, firstScreenUnexpected: 0, partialWriteStopped: true })
  await native.close()

  assert.equal(screenshots.length, 8)
  assert.equal(audits.length, 16)
  assert.deepEqual(errors, [])
  assert.deepEqual(external, [])
  console.log('P5-D verified: 8 screenshots, 16 Axe/overflow checks, no browser errors, external requests or unexpected IPC.')
} finally {
  await mkdir(output, { recursive: true })
  await writeFile(join(output, 'report.json'), JSON.stringify({ screenshots, audits, errors, external, observations }, null, 2) + '\n')
  await browser?.close()
  await stopProcessTree(server)
}
