import { chooseConfirmation } from './confirm-dialog.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import writeXlsxFile from 'write-excel-file/node'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
import {attachExportArchiveGateway,startNativeExportGateway} from './export-native-gateway.mjs'

const baseUrl = process.env.TAX_WORKSPACE_TEST_URL || 'http://127.0.0.1:1450'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl)
  server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let i = 0; i < 100; i++) { try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch {} await new Promise(resolve => setTimeout(resolve, 200)) }
  if (!ready) { await stopProcessTree(server); throw new Error('Tax workspace server did not start') }
}
const browser = await chromium.launch({ headless: true })
fs.mkdirSync('output/playwright', { recursive: true })
let gateway
try {
  gateway=await startNativeExportGateway()
  const data = accountingLayoutData()
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true })
  await attachExportArchiveGateway(context,gateway)
  await context.addInitScript(data => {
    sessionStorage.setItem('auth_token', crypto.randomUUID())
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    window.__taxCalls = []; window.__taxUnexpected = []; window.__taxCompleted = []
    const base = { company_id: data.company.id, company_name: data.company.name, period: '2026-11', collect_status: 'collected', validation_status: 'passed', declaration_status: 'draft', source_snapshot: '原始取数依据', taxable_amount: 0.29, deduction_amount: 0, payable_amount: 0.01, risk_count: 0, adapter_code: 'original-channel', confirmed_by: null, confirmed_at: null, receipt_no: null, payment_status: 'unrecorded', payment_no: null, receipt_received_at: null, snapshot_version: 2, snapshot_fingerprint: 'original-fingerprint', created_at: '2026-11-01', updated_at: '2026-11-30' }
    window.__taxTasks = [
      { ...base, id: 'vat', tax_type: '增值税', form_name: '增值税登记' },
      { ...base, id: 'personal', tax_type: '个人所得税', form_name: '扣缴所得税登记', declaration_status: 'confirmed', confirmed_by: '实际复核员', confirmed_at: '2026-11-29', receipt_no: '仅有号码无收取时间' },
      { ...base, id: 'finance', tax_type: '财报报送', form_name: '资产负债表报送登记', payable_amount: 999, declaration_status: 'submitted' },
      { ...base, id: 'stamp', tax_type: '印花税', form_name: '合同计税登记', payable_amount: -0.01, risk_count: 7, validation_status: 'review_required' },
      { ...base, id: 'income', tax_type: '企业所得税', form_name: '企业所得税预缴登记' },
      { ...base, id: 'social', tax_type: '社保费', form_name: '社保缴费登记' },
      { ...base, id: 'non-tax', tax_type: '非税收入', form_name: '非税事项登记' },
      { ...base, id: 'other', tax_type: '其他事项', form_name: '待分类登记' },
    ]
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__taxCalls.push({ command, args })
      if (command === 'get_companies') return [data.company, { ...data.company, id: 'company-b', name: '隔离申报账套乙' }]
      if (['get_accounting_periods', 'ensure_periods'].includes(command)) return [{ ...data.period, id: args.companyId === 'company-b' ? 'period-b' : data.period.id, company_id: args.companyId }]
      if (command === 'get_tax_declaration_tasks') {
        if (window.__taxReadFail) throw new Error('模拟申报读取失败')
        const rows = args.companyId === 'company-b' ? [] : structuredClone(window.__taxTasks)
        if (window.__taxDelayRead) { window.__taxDelayRead = false; if (rows[0]) rows[0].source_snapshot = '过期申报来源'; await new Promise(resolve => window.__taxReleaseRead = resolve); window.__taxCompleted.push('old-read') }
        return rows.map(row => window.__taxForeign ? { ...row, company_id: 'foreign' } : row)
      }
      if (command === 'get_tax_declaration_schedules') {
        if (window.__taxScheduleFail) throw new Error('模拟期限读取失败')
        return args.companyId === 'company-b' ? [] : window.__taxTasks.map((row, index) => ({ task_id: row.id, tax_type: row.tax_type, form_name: row.form_name, period: row.period, due_date: index === 2 ? null : '2026-12-' + (15 + index), rule_id: index === 2 ? null : 'r' + index, filing_frequency: 'monthly', calculation_basis: index === 2 ? null : '已维护规则与工作日覆盖', source_name: index === 2 ? null : '隔离期限来源', source_url: null, configuration_status: index === 2 ? 'unconfigured' : 'configured' }))
      }
      if (command === 'get_operation_audit_logs') return []
      if (command === 'get_adapter_authorizations') {
        if (window.__taxAdapterFail) throw new Error('模拟渠道读取失败')
        return window.__taxAuthorized ? [{ id:'auth', company_id:args.companyId, company_name:data.company.name, adapter_type:'tax', adapter_code:'original-channel', region:null, auth_status:'authorized', account_mask:'UI-****', login_identity:null, capability_scope:'tax_submit,tax_receipt_sync', last_checked_at:'2026-11-30', expires_at:'2099-01-01', risk_message:null, created_at:'2026-11-01', updated_at:'2026-11-30' }] : []
      }
      if (command === 'upsert_tax_declaration_task') {
        const input = args.input
        if (window.__taxWriteFail || window.__taxFailForm === input.form_name) throw new Error('模拟申报保存失败')
        if (window.__taxDelayWrite) { window.__taxDelayWrite = false; await new Promise(resolve => window.__taxReleaseWrite = resolve); window.__taxCompleted.push('old-write') }
        let row = window.__taxTasks.find(row => row.tax_type === input.tax_type && row.form_name === input.form_name)
        if (!row) { row = { ...base, id: 'created-' + window.__taxTasks.length, snapshot_version: 0 }; window.__taxTasks.push(row) }
        Object.assign(row, input, { snapshot_version: row.snapshot_version + 1, snapshot_fingerprint: 'edited-fingerprint' }); return window.__taxReplyMismatch ? { ...row, payable_amount: 0.02 } : structuredClone(row)
      }
      if (command === 'confirm_tax_declaration_task') {
        if (window.__taxWriteFail) throw new Error('模拟本地确认失败')
        if (window.__taxDelayWrite) { window.__taxDelayWrite = false; await new Promise(resolve => window.__taxReleaseWrite = resolve); window.__taxCompleted.push('old-write') }
        const row = window.__taxTasks.find(row => row.id === args.input.id && row.company_id === args.input.company_id)
        if (!row || row.declaration_status === 'confirmed') throw new Error('事项不可重复确认')
        Object.assign(row, { declaration_status: 'confirmed', confirmed_by: '实际复核员', confirmed_at: '2026-11-30', snapshot_version: row.snapshot_version + 1, snapshot_fingerprint: 'confirmed-fingerprint' }); return structuredClone(row)
      }
      if (['submit_tax_declaration_task','sync_tax_declaration_receipt'].includes(command)) {
        if (!window.__taxAuthorized || args.input.authorization_id !== 'auth' || !args.input.submission_confirmed && !args.input.sync_confirmed) throw new Error('未经人工确认的渠道操作')
        const row=window.__taxTasks.find(row=>row.id===args.input.task_id && row.company_id===args.input.company_id)
        if (!row) throw new Error('渠道事项不存在')
        if (command==='submit_tax_declaration_task') { if(row.declaration_status!=='confirmed')throw new Error('必须先本地确认');row.declaration_status='submitted' }
        else { Object.assign(row,{declaration_status:'completed',receipt_no:'隔离回执记录',receipt_received_at:'2026-11-30',payment_status:'unrecorded'}) }
        return structuredClone(row)
      }
      if (command === 'write_operation_audit_log') return { ...args.input, id: 'audit', company_name: data.company.name, created_at: '2026-11-30', operator: '实际复核员' }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') { if (window.__taxExportFail) throw new Error('模拟下载登记失败'); return { ...args.input, id: 'export', operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at: '2026-11-30T00:00:00Z', expires_at: null } }
      window.__taxUnexpected.push(command); throw new Error('Unexpected tax IPC: ' + command)
    } }
  }, data)
  const page = await context.newPage(); page.setDefaultTimeout(8000)
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  await page.route('**/__tax-test', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">import {injectIntoGlobalHook} from "/@react-refresh";injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;const {useAuthStore}=await import("/src/stores/authStore.ts");useAuthStore.setState({isAuthenticated:true,user:{id:"tax-actor",username:"ui-reviewer",realName:"隔离验收员",role:"admin",roleId:null,permissions:[]}});history.replaceState(null,"","/tax/workspace");await import("/src/main.tsx");</script></body></html>' }))
  await page.goto(baseUrl + '/__tax-test')
  await expect(page.getByText('增值税登记', { exact: true }).first()).toBeVisible()
  await page.getByRole('button', { name: /^(刷新事项|重新取数)$/ }).first().click()
  await expect.poll(() => page.evaluate(() => window.__taxCalls.filter(row => row.command === 'get_tax_declaration_tasks').length)).toBeGreaterThan(1)
  assert.equal(await page.evaluate(() => window.__taxCalls.filter(row => row.command === 'upsert_tax_declaration_task').length), 0, 'refresh must only read, never recreate source snapshots')
  let scenes = 0, xlsxDownloads = 0
  const root = page.locator('main').last()
  const flag = (key, value) => page.evaluate(([key, value]) => window[key] = value, [key, value])
  const navigate = path => page.evaluate(path => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')) }, path)
  const selectCompany = id => page.evaluate(async id => { const { useCompanyStore } = await import('/src/stores/companyStore.ts'); useCompanyStore.getState().selectCompany(id) }, id)
  const audit = async (label, dialog = false, view = page) => {
    if (process.env.TAX_SKIP_AUDIT === '1') return
    for (const theme of ['light', 'dark']) {
      await view.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
      for (const width of [1440, 1024, 390]) {
        await view.setViewportSize({ width, height: 1000 })
        assert.equal(await view.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, label + ': page overflow')
        const target = dialog ? view.getByRole('dialog') : view.locator('main').last()
        assert.equal(await target.evaluate(node => node.scrollWidth > node.clientWidth + 1), false, label + ': content overflow')
        if (theme === 'dark' && !dialog) assert.equal(await target.evaluate(node => { const color = getComputedStyle(node).backgroundColor.match(/\d+/g).map(Number); return Math.max(...color.slice(0, 3)) <= 35 }), true, label + ': dark base is not neutral black')
        const result = await new AxeBuilder({ page: view }).include(dialog ? 'dialog[open], [role="dialog"][aria-modal="true"]' : 'main main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
        assert.deepEqual(result.violations.map(row => ({ id: row.id, targets: row.nodes.map(node => node.target) })), [], label)
        await view.screenshot({ path: 'output/playwright/tax-' + label + '-' + theme + '-' + width + '.png', fullPage: true }); scenes++
      }
    }
    await view.setViewportSize({ width: 1440, height: 1000 }); await view.evaluate(() => document.documentElement.classList.remove('dark'))
  }
  const download = async (label, predicate) => {
    const pending = page.waitForEvent('download'); await root.getByRole('button', { name: '导出Excel', exact: true }).click()
    const file = await pending; await file.saveAs('output/playwright/tax-' + label + '.xlsx')
    const result = await readXlsxFile(await file.path()); const rows = Array.isArray(result[0]?.data) ? result[0].data : result
    assert.ok(rows.some(predicate), label + ': exported numeric values or original metadata missing'); xlsxDownloads++
  }
  await expect(root.getByRole('heading', { name: '税务申报', exact: true })).toBeVisible()
  assert.equal(await root.locator('dt', { hasText: '登记应缴合计' }).evaluate(node => node.nextElementSibling.textContent), '0.05')
  await audit('workspace')
  await download('workspace', row => row.includes(0.29) && row.includes(0.01) && row.includes(2) && row.includes('original-fingerprint'))
  await flag('__taxExportFail', true)
  const beforeFailedExport=await gateway.request('get_export_jobs',{scopeKind:'account',companyId:data.company.id,authToken:gateway.info.token})
  let unexpectedDownloads=0;const failedDownload=()=>unexpectedDownloads++;page.on('download',failedDownload)
  await root.getByRole('button', { name: '导出Excel', exact: true }).click()
  await expect(root.getByText(/Excel 导出或下载中心登记失败/).first()).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.__taxCalls.filter(row => row.command === 'write_operation_audit_log' && row.args.input.result === 'failed').length)).toBeGreaterThan(0)
  assert.equal(unexpectedDownloads,0,'failed archive registration must not deliver an unarchived file');page.off('download',failedDownload)
  assert.deepEqual(await gateway.request('get_export_jobs',{scopeKind:'account',companyId:data.company.id,authToken:gateway.info.token}),beforeFailedExport,'failed registration must not create a completed archive')
  await flag('__taxExportFail', false)
  await root.getByRole('button', { name: '申报列设置', exact: true }).click()
  const columns = page.getByRole('dialog', { name: '申报清单显示列', exact: true })
  await columns.getByRole('checkbox', { name: '渠道与回执列', exact: true }).uncheck()
  await columns.getByRole('button', { name: /^(完成|保存显示列)$/ }).click()
  await navigate('/tax/vat'); await expect(root.getByRole('heading', { name: '增值税及附加', exact: true })).toBeVisible()
  await navigate('/tax/workspace'); await expect(root.getByRole('heading', { name: '税务申报', exact: true })).toBeVisible()
  await root.getByRole('button', { name: '申报列设置', exact: true }).click()
  await expect(columns.getByRole('checkbox', { name: '渠道与回执列', exact: true })).not.toBeChecked()
  await columns.getByRole('checkbox', { name: '渠道与回执列', exact: true }).check(); await columns.getByRole('button', { name: /^(完成|保存显示列)$/ }).click()
  await root.getByRole('button', { name: '查看申报事项 增值税登记', exact: true }).first().click()
  const detail = page.getByRole('dialog', { name: '申报事项详情', exact: true })
  await expect(detail).toContainText('original-channel'); await expect(detail.getByRole('button', { name: /保存|确认申报/ })).toHaveCount(0)
  await expect(detail.getByRole('textbox')).toHaveCount(0); await audit('task-detail', true)
  await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
  await root.getByRole('button', { name: '本地确认 增值税登记', exact: true }).first().click()
  const confirm = page.getByRole('dialog', { name: '确认本地申报事项', exact: true })
  await expect(confirm.getByRole('button', { name: '确认本地申报', exact: true })).toBeDisabled(); await audit('local-confirmation', true)
  await confirm.getByRole('checkbox', { name: '确认已复核所选快照', exact: true }).check()
  await flag('__taxWriteFail', true); await confirm.getByRole('button', { name: '确认本地申报', exact: true }).click()
  await expect(confirm.getByRole('alert')).toContainText('模拟本地确认失败'); await audit('confirmation-error', true)
  await flag('__taxWriteFail', false); await confirm.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal(await page.evaluate(() => window.__taxTasks.find(row => row.id === 'vat').declaration_status), 'draft')
  await root.getByRole('button', { name: '编辑申报事项 合同计税登记', exact: true }).first().click()
  const editor = page.getByRole('dialog', { name: '申报事项编辑', exact: true })
  await expect(editor.getByRole('spinbutton', { name: '风险项登记', exact: true })).toHaveValue('7')
  await editor.getByRole('spinbutton', { name: '应缴金额登记', exact: true }).fill('-0.29')
  await flag('__taxWriteFail', true); await editor.getByRole('button', { name: '保存本地事项', exact: true }).click()
  await expect(editor.getByRole('alert')).toContainText('模拟申报保存失败'); await audit('editor-error', true)
  await flag('__taxWriteFail', false); await editor.getByRole('button', { name: '保存本地事项', exact: true }).click(); await expect(editor).toHaveCount(0)
  const saved = await page.evaluate(() => window.__taxTasks.find(row => row.id === 'stamp'))
  assert.equal(saved.risk_count, 7); assert.equal(saved.adapter_code, 'original-channel'); assert.equal(saved.payable_amount, -0.29)
  await root.getByRole('button', { name: '查看申报事项 扣缴所得税登记', exact: true }).first().click()
  await expect(detail).toContainText('本地已确认'); await expect(detail).not.toContainText('已归档')
  assert.equal(await detail.locator('dt', { hasText: '回执收取时间' }).evaluate(node => node.nextElementSibling.textContent), '未记录')
  await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
  await root.getByRole('checkbox', { name: '选择事项 增值税登记', exact: true }).first().check()
  await expect(root.getByRole('button', { name: '提交税局', exact: true })).toBeDisabled()
  await root.getByRole('textbox', { name: '搜索申报事项', exact: true }).fill('没有这个申报事项')
  await expect(root).toContainText('当前筛选没有申报事项'); await audit('workspace-empty')
  await root.getByRole('textbox', { name: '搜索申报事项', exact: true }).fill('')
  await expect(root).toContainText('已选 0 /')
  for (const [path, label] of [['/tax/reports','reports'],['/tax/vat','vat'],['/tax/withholding','withholding'],['/tax/stamp','stamp'],['/tax/income','income'],['/tax/social-security','social'],['/tax/finance-report','finance'],['/tax/non-tax','non-tax'],['/tax/receipts','receipts']]) {
    await navigate(path); await expect(root.getByRole('button', { name: '导出Excel', exact: true })).toBeEnabled(); await audit(label)
    if (label === 'income') { await expect(root).toContainText('企业所得税预缴登记'); await expect(root).not.toContainText('扣缴所得税登记') }
    if (label === 'vat') await download('vat', row => row.includes('增值税登记') && row.includes(0.29) && row.includes(0.01))
    if (label === 'receipts') await download('receipts', row => row.includes('仅有号码无收取时间') && row.includes('未记录') && !row.includes('2026-11-29'))
  }
  await navigate('/tax/calendar'); await expect(root.getByRole('heading', { name: '2026-12', exact: true })).toBeVisible(); await audit('calendar')
  await root.getByRole('button', { name: '期限未配置 1 项', exact: true }).click(); await expect(root).toContainText('资产负债表报送登记'); await audit('calendar-unconfigured')
  await root.getByRole('button', { name: '事项清单', exact: true }).click(); await download('calendar', row => row.includes('规则未配置') && row.includes('资产负债表报送登记'))
  await root.getByRole('button', { name: '查看申报排期 增值税登记', exact: true }).first().click()
  const scheduleDetail = page.getByRole('dialog', { name: '申报排期依据', exact: true })
  await expect(scheduleDetail).toContainText('隔离期限来源'); await expect(scheduleDetail).toContainText('2026-12-15'); await audit('schedule-detail', true)
  await scheduleDetail.getByRole('button', { name: '关闭窗口', exact: true }).click()
  await flag('__taxScheduleFail', true); await root.getByRole('button', { name: '刷新申报排期', exact: true }).click(); await expect(root.getByRole('alert')).toContainText('模拟期限读取失败')
  await expect(root.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled(); await expect(root.getByRole('table')).toHaveCount(0); await audit('calendar-error')
  await flag('__taxScheduleFail', false)
  for (const path of ['/tax/workspace','/tax/vat']) {
    await navigate(path); await expect(root.getByRole('button', { name: '刷新事项', exact: true })).toBeVisible()
    await flag('__taxReadFail', true); await root.getByRole('button', { name: '刷新事项', exact: true }).click(); await expect(root.getByRole('alert')).toContainText('模拟申报读取失败')
    await expect(root.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled(); await expect(root.getByRole('table')).toHaveCount(0); await audit(path === '/tax/vat' ? 'report-error' : 'workspace-error')
    await flag('__taxReadFail', false); await root.getByRole('button', { name: '刷新事项', exact: true }).click(); await expect(root.getByRole('button', { name: '导出Excel', exact: true })).toBeEnabled()
  }
  await navigate('/tax/workspace'); await expect(root.getByRole('button',{name:'新增事项',exact:true})).toBeEnabled()
  await flag('__taxForeign',true);await root.getByRole('button',{name:'刷新事项',exact:true}).click();await expect(root.getByRole('alert')).toContainText('归属');await expect(root.getByRole('button',{name:'新增事项',exact:true})).toBeDisabled();await flag('__taxForeign',false);await root.getByRole('button',{name:'刷新事项',exact:true}).click();await expect(root.getByRole('button',{name:'新增事项',exact:true})).toBeEnabled()
  await flag('__taxReleaseRead',null);await flag('__taxDelayRead',true);await root.getByRole('button',{name:'刷新事项',exact:true}).click();await expect.poll(()=>page.evaluate(()=>typeof window.__taxReleaseRead)).toBe('function')
  await selectCompany('company-b');await expect(root).toContainText('隔离申报账套乙');await selectCompany(data.company.id);await expect(root.getByRole('button',{name:'新增事项',exact:true})).toBeEnabled();await page.evaluate(()=>window.__taxReleaseRead());await expect.poll(()=>page.evaluate(()=>window.__taxCompleted.includes('old-read'))).toBe(true);await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));await expect(root).not.toContainText('过期申报来源')
  await root.getByRole('button',{name:'编辑申报事项 增值税登记',exact:true}).first().click();await editor.getByRole('textbox',{name:'取数依据 / 人工复核说明',exact:true}).fill('迟到保存的取数记录')
  await flag('__taxReleaseWrite',null);await flag('__taxDelayWrite',true);await editor.getByRole('button',{name:'保存本地事项',exact:true}).click();await expect.poll(()=>page.evaluate(()=>typeof window.__taxReleaseWrite)).toBe('function')
  await selectCompany('company-b');await expect(editor).toHaveCount(0);await selectCompany(data.company.id);await expect(root.getByRole('button',{name:'新增事项',exact:true})).toBeEnabled();await root.getByRole('button',{name:'编辑申报事项 增值税登记',exact:true}).first().click();await editor.getByRole('textbox',{name:'取数依据 / 人工复核说明',exact:true}).fill('新范围未提交输入')
  await page.evaluate(()=>window.__taxReleaseWrite());await expect.poll(()=>page.evaluate(()=>window.__taxCompleted.includes('old-write'))).toBe(true);await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));await expect(editor.getByRole('textbox',{name:'取数依据 / 人工复核说明',exact:true})).toHaveValue('新范围未提交输入');await editor.getByRole('button',{name:'保存本地事项',exact:true}).click();await expect(editor.getByRole('alert')).toContainText('变化')
  await editor.getByRole('button',{name:'取消',exact:true}).click(); await chooseConfirmation(page);await root.getByRole('button',{name:'刷新事项',exact:true}).click();await expect(root.getByRole('button',{name:'新增事项',exact:true})).toBeEnabled()
  await root.getByRole('button',{name:'本地确认 增值税登记',exact:true}).first().click();await confirm.getByRole('checkbox',{name:'确认已复核所选快照',exact:true}).check();await confirm.getByRole('button',{name:'确认本地申报',exact:true}).click();await expect(confirm).toHaveCount(0)
  const confirmed=await page.evaluate(()=>window.__taxTasks.find(row=>row.id==='vat'));assert.equal(confirmed.declaration_status,'confirmed');assert.equal(confirmed.adapter_code,'original-channel');assert.equal(confirmed.source_snapshot,'迟到保存的取数记录')
  await flag('__taxAuthorized',true);await root.getByRole('button',{name:'刷新事项',exact:true}).click();await root.getByRole('checkbox',{name:'选择事项 增值税登记',exact:true}).first().check();await expect(root.getByRole('button',{name:'提交税局',exact:true})).toBeEnabled()
  const externalCalls=()=>page.evaluate(()=>window.__taxCalls.filter(row=>['submit_tax_declaration_task','sync_tax_declaration_receipt'].includes(row.command)).length)
  await root.getByRole('button',{name:'提交税局',exact:true}).click();const submit=page.getByRole('dialog',{name:'确认提交税局',exact:true});await expect(submit.getByRole('button',{name:'确认提交税局',exact:true})).toBeDisabled();assert.equal(await externalCalls(),0);await audit('external-confirmation',true);await submit.getByRole('button',{name:'取消',exact:true}).click();assert.equal(await externalCalls(),0)
  await root.getByRole('button',{name:'提交税局',exact:true}).click();await submit.getByRole('checkbox',{name:'确认所选渠道操作',exact:true}).check();await submit.getByRole('button',{name:'确认提交税局',exact:true}).click();await expect(submit).toHaveCount(0);assert.equal(await externalCalls(),1)
  await root.getByRole('checkbox',{name:'选择事项 增值税登记',exact:true}).first().check();await root.getByRole('button',{name:'同步回执',exact:true}).click();const sync=page.getByRole('dialog',{name:'确认同步回执',exact:true});await sync.getByRole('checkbox',{name:'确认所选渠道操作',exact:true}).check();await sync.getByRole('button',{name:'确认同步回执',exact:true}).click();await expect(sync).toHaveCount(0);assert.equal(await externalCalls(),2)
  await root.getByRole('button',{name:'查看申报事项 增值税登记',exact:true}).first().click();await expect(detail).toContainText('渠道已完成');await expect(detail).toContainText('隔离回执记录');await expect(detail).toContainText('缴款状态');await expect(detail).not.toContainText('已缴款');await detail.getByRole('button',{name:'关闭窗口',exact:true}).click()
  const importHeaders=['税种','申报表','所属期','取数状态','校验状态','计税依据(元)','抵扣/减免(元)','应缴金额(元)','风险项','取数依据/人工复核说明','授权适配器代码']
  await writeXlsxFile([importHeaders,['印花税','初始化成功事项','2026-11','未取数','待确认',0.29,0,0.01,0,'原初始化记录',''],['印花税','初始化失败事项','2026-11','未取数','待确认',0.29,0,-0.01,7,'原初始化记录','']].map(row=>row.map(value=>({value,type:typeof value==='number'?Number:String})))).toFile('output/playwright/tax-initialization-input.xlsx')
  await page.locator('input[type=file]').setInputFiles('output/playwright/tax-initialization-input.xlsx');const importing=page.getByRole('dialog',{name:'申报初始化预览',exact:true});await expect(importing).toContainText('初始化成功事项');await audit('initialization-preview',true)
  await flag('__taxFailForm','初始化失败事项');await importing.getByRole('checkbox',{name:'确认初始化登记范围',exact:true}).check();await importing.getByRole('button',{name:'确认写入本地事项',exact:true}).click();await expect(importing.getByRole('alert')).toContainText('已写入 1 项，失败 1 项');await expect(importing).toContainText('初始化失败事项');await expect(importing.locator('dd').filter({hasText:'初始化成功事项'})).toHaveCount(0);await audit('initialization-partial-error',true)
  const version=await page.evaluate(()=>window.__taxTasks.find(row=>row.form_name==='初始化成功事项').snapshot_version);await flag('__taxFailForm',null);await importing.getByRole('button',{name:'确认写入本地事项',exact:true}).click();await expect(importing).toHaveCount(0);assert.equal(await page.evaluate(()=>window.__taxTasks.find(row=>row.form_name==='初始化成功事项').snapshot_version),version)
  await navigate('/tax/vat?task=does-not-exist');await expect(root.getByRole('alert')).toContainText('指定申报事项不存在');await expect(root.getByRole('table',{name:'申报登记金额'})).toHaveCount(0)
  await navigate('/tax/workspace'); await expect(root.getByRole('button', { name: '导出Excel', exact: true })).toBeEnabled()
  const jobsBeforeSwitch = await page.evaluate(() => window.__taxCalls.filter(row => row.command === 'create_export_job').length)
  await page.evaluate(async () => {
    const { useCompanyStore } = await import('/src/stores/companyStore.ts')
    const click = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function() {
      HTMLAnchorElement.prototype.click = click
      click.call(this)
      useCompanyStore.getState().selectCompany('company-b')
    }
  })
  const switchedDownload = page.waitForEvent('download'); await root.getByRole('button', { name: '导出Excel', exact: true }).click()
  await (await switchedDownload).saveAs('output/playwright/tax-original-company.xlsx'); xlsxDownloads++
  const switchedFile = await readXlsxFile('output/playwright/tax-original-company.xlsx')
  const switchedRows = Array.isArray(switchedFile[0]?.data) ? switchedFile[0].data : switchedFile
  assert.ok(switchedRows.some(row => row.includes(data.company.name))); assert.ok(switchedRows.some(row => row.includes(0.29)))
  await expect.poll(() => page.evaluate(() => window.__taxCalls.filter(row => row.command === 'create_export_job').length)).toBe(jobsBeforeSwitch + 1)
  assert.equal(await page.evaluate(() => window.__taxCalls.filter(row => row.command === 'create_export_job').at(-1).args.input.company_id), data.company.id, 'download registration must retain the company selected when export began')
  await selectCompany(data.company.id)
  const previewRows = await page.evaluate(() => {
    const source = window.__taxTasks.find(row => row.id === 'stamp')
    return [{ ...source, id: 'preview-tax', form_name: '预览人工事项', extra: '保留原事项元数据' }, { ...source, id: 'foreign-tax', company_id: 'foreign-company', form_name: '其他账套事项', extra: '保留其他账套元数据' }]
  })
  const previewContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await previewContext.addInitScript(({ data, previewRows }) => {
    if (localStorage.getItem('__taxPreviewSeeded')) return
    localStorage.setItem('__taxPreviewSeeded', '1')
    localStorage.setItem('accounting-preview-companies-v1', JSON.stringify([data.company]))
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    localStorage.setItem('accounting-preview-periods-v1', JSON.stringify([{ ...data.period, status: 'closed', closed_by: '原关账人', closed_at: '2026-12-01' }]))
    localStorage.setItem('accounting-preview-agency-data-v1', JSON.stringify({ retainedMarker: '保留机构元数据', otherCollection: [{ id: 'keep' }], taxDeclarationTasks: previewRows }))
  }, { data, previewRows })
  const preview = await previewContext.newPage(); preview.setDefaultTimeout(8000)
  preview.on('pageerror', error => errors.push(error.message))
  await preview.goto(baseUrl + '/tax/workspace')
  const previewRoot = preview.locator('main').last()
  const previewEditor = preview.getByRole('dialog', { name: '申报事项编辑', exact: true })
  const editPreview = () => previewRoot.getByRole('button', { name: '编辑申报事项 预览人工事项', exact: true }).first().click()
  const readPreview = () => preview.evaluate(() => JSON.parse(localStorage.getItem('accounting-preview-agency-data-v1')))
  const breakPreviewStorage = () => preview.evaluate(() => {
    const original = Storage.prototype.setItem
    window.__restoreTaxStorage = () => Storage.prototype.setItem = original
    Storage.prototype.setItem = function(key, value) {
      if (key === 'accounting-preview-agency-data-v1') throw new Error('模拟申报存储失败')
      return original.call(this, key, value)
    }
  })
  await expect(previewRoot.getByRole('button', { name: '新增事项', exact: true })).toBeEnabled()
  await expect(previewRoot).toContainText('会计期间已结账'); await expect(previewRoot).not.toContainText('其他账套事项')
  await editPreview()
  await previewEditor.getByRole('textbox', { name: '取数依据 / 人工复核说明', exact: true }).fill('')
  await previewEditor.getByRole('spinbutton', { name: '应缴金额登记', exact: true }).fill('-0.29')
  const originalPreview = await preview.evaluate(() => localStorage.getItem('accounting-preview-agency-data-v1'))
  await breakPreviewStorage(); await previewEditor.getByRole('button', { name: '保存本地事项', exact: true }).click()
  await expect(previewEditor.getByRole('alert')).toContainText('模拟申报存储失败')
  await expect(previewEditor.getByRole('spinbutton', { name: '应缴金额登记', exact: true })).toHaveValue('-0.29')
  assert.equal(await preview.evaluate(() => localStorage.getItem('accounting-preview-agency-data-v1')), originalPreview)
  await audit('preview-storage-error', true, preview)
  await preview.evaluate(() => window.__restoreTaxStorage()); await previewEditor.getByRole('button', { name: '保存本地事项', exact: true }).click(); await expect(previewEditor).toHaveCount(0)
  let persisted = await readPreview()
  assert.equal(persisted.retainedMarker, '保留机构元数据'); assert.deepEqual(persisted.otherCollection, [{ id: 'keep' }])
  assert.deepEqual(persisted.taxDeclarationTasks.find(row => row.id === 'foreign-tax'), previewRows[1])
  let localTask = persisted.taxDeclarationTasks.find(row => row.id === 'preview-tax')
  assert.equal(localTask.extra, '保留原事项元数据'); assert.equal(localTask.risk_count, 7); assert.equal(localTask.source_snapshot, ''); assert.equal(localTask.payable_amount, -0.29)
  await editPreview(); await previewEditor.getByRole('spinbutton', { name: '风险项登记', exact: true }).fill('0')
  await previewEditor.getByRole('combobox', { name: '校验状态', exact: true }).selectOption('passed')
  await previewEditor.getByRole('button', { name: '保存本地事项', exact: true }).click(); await expect(previewEditor).toHaveCount(0)
  await expect(previewRoot.getByRole('button', { name: '本地确认 预览人工事项', exact: true }).first()).toBeDisabled()
  await editPreview(); await previewEditor.getByRole('textbox', { name: '取数依据 / 人工复核说明', exact: true }).fill('人工核对的原始来源')
  await previewEditor.getByRole('button', { name: '保存本地事项', exact: true }).click(); await expect(previewEditor).toHaveCount(0)
  await previewRoot.getByRole('button', { name: '本地确认 预览人工事项', exact: true }).first().click()
  const previewConfirm = preview.getByRole('dialog', { name: '确认本地申报事项', exact: true })
  await previewConfirm.getByRole('checkbox', { name: '确认已复核所选快照', exact: true }).check()
  const beforeConfirm = await preview.evaluate(() => localStorage.getItem('accounting-preview-agency-data-v1'))
  await breakPreviewStorage(); await previewConfirm.getByRole('button', { name: '确认本地申报', exact: true }).click()
  await expect(previewConfirm.getByRole('alert')).toContainText('模拟申报存储失败')
  assert.equal(await preview.evaluate(() => localStorage.getItem('accounting-preview-agency-data-v1')), beforeConfirm)
  await preview.evaluate(() => window.__restoreTaxStorage()); await previewConfirm.getByRole('button', { name: '确认本地申报', exact: true }).click(); await expect(previewConfirm).toHaveCount(0)
  localTask = (await readPreview()).taxDeclarationTasks.find(row => row.id === 'preview-tax')
  const actor = await preview.evaluate(async () => (await import('/src/stores/authStore.ts')).currentActorName())
  assert.equal(localTask.confirmed_by, actor); assert.equal(localTask.declaration_status, 'confirmed'); assert.equal(localTask.adapter_code, 'original-channel'); assert.equal(localTask.receipt_received_at, null)
  await preview.reload(); await expect(previewRoot.getByRole('button', { name: '编辑申报事项 预览人工事项', exact: true }).first()).toBeDisabled()
  await preview.evaluate(() => { history.pushState(null, '', '/tax/calendar'); dispatchEvent(new PopStateEvent('popstate')) })
  await expect(previewRoot.getByRole('button', { name: '期限未配置 1 项', exact: true })).toBeVisible()
  await previewRoot.getByRole('button', { name: '期限未配置 1 项', exact: true }).click(); await expect(previewRoot).toContainText('规则未配置')
  await audit('preview-unconfigured-calendar', false, preview)
  await preview.evaluate(() => { history.pushState(null, '', '/tax/workspace'); dispatchEvent(new PopStateEvent('popstate')) })
  await expect(previewRoot.getByRole('button', { name: '导出Excel', exact: true })).toBeEnabled()
  await preview.evaluate(() => localStorage.setItem('accounting-preview-agency-data-v1', '{bad'))
  await previewRoot.getByRole('button', { name: '刷新事项', exact: true }).click()
  await expect(previewRoot.getByRole('alert')).toContainText('存储损坏'); await expect(previewRoot.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
  assert.equal(await preview.evaluate(() => localStorage.getItem('accounting-preview-agency-data-v1')), '{bad')
  await audit('preview-corrupt-storage', false, preview); await previewContext.close()
  assert.deepEqual(errors, []); assert.deepEqual(await page.evaluate(() => window.__taxUnexpected), [])
  console.log(JSON.stringify({ result: 'passed', scenes, xlsxDownloads, refreshIsReadOnly: true, realDatabaseWrites: false }))
  await context.close()
} finally { await browser.close(); try { await gateway?.stop() } finally { await stopProcessTree(server) } }
