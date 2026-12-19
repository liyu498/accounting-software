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
import { payrollFigures } from '../src/lib/personnelWorkflow.js'

const expect = playwrightExpect.configure({ timeout: 12000 })
const port = '1654', origin = 'http://127.0.0.1:' + port, output = 'output/playwright/p6a-review'
const viewport = { width: 1440, height: 900 }, mobile = { width: 390, height: 844 }
const { company, period, previous, storage } = p2bReviewData()
const companyId = company.id, label = '2026-11', stamp = '2026-11-02T10:00:00.000Z'
company.name = '月度薪酬验收账套'
const employees = [
  ['A', '谭宁', '在职', '2026-09-01'], ['B', '陆遥', '在职', '2026-10-01'], ['C', '周澄', '在职', null],
  ['D', '沈青', '在职', '2026-12-01'], ['E', '陈遥', '离职', null], ['F', '林川', '在职', '2026-11-05'],
  ['G', '吴可', '在职', null],
].map(([id, name, employment_status, entry_date]) => ({
  id, company_id: companyId, employee_code: 'E-' + id, name, department: '验收组', position: '专员', id_no: null,
  mobile: null, employment_status, entry_date, created_at: stamp, updated_at: stamp,
}))
const periods = [
  { ...previous, id: 'p6a-october' }, period,
  { ...period, id: 'p6a-december', period_month: 12, start_date: '2026-12-01', end_date: '2026-12-31' },
]
const common = (employee_id, period, suffix) => ({
  id: suffix + '-' + employee_id + '-' + period, company_id: companyId, employee_id,
  employee_name: employees.find(row => row.id === employee_id).name, period, voucher_id: null, voucher_number: null, status: '待确认', created_at: stamp, updated_at: stamp,
})
const salary = (id, month, base_salary, bonus, social_personal, tax_amount, options = {}) => ({
  ...common(id, month, 'salary'), base_salary, bonus, social_personal, tax_amount,
  net_salary: payrollFigures({ baseSalary: base_salary, bonus, socialPersonal: social_personal, taxAmount: tax_amount }).net, ...options,
})
const social = (id, month, personal_amount, options = {}) => ({
  ...common(id, month, 'social'), city: '苏州', contribution_base: 7500, company_amount: 1125, personal_amount,
  fund_amount: 375, ...options,
})
const payrollRecords = [
  salary('A', '2026-09', 19000, 0, 800, 100), salary('A', '2026-10', 17880, 120, 900, 200),
  salary('B', '2026-10', 6200, 300, 390, 20), salary('C', label, 12000, 0, 200, 60),
  salary('G', label, 100, 0, 40, 0), salary('A', '2026-12', 18000, 0, 600, 0, { status: '已生成凭证' }),
]
const socialSecurityRecords = [
  social('A', '2026-10', 600), social('C', label, 300), social('E', '2026-10', 425), social('G', label, 120),
  social('A', '2026-12', 600, { status: '已生成凭证' }),
]
Object.assign(storage, {
  'accounting-preview-companies-v1': [company], 'accounting-preview-periods-v1': periods,
  'accounting-preview-agency-data-v1': { employees, payrollRecords, socialSecurityRecords, specialDeductionRecords: [] },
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
  for (const size of [viewport, mobile]) {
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
      screenshots.push(path); console.log(path)
    }
  }
  await page.setViewportSize(viewport)
}
const open = async (page, name) => {
  await page.getByRole('button', { name, exact: true }).click()
  const modal = page.getByRole('dialog', { name, exact: true })
  await expect(modal).toBeVisible()
  return modal
}
const commit = async (page, button, choice = 'confirm') => {
  await button.click()
  await expect(page.getByRole('alertdialog')).toContainText('不生成凭证、不申报或发薪')
  await chooseConfirmation(page, choice)
}
const dismissed = async modal => {
  try { await expect(modal).toHaveCount(0) } catch (failure) { throw Error((await modal.innerText()) + '\n' + failure.message) }
}
const state = page => page.evaluate(() => JSON.parse(localStorage.getItem('accounting-preview-agency-data-v1')))
const setPeriod = (page, id) => page.evaluate(async id => {
  const { usePeriodStore } = await import('/src/stores/periodStore.ts')
  usePeriodStore.getState().setCurrentPeriod(id)
}, id)

