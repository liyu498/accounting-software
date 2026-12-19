import { chooseConfirmation } from './confirm-dialog.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium } from 'playwright'
import { expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
import {attachExportArchiveGateway,startNativeExportGateway} from './export-native-gateway.mjs'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'

const baseUrl = process.env.PERSONNEL_TEST_URL || 'http://127.0.0.1:1434'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl)
  server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch { /* Starting. */ }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  if (!ready) { await stopProcessTree(server); throw new Error('Personnel test server did not start') }
}
const browser = await chromium.launch({ headless: true })
fs.mkdirSync('output/playwright', { recursive: true })
let gateway
try {
  gateway=await startNativeExportGateway()
  const data = accountingLayoutData()
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await attachExportArchiveGateway(context,gateway)
  await context.addInitScript(data => {
    sessionStorage.setItem('auth_token', crypto.randomUUID())
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    window.__personnelCalls = []; window.__personnelUnexpected = []; window.__personnelCompleted = []
    const people = companyId => [1, 2, 3, 4, 5].map(index => ({ id: 'employee' + index, company_id: window.__personnelForeign ? 'foreign' : companyId, employee_code: 'E00' + index, name: index < 3 ? '同名验收人员' : index === 3 ? '离职验收人员' : index === 5 ? '离职待结算人员' : '待建资料人员', id_no: index === 4 ? null : 'TEST-ID-' + index + '-1234', mobile: index === 4 ? null : '1000000000' + index, department: index < 3 ? '财务部' : '运营部', position: '测试岗位', entry_date: window.__personnelFutureEntry && index === 4 ? '2026-12-01' : '2026-11-01', employment_status: window.__personnelOnlyInactive && index === 4 ? '停用' : [3, 5].includes(index) ? '离职' : '在职', created_at: '', updated_at: '' }))
    const period = args => args.period || '2026-11'
    const common = (args, index) => ({ id: 'record' + index, company_id: args.companyId, employee_id: 'employee' + index, employee_name: index < 3 ? '同名验收人员' : '离职验收人员', period: period(args), voucher_id: window.__personnelLinked ? (index === 3 ? 'voucher-b' : 'voucher-a') : null, voucher_number: window.__personnelLinked ? '记字第00' + index + '号' : null, status: window.__personnelLinked ? '已生成凭证' : '待确认', created_at: '', updated_at: '' })
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__personnelCalls.push({ command, args })
      if (command === 'get_companies') return [data.company, { ...data.company, id: 'company-b', name: '其他模拟账套' }]
      if (command === 'ensure_periods' || command === 'get_accounting_periods') return [{ ...data.period, id: 'personnel-october', period_month: 10, start_date: '2026-10-01', end_date: '2026-10-31', company_id: args.companyId, status: 'closed' }, { ...data.period, company_id: args.companyId }]
      if (['get_employees', 'get_payroll_records', 'get_social_security_records', 'get_special_deduction_records'].includes(command)) {
        if (args.period === '2026-10' && window.__personnelDelayOld) { await new Promise(resolve => setTimeout(resolve, 450)); window.__personnelCompleted.push('old') }
        if (window.__personnelReadFail || (window.__personnelEmployeeFail && command === 'get_employees')) throw new Error('模拟人员资料读取失败')
        if (command === 'get_employees') return people(args.companyId)
        if (command === 'get_payroll_records') return [1, 2, 3].map(index => ({ ...common(args, index), base_salary: index === 1 ? 0.29 : 8000, bonus: index === 1 ? 0.01 : 200, tax_amount: index === 1 ? 0.01 : 100, social_personal: index === 1 ? 0.02 : 400, net_salary: window.__personnelBadMoney ? null : index === 1 ? 0.27 : 7700 }))
        if (command === 'get_social_security_records') return [1, 2, 3].map(index => ({ ...common(args, index), city: '模拟城市', contribution_base: 8000, company_amount: index === 1 ? 0.03 : 1600, personal_amount: index === 1 ? 0.02 : 400, fund_amount: index === 1 ? 0.04 : 500 }))
        return [1, 2, 3].map(index => ({ ...common(args, index), id: 'deduction' + index, deduction_type: index === 1 ? '子女教育' : '住房租金', start_month: '2026-01', end_month: index === 1 ? '2026-11' : index === 2 ? '2026-12' : null, monthly_amount: 1200, source: '模拟资料登记', status: '待确认' }))
      }
      if (/^(create|update)_(employee|payroll_record|social_security_record|special_deduction_record)$/.test(command)) {
        if (window.__personnelHoldWrite) await new Promise(resolve => window.__releasePersonnelWrite = resolve)
        if (window.__personnelWriteFail) throw new Error('模拟保存失败')
        window.__personnelCompleted.push('write:' + command)
        return { ...args.input, id: args.input.id || 'created', employee_name: '同名验收人员', net_salary: 0.27, voucher_id: null, voucher_number: null, status: '待确认', created_at: '', updated_at: '' }
      }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') return { ...args.input, id: 'personnel-export', operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:'2026-11-30T00:00:00Z', expires_at: null }
      window.__personnelUnexpected.push(command); throw new Error('Unexpected personnel IPC: ' + command)
    } }
  }, data)
  const page = await context.newPage(); page.setDefaultTimeout(8000)
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  await page.route('**/__personnel-test', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
    import {injectIntoGlobalHook} from '/@react-refresh'; injectIntoGlobalHook(window); window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type;
    const {useAuthStore}=await import('/src/stores/authStore.ts'); useAuthStore.setState({isAuthenticated:true,user:{id:'personnel-actor',username:'ui-reviewer',realName:'隔离验收员',role:'admin',roleId:null,permissions:[]}});
    history.replaceState(null,'','/employees'); await import('/src/main.tsx');
  </script></body></html>` }))
  await page.goto(baseUrl + '/__personnel-test')
  await expect(page.getByRole('button', { name: /^查看人员 E001 / }).first()).toBeVisible()
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' })
  const navigate = path => page.evaluate(path => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')) }, path)
  const setPeriod = id => page.evaluate(async id => { const { usePeriodStore } = await import('/src/stores/periodStore.ts'); usePeriodStore.setState({ currentPeriodId: id }) }, id)
  let scenes = 0; let downloadedXlsx = 0
  const audit = async (label, dialog = false) => {
    if (process.env.PERSONNEL_SKIP_AUDIT === '1') return
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
      for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: 1000 })
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, label + ': page overflow')
        if (dialog) assert.equal(await page.getByRole('dialog').evaluate(node => node.scrollWidth > node.clientWidth + 1), false, label + ': dialog overflow')
        const result = await new AxeBuilder({ page }).include(dialog ? 'dialog[open]' : 'main main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
        assert.deepEqual(result.violations.map(row => ({ id: row.id, targets: row.nodes.map(node => node.target) })), [], label + ': accessibility')
        await page.screenshot({ path: `output/playwright/personnel-${label}-${theme}-${width}.png`, fullPage: true }); scenes++
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 }); await page.evaluate(() => document.documentElement.classList.remove('dark'))
  }
  const routes = [
    { path: '/employees', key: 'employee', view: '查看人员 E001', detail: '人员档案详情', edit: '编辑人员 E001', editor: '人员档案编辑', field: '岗位', value: '修改后保留岗位', command: 'update_employee' },
    { path: '/payroll', key: 'payroll', view: '查看工资 E001', detail: '工资条', edit: '编辑工资 E001', editor: '薪酬行编辑', field: '奖金', value: '0.02', command: 'update_payroll_record' },
    { path: '/social-security', key: 'social', view: '查看缴费 E001', detail: '社保缴费详情', edit: '编辑缴费 E001', editor: '社保缴费编辑', field: '单位公积金', value: '0.05', command: 'update_social_security_record' },
    { path: '/special-deductions', key: 'deduction', view: '查看扣除 E001 子女教育', detail: '专项扣除详情', edit: '编辑扣除 E001 子女教育', editor: '专项附加扣除编辑', field: '资料来源备注', value: '修改后保留来源', command: 'update_special_deduction_record' },
  ].filter(row => !process.env.PERSONNEL_TEST_TARGET || row.key === process.env.PERSONNEL_TEST_TARGET)
  for (const route of routes) {
    console.log('Checking ' + route.path)
    await navigate(route.path)
    await expect(page.getByRole('button', { name: new RegExp('^' + route.view + ' ') }).first()).toBeVisible()
    if (route.key === 'deduction') {
      await page.getByRole('checkbox', { name: '本月结束', exact: true }).check()
      await expect(page.getByRole('button', { name: /^查看扣除 E002 / })).toHaveCount(0)
      await expect(page.getByRole('button', { name: /^查看扣除 E001 / }).first()).toBeVisible()
      await page.getByRole('checkbox', { name: '本月结束', exact: true }).uncheck()
    }
    await audit(route.key + '-register')
    const downloadEvent = page.waitForEvent('download')
    await page.getByRole('button', { name: '导出Excel', exact: true }).click()
    const download = await downloadEvent; await download.saveAs(`output/playwright/personnel-${route.key}.xlsx`)
    const parsed = await readXlsxFile(await download.path()); const rows = Array.isArray(parsed[0]?.data) ? parsed[0].data : parsed
    if (route.key === 'employee') assert.ok(!rows.flat().includes('TEST-ID-1-1234'), 'roster export masks personal identifiers')
    if (route.key === 'payroll') assert.ok(rows.some(row => row.includes('E001') && row.includes(0.27) && row.includes(0.3)), 'payroll export contains numeric exact-cent gross and net')
    if (route.key === 'social') assert.ok(rows.some(row => row.includes('E001') && row.includes(0.03) && row.includes(0.02) && row.includes(0.04)), 'social export retains payer-specific amounts')
    if (route.key === 'deduction') assert.ok(rows.some(row => row.includes(1200) && row.includes('2026-11')), 'deduction export retains amount and period')
    downloadedXlsx++
    await page.getByRole('button', { name: new RegExp('^' + route.view + ' ') }).first().click()
    const detail = page.getByRole('dialog', { name: route.detail, exact: true })
    await expect(detail).toBeVisible(); await expect(detail.getByRole('button', { name: /保存/ })).toHaveCount(0)
    if (route.key === 'payroll') { await expect(detail.getByText('0.27', { exact: true })).toBeVisible(); await expect(detail.getByText('0.30', { exact: true })).toBeVisible() }
    await audit(route.key + '-detail', true)
    await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
    await page.getByRole('button', { name: route.edit, exact: true }).first().click()
    const editor = page.getByRole('dialog', { name: route.editor, exact: true })
    await editor.getByLabel(route.field, { exact: true }).fill(route.value)
    await page.evaluate(() => window.__personnelWriteFail = true)
    await editor.getByRole('button', { name: '保存修改', exact: true }).click()
    await expect(editor.getByRole('alert')).toContainText('模拟保存失败')
    await expect(editor.getByLabel(route.field, { exact: true })).toHaveValue(route.value)
    await audit(route.key + '-edit-failed', true)
    await page.evaluate(() => window.__personnelWriteFail = false)
    await editor.getByRole('button', { name: '保存修改', exact: true }).click(); await expect(editor).toHaveCount(0)
    const payload = await page.evaluate(command => window.__personnelCalls.filter(row => row.command === command).at(-1).args.input, route.command)
    assert.equal(payload.company_id, data.company.id)
    if (route.key === 'employee') assert.equal(payload.id, 'employee1')
    else assert.equal(payload.id, route.key === 'deduction' ? 'deduction1' : 'record1')
    if (route.key === 'payroll') assert.equal(payload.bonus, 0.02)
    if (route.key === 'social') assert.equal(payload.fund_amount, 0.05)
    await page.evaluate(() => window.__personnelEmployeeFail = true)
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('模拟人员资料读取失败')
    await expect(page.getByRole('button', { name: new RegExp('^' + route.view + ' ') })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
    await audit(route.key + '-read-failed')
    await page.evaluate(() => window.__personnelEmployeeFail = false)
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await expect(page.getByRole('button', { name: new RegExp('^' + route.view + ' ') }).first()).toBeVisible()
    await page.evaluate(() => window.__personnelForeign = true)
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('不属于当前账套')
    await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: new RegExp('^' + route.view + ' ') })).toHaveCount(0)
    await page.evaluate(() => window.__personnelForeign = false)
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await expect(page.getByRole('button', { name: new RegExp('^' + route.view + ' ') }).first()).toBeVisible()
    if (route.key === 'payroll') {
      await page.evaluate(() => window.__personnelBadMoney = true)
      await page.getByRole('button', { name: '刷新', exact: true }).click()
      await expect(page.getByRole('alert')).toContainText('金额')
      await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
      await page.evaluate(() => window.__personnelBadMoney = false)
      await page.getByRole('button', { name: '刷新', exact: true }).click()
      await expect(page.getByRole('button', { name: route.edit, exact: true }).first()).toBeEnabled()
    }
    if (route.key !== 'employee') {
      const inactiveEdit = route.key === 'deduction' ? '编辑扣除 E003 住房租金' : route.key === 'payroll' ? '编辑工资 E003' : '编辑缴费 E003'
      await page.getByRole('button', { name: inactiveEdit, exact: true }).first().click()
      const inactive = page.getByRole('dialog', { name: route.editor, exact: true })
      await expect(inactive.getByLabel('人员', { exact: true })).toHaveValue('employee3')
      await expect(inactive.getByLabel('人员', { exact: true })).toBeDisabled()
      await inactive.getByRole('button', { name: '取消', exact: true }).click()
    }
    if (['payroll', 'social'].includes(route.key)) {
      await page.evaluate(() => window.__personnelOnlyInactive = true)
      await page.getByRole('button', { name: '刷新', exact: true }).click()
      const addLabel = route.key === 'payroll' ? '新增薪酬行' : '新增缴费资料'
      await expect(page.getByRole('button', { name: addLabel, exact: true })).toBeEnabled()
      await page.getByRole('button', { name: addLabel, exact: true }).click()
      const finalEditor = page.getByRole('dialog', { name: route.editor, exact: true })
      await expect(finalEditor.getByRole('option', { name: /E005/ })).toHaveCount(0)
      await finalEditor.getByRole('checkbox', { name: '包含离职人员', exact: true }).check()
      await finalEditor.getByLabel('人员', { exact: true }).selectOption('employee5')
      const amounts = route.key === 'payroll' ? { '基本工资': '100', '奖金': '0', '个人社保': '0', '登记个税': '0' } : { '缴费基数': '100', '单位社保': '10', '个人社保': '5', '单位公积金': '10' }
      for (const [label, value] of Object.entries(amounts)) await finalEditor.getByLabel(label, { exact: true }).fill(value)
      await audit(route.key + '-inactive-final-pay', true)
      await page.evaluate(() => window.__personnelWriteFail = true)
      await finalEditor.getByRole('button', { name: route.key === 'payroll' ? '保存薪酬行' : '保存缴费资料', exact: true }).click()
      await expect(finalEditor.getByRole('alert')).toContainText('模拟保存失败')
      const createCommand = route.key === 'payroll' ? 'create_payroll_record' : 'create_social_security_record'
      const finalPayload = await page.evaluate(command => window.__personnelCalls.filter(row => row.command === command).at(-1).args.input, createCommand)
      assert.equal(finalPayload.employee_id, 'employee5')
      await finalEditor.getByRole('button', { name: '取消', exact: true }).click()
      await chooseConfirmation(page)
      await page.evaluate(() => { window.__personnelWriteFail = false; window.__personnelOnlyInactive = false })
      await page.getByRole('button', { name: '刷新', exact: true }).click()
      await page.evaluate(() => window.__personnelFutureEntry = true)
      await page.getByRole('button', { name: '刷新', exact: true }).click()
      await expect(page.getByRole('button', { name: route.edit, exact: true }).first()).toBeEnabled()
      await expect(page.getByText(/^在职未登记人员/)).toHaveCount(0)
      await page.evaluate(() => window.__personnelFutureEntry = false)
      await page.getByRole('button', { name: '刷新', exact: true }).click()
      await setPeriod('personnel-october')
      await expect(page.getByRole('button', { name: route.edit, exact: true }).first()).toBeDisabled()
      await expect(page.getByRole('button', { name: route.key === 'payroll' ? '生成工资凭证' : '生成社保凭证', exact: true })).toBeDisabled()
      await setPeriod(data.period.id)
      await expect(page.getByRole('button', { name: route.edit, exact: true }).first()).toBeEnabled()
      // A slow save from A must not close or replace a new editor after A -> B -> A.
      await page.getByRole('button', { name: route.edit, exact: true }).first().click()
      await page.evaluate(() => { window.__personnelHoldWrite = true; window.__releasePersonnelWrite = null })
      await page.getByRole('dialog', { name: route.editor, exact: true }).getByRole('button', { name: '保存修改', exact: true }).click()
      await page.waitForFunction(() => typeof window.__releasePersonnelWrite === 'function')
      await setPeriod('personnel-october')
      await expect(page.getByRole('button', { name: route.edit, exact: true }).first()).toBeDisabled()
      await setPeriod(data.period.id)
      await expect(page.getByRole('button', { name: route.edit, exact: true }).first()).toBeEnabled()
      await page.getByRole('button', { name: route.edit, exact: true }).first().click()
      const fresh = page.getByRole('dialog', { name: route.editor, exact: true })
      await fresh.getByLabel(route.field, { exact: true }).fill(route.value)
      const previousWrites = await page.evaluate(command => window.__personnelCompleted.filter(value => value === 'write:' + command).length, route.command)
      await page.evaluate(() => { window.__personnelHoldWrite = false; window.__releasePersonnelWrite() })
      await page.waitForFunction(({ command, count }) => window.__personnelCompleted.filter(value => value === 'write:' + command).length > count, { command: route.command, count: previousWrites })
      await expect(fresh).toBeVisible(); await expect(fresh.getByLabel(route.field, { exact: true })).toHaveValue(route.value)
      await fresh.getByRole('button', { name: '取消', exact: true }).click()
      await chooseConfirmation(page)
      await page.evaluate(() => window.__personnelDelayOld = true)
      const oldReturns = await page.evaluate(() => window.__personnelCompleted.filter(value => value === 'old').length)
      const count = await page.evaluate(() => window.__personnelCalls.length)
      await setPeriod('personnel-october')
      await page.waitForFunction(count => window.__personnelCalls.slice(count).some(row => row.args.period === '2026-10'), count)
      await setPeriod(data.period.id)
      await expect(page.getByRole('button', { name: route.edit, exact: true }).first()).toBeEnabled()
      await page.waitForFunction(count => window.__personnelCompleted.filter(value => value === 'old').length > count, oldReturns)
      await expect(page.locator('main main').getByText('2026-10', { exact: true })).toHaveCount(0)
      await page.evaluate(() => { window.__personnelDelayOld = false; window.__personnelLinked = true })
      await page.getByRole('button', { name: '刷新', exact: true }).click()
      const links = await page.locator('main main a[href^="/vouchers/detail/"]').evaluateAll(nodes => nodes.map(node => node.getAttribute('href')))
      assert.ok(links.includes('/vouchers/detail/voucher-a') && links.includes('/vouchers/detail/voucher-b'), 'all linked voucher IDs remain available')
      await expect(page.getByRole('button', { name: route.edit, exact: true }).first()).toBeDisabled()
      await page.evaluate(() => window.__personnelLinked = false)
    }
  }
  await navigate('/payroll?employeeId=employee2')
  await expect(page.getByRole('button', { name: /^查看工资 E002 / }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: /^查看工资 E001 / })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^查看工资 E003 / })).toHaveCount(0)
  assert.deepEqual(await page.evaluate(() => window.__personnelUnexpected), [])
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ result: 'passed', scenes, downloadedXlsx, scope: 'isolated personnel IPC only' }))
} finally { await browser.close(); try { await gateway?.stop() } finally { if (server) await stopProcessTree(server) } }