try {
  let ready = false
  for (let i = 0; i < 100 && server.exitCode === null; i++) {
    try { if ((await fetch(origin)).ok) { ready = true; break } } catch {}
    await delay(200)
  }
  assert.ok(ready, 'P6-A review server did not start')
  await mkdir(output, { recursive: true })
  browser = await chromium.launch()
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport, colorScheme: theme, locale: 'zh-CN' })
    await configure(context)
    await context.addInitScript(({ storage, theme }) => {
      if (sessionStorage.getItem('p6a-seeded')) return
      for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, JSON.stringify(value))
      localStorage.setItem('app-theme-mode', theme)
      sessionStorage.setItem('p6a-seeded', '1')
    }, { storage, theme })
    const page = await context.newPage()
    observe(page)
    await page.goto(origin + '/social-security')
    let modal = await open(page, '批量生成社保')
    const scope = modal.getByRole('table', { name: '社保批量预览' })
    await expect(scope.getByRole('row', { name: /E-A/ })).toContainText('600.00')
    await expect(scope.getByRole('row', { name: /E-B/ })).toContainText('上期无记录')
    await expect(scope.getByRole('row', { name: /E-C/ })).toContainText('已存在，跳过')
    await expect(scope.getByRole('row', { name: /E-D/ })).toContainText('尚未入职')
    const socialWrite = modal.getByRole('button', { name: '写入所选缴费资料' })
    await audit(page, theme, 'social-batch-preview', dialogSelector)
    await commit(page, socialWrite, 'cancel')
    assert.equal((await state(page)).socialSecurityRecords.length, socialSecurityRecords.length)
    await commit(page, socialWrite)
    await dismissed(modal)
    await expect(page.getByRole('status').filter({ hasText: '已写入 1 条本地资料' })).toBeVisible()

    modal = await open(page, '批量生成社保')
    await modal.getByRole('combobox', { name: '生成方式' }).selectOption('rate_init')
    await expect(socialWrite).toBeDisabled()
    for (const [name, value] of [['缴费城市', '上海'], ['缴费基数（元）', '7450.25'], ['单位社保比例（%）', '15.5'],
      ['个人社保比例（%）', '8'], ['单位公积金比例（%）', '5']]) await modal.getByRole('textbox', { name, exact: true }).fill(value)
    await expect(scope.getByRole('row', { name: /E-B/ })).toContainText('596.02')
    await modal.getByRole('checkbox', { name: '选择 E-F', exact: true }).uncheck()
    await commit(page, socialWrite)
    await dismissed(modal)
    const generated = (await state(page)).socialSecurityRecords.filter(row => row.period === label)
    assert.deepEqual(generated.map(row => row.employee_id).sort(), ['A', 'B', 'C', 'G'])
    assert.deepEqual(generated.filter(row => row.employee_id === 'B').map(row => [row.city, row.company_amount, row.personal_amount, row.fund_amount]), [['上海', 1154.79, 596.02, 372.51]])
    await audit(page, theme, 'social-workspace-after-batch', 'main main')

    const deductionCheck = await page.evaluate(async companyId => {
      const { specialDeductionApi } = await import('/src/lib/api/personnel.ts')
      const input = { companyId, employeeId: 'A', deductionType: '子女教育', startMonth: '2026-09', endMonth: '2026-11', monthlyAmount: 900, source: '本地验收资料' }
      const create = await specialDeductionApi.createSpecialDeductionRecord(input)
      if (!create.success) throw Error(create.error)
      const update = await specialDeductionApi.updateSpecialDeductionRecord({ ...input, id: create.data.id, monthlyAmount: 1000 })
      const additional = await specialDeductionApi.createSpecialDeductionRecord({ ...input, deductionType: '住房租金', startMonth: '2026-10', monthlyAmount: 500 })
      const invalid = await specialDeductionApi.createSpecialDeductionRecord({ ...input, startMonth: '2026-12', endMonth: '2026-11' })
      const duplicate = await specialDeductionApi.createSpecialDeductionRecord(input)
      const oct = await specialDeductionApi.getSpecialDeductionRecords({ companyId, period: '2026-10' })
      const dec = await specialDeductionApi.getSpecialDeductionRecords({ companyId, period: '2026-12' })
      return { updated: update.data?.monthlyAmount, added: additional.success, invalid: invalid.success, duplicate: duplicate.success, oct: oct.data?.length, dec: dec.data?.length }
    }, companyId)
    assert.deepEqual(deductionCheck, { updated: 1000, added: true, invalid: false, duplicate: false, oct: 2, dec: 0 })
    await page.goto(origin + '/payroll')
    let wages = await open(page, '批量生成与个税测算')
    const table = wages.getByRole('table', { name: '薪酬批量预览' })
    const row = key => table.getByRole('row', { name: new RegExp('E-' + key) })
    const estimate = wages.getByRole('checkbox', { name: '启用累计预扣法个税本地测算' })
    const bonus = wages.getByRole('checkbox', { name: '沿用上期奖金' })
    await expect(estimate).not.toBeChecked()
    await expect(bonus).not.toBeChecked()
    await bonus.check()
    await expect(row('A')).toContainText('120.00')
    await bonus.uncheck()
    await wages.getByRole('checkbox', { name: '同步当期社保个人扣款' }).check()
    await estimate.check()
    await expect(row('A')).toContainText('计税月数 3')
    // Gross 54,880; local deductions 6,300; 15,000 standard; 300 previously withheld.
    await expect(row('A')).toContainText('707.40')
    await row('A').getByRole('button', { name: '累计测算明细' }).click()
    await expect(wages.getByRole('definition').filter({ hasText: '4,000.00' })).toBeVisible()
    await audit(page, theme, 'payroll-batch-iit-preview', dialogSelector)
    const wageWrite = wages.getByRole('button', { name: '写入所选薪酬资料' })
    await commit(page, wageWrite)
    await dismissed(wages)
    let saved = (await state(page)).payrollRecords.filter(row => row.period === label)
    assert.deepEqual(saved.find(row => row.employee_id === 'A')?.net_salary, 16572.60)
    assert.equal(saved.find(row => row.employee_id === 'B')?.social_personal, 596.02)

    wages = await open(page, '批量生成与个税测算')
    await wages.getByRole('combobox', { name: '处理方式' }).selectOption('sync_existing')
    await wages.getByRole('checkbox', { name: '同步当期社保个人扣款' }).check()
    await expect(row('G')).toContainText('扣款超过应发金额，禁止写入')
    await expect(wages.getByRole('checkbox', { name: '选择 E-G' })).toBeDisabled()
    await expect(row('C')).toContainText('300.00')
    await commit(page, wageWrite)
    await dismissed(wages)
    await audit(page, theme, 'payroll-workspace-after-batch', 'main main')
    saved = (await state(page)).payrollRecords.filter(row => row.period === label)
    assert.deepEqual(saved.find(row => row.employee_id === 'C')?.social_personal, 300)
    assert.deepEqual(saved.find(row => row.employee_id === 'G')?.social_personal, 40)
    const final = await state(page)
    assert.equal(final.operationAuditLogs.filter(row => row.action === '批量生成社保缴费资料').length, 2)
    assert.equal(final.operationAuditLogs.filter(row => row.action === '薪酬批生成与累计预扣个税测算').length, 2)
    assert.ok([...generated, ...saved].every(row => !row.voucher_id))

    const closed = await page.evaluate(async companyId => {
      const { payrollApi, socialSecurityApi } = await import('/src/lib/api/personnel.ts')
      const salary = { companyId, employeeId: 'B', period: '2026-10', baseSalary: .29, bonus: .01, taxAmount: .01, socialPersonal: .02 }
      const social = { companyId, employeeId: 'B', period: '2026-10', contributionBase: 1, companyAmount: .02, personalAmount: .01, fundAmount: 0 }
      return Promise.all([
        payrollApi.createPayrollRecord(salary), payrollApi.updatePayrollRecord({ ...salary, id: 'salary-B-2026-10', period: '2026-11' }),
        socialSecurityApi.createSocialSecurityRecord(social), socialSecurityApi.updateSocialSecurityRecord({ ...social, id: 'social-A-2026-10' }),
      ])
    }, companyId)
    assert.ok(closed.every(row => !row.success && /已结账/.test(row.error)))
    for (const [route, button] of [['/payroll', '批量生成与个税测算'], ['/social-security', '批量生成社保']]) {
      await page.goto(origin + route)
      for (const periodId of ['p6a-october', 'p6a-december']) {
        await setPeriod(page, periodId)
        if (periodId === 'p6a-october') await expect(page.locator('main main header').getByText(/2026-10.*已结账/)).toBeVisible()
        else await expect(page.locator('main main').getByText('关联标识缺失', { exact: true }).first()).toBeVisible()
        await expect(page.getByRole('button', { name: button, exact: true })).toBeDisabled()
      }
    }
    observations.push({ theme, currentSocial: generated.length, currentPayroll: saved.length, auditedBatches: 4, closedWritesRejected: closed.length })
    await context.close()
  }

  const native = await browser.newContext({ viewport })
  await configure(native)
  const single = salary('F', '2026-10', 5700, 0, 300, 0)
  await native.addInitScript(({ company, period, periods, employees, payrollRecords, socialSecurityRecords, single }) => {
    sessionStorage.setItem('auth_token', crypto.randomUUID())
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: company.id, periodId: period.id }))
    window.__p6aCalls = []; window.__p6aUnexpected = []; window.__p6aCommitted = []
    const rows = [...payrollRecords, single]
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__p6aCalls.push({ command, period: args?.period })
      if (command === 'get_companies') return [company]
      if (['ensure_periods', 'get_accounting_periods'].includes(command)) return periods
      if (command === 'get_employees') return employees
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') return { ...args.input, id: 'p6a-export', operator: '验收人员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at: '2026-11-30' }
      if (['get_payroll_records', 'get_social_security_records'].includes(command)) {
        const expected = location.pathname === '/payroll' ? 'get_payroll_records' : 'get_social_security_records'
        if (window.__p6aAllowSources || (command === expected && args.period === '2026-11')) {
          return (command === 'get_payroll_records' ? rows : socialSecurityRecords).filter(row => row.company_id === args.companyId && row.period === args.period)
        }
      }
      if (command === 'create_payroll_record') {
        const input = args.input
        const saved = { ...input, id: 'native-' + input.employee_id, employee_name: employees.find(person => person.id === input.employee_id).name,
          net_salary: input.base_salary + input.bonus - input.social_personal - input.tax_amount,
          voucher_id: null, voucher_number: null, status: '待确认', created_at: '2026-11-30', updated_at: '2026-11-30' }
        rows.unshift(saved); window.__p6aCommitted.push(saved.id)
        return saved
      }
      if (command === 'write_operation_audit_log') return { ...args.input, id: 'p6a-audit', operator: '验收人员', created_at: '2026-11-30' }
      window.__p6aUnexpected.push(command)
      throw Error('Unexpected P6-A IPC: ' + command)
    } }
  }, { company, period, periods, employees, payrollRecords, socialSecurityRecords, single })
  const page = await native.newPage()
  observe(page)
  await page.route('**/__p6a-native-*', route => {
    const path = new URL(route.request().url()).pathname.endsWith('social') ? '/social-security' : '/payroll'
    return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
      import {injectIntoGlobalHook} from '/@react-refresh';injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;
      const {useAuthStore}=await import('/src/stores/authStore.ts');useAuthStore.setState({isAuthenticated:true,user:{id:'p6a-actor',username:'ui-reviewer',realName:'验收人员',role:'admin',roleId:null,permissions:[]}});
      history.replaceState(null,'',${JSON.stringify(path)});await import('/src/main.tsx');</script></body></html>` })
  })
  await page.goto(origin + '/__p6a-native-social')
  await expect(page.getByRole('button', { name: '批量生成社保', exact: true })).toBeEnabled()
  assert.deepEqual(await page.evaluate(() => window.__p6aUnexpected), [])
  await page.goto(origin + '/__p6a-native-payroll')
  await expect(page.getByRole('button', { name: '批量生成与个税测算', exact: true })).toBeEnabled()
  assert.deepEqual(await page.evaluate(() => window.__p6aUnexpected), [])
  assert.ok(!(await page.evaluate(() => window.__p6aCalls)).some(row => row.period && row.period !== label))
  await page.evaluate(() => { window.__p6aAllowSources = true })
  const payroll = await open(page, '批量生成与个税测算')
  await expect(payroll.getByRole('table')).toContainText('林川')
  await page.evaluate(async () => {
    const { payrollApi } = await import('/src/lib/api/personnel.ts')
    const original = payrollApi.createPayrollRecord
    window.__p6aAttempts = 0
    payrollApi.createPayrollRecord = input => ++window.__p6aAttempts === 2 ?
      Promise.resolve({ success: false, error: '隔离验收：第二条无法落库' }) : original(input)
  })
  await commit(page, payroll.getByRole('button', { name: '写入所选薪酬资料' }))
  await expect(payroll.getByRole('alert')).toContainText('已写入 1 条，本次已停止')
  await expect(payroll.getByRole('alert')).toContainText('隔离验收：第二条无法落库')
  assert.equal(await page.evaluate(() => window.__p6aAttempts), 2)
  assert.deepEqual(await page.evaluate(() => window.__p6aCommitted), ['native-A'])
  assert.deepEqual(await page.evaluate(() => window.__p6aUnexpected), [])
  const calls = await page.evaluate(() => window.__p6aCalls)
  assert.equal(calls.filter(row => row.command === 'write_operation_audit_log').length, 1)
  observations.push({ native: true, firstScreenUnexpected: 0, partialWriteStopped: true, written: 1 })
  await native.close()
  assert.equal(screenshots.length, 8)
  assert.equal(audits.length, 16)
  assert.deepEqual(errors, [])
  assert.deepEqual(external, [])
  console.log('P6-A verified: 8 screenshots, 16 Axe/overflow checks, no browser errors, external requests or unexpected IPC.')
} finally {
  await mkdir(output, { recursive: true })
  await writeFile(join(output, 'report.json'), JSON.stringify({ screenshots, audits, errors, external, observations }, null, 2) + '\n')
  await browser?.close()
  await stopProcessTree(server)
}
