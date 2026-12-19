import { chooseConfirmation } from './confirm-dialog.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'

const baseUrl = process.env.MATCHING_RULE_TEST_URL || 'http://127.0.0.1:1454'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl)
  server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let i = 0; i < 100; i++) { try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch {} await new Promise(resolve => setTimeout(resolve, 200)) }
  if (!ready) { await stopProcessTree(server); throw new Error('Rule workspace server did not start') }
}
const browser = await chromium.launch({ headless: true })
fs.mkdirSync('output/playwright', { recursive: true })
try {
  const data = accountingLayoutData('enterprise')
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true })
  await context.addInitScript(data => {
    sessionStorage.setItem('auth_token', crypto.randomUUID())
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    const base = { company_id: data.company.id, condition_text: '人工记录条件', action_text: '人工复核动作', target_account_code: 'LEAF', voucher_template_id: null, source_account_code: null, cash_direction: null, cash_flow_item_code: null, summary_keyword: null, priority: 50, is_enabled: 0, hit_count: 7, created_at: '2026-11-01', updated_at: '2026-11-30' }
    window.__ruleRecords = [
      { ...base, id: 'invoice', rule_scope: 'invoice', name: '发票用途规则' },
      { ...base, id: 'bill', rule_scope: 'bill', name: '流水用途规则' },
      { ...base, id: 'cash', rule_scope: 'cash_flow', name: '收款分类', source_account_code: 'ROOT', cash_direction: 'inflow', cash_flow_item_code: 'CF1', summary_keyword: '销售' },
      { ...base, id: 'equity', rule_scope: 'equity_change', name: '股东投入分类', source_account_code: 'EQUITY', cash_direction: 'increase', cash_flow_item_code: 'EQ321' },
    ]
    window.__ruleAccounts = [
      { code: 'ROOT', name: '往来根科目', account_type: 'asset', parent_code: null },
      { code: 'LEAF', name: '应收客户', account_type: 'asset', parent_code: 'ROOT' },
      { code: 'EQUITY', name: '实收资本', account_type: 'equity', parent_code: null },
      { code: 'OFF', name: '停用科目', account_type: 'asset', parent_code: null, is_enabled: 0 },
    ].map(row => ({ company_id: data.company.id, normal_balance: 'debit', level: 1, is_detail: 1, is_enabled: 1, has_quantity: 0, default_unit: null, has_auxiliary: 0, ...row }))
    window.__ruleCalls = []; window.__ruleUnexpected = []; window.__ruleCompleted = []; window.__ruleLogs = []
    const audit = (before, after, action) => { const row = after || before; window.__ruleLogs.unshift({ id: crypto.randomUUID(), company_id: row.company_id, company_name: data.company.name, module_name: '匹配规则', action, object_ref: row.id, risk_level: 'medium', result: 'success', detail: JSON.stringify({ before, after }), operator: '隔离规则复核员', created_at: '2026-11-30 12:00:00' }) }
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__ruleCalls.push({ command, args })
      if(command==='get_agent_l1_auto_allow_policies')return ['suggest_voucher_draft','suggest_invoice_bank_matching'].map(action_code=>({company_id:args.companyId,action_code,enabled:false,updated_by:null,updated_at:null}))
      if(command==='get_approval_records')return []
      if (command === 'get_companies') return [data.company, { ...data.company, id: 'company-b', name: '隔离规则账套乙' }]
      if (command === 'get_operation_audit_logs') { if (window.__ruleAuditFail) throw new Error('模拟规则日志读取失败'); return window.__ruleLogs.filter(row => row.company_id === args.companyId && row.module_name === args.moduleName) }
      if (['get_accounting_periods', 'ensure_periods'].includes(command)) return [{ ...data.period, company_id: args.companyId, id: args.companyId === 'company-b' ? 'period-b' : data.period.id }]
      if (command === 'get_matching_rules') {
        if (window.__ruleReadFail) throw new Error('模拟规则读取失败')
        const rows = structuredClone(window.__ruleRecords.filter(row => row.company_id === args.companyId && row.rule_scope === args.ruleScope))
        if (window.__ruleDelayRead) { window.__ruleDelayRead = false; if (rows[0]) rows[0].name = '迟到的旧规则'; await new Promise(resolve => window.__ruleReleaseRead = resolve); window.__ruleCompleted.push('old-read') }
        return window.__ruleForeign ? rows.map(row => ({ ...row, company_id: 'foreign' })) : rows
      }
      if (command === 'get_account_codes') { if (window.__ruleAccountsFail) throw new Error('模拟规则科目读取失败'); return window.__ruleAccounts.map(row => ({ ...row, company_id: args.companyId })) }
      if (command === 'get_report_templates') return ['cash_flow', 'equity_change'].flatMap(report_type => [
        { id: 'system-' + report_type, template_code: 'SYS', template_name: '系统报表', report_type, company_id: null, accounting_system: 'enterprise', form_code: null, reporting_frequency: '月报', is_statutory: 1, is_system: 1, created_at: null },
        { id: 'custom-' + report_type, template_code: 'CUSTOM', template_name: '账套报表', report_type, company_id: args.companyId, accounting_system: 'enterprise', form_code: null, reporting_frequency: '月报', is_statutory: 1, is_system: 0, created_at: null },
      ])
      if (command === 'get_report_items') {
        if (window.__ruleItemsFail) throw new Error('模拟映射项目读取失败')
        if (!args.templateId.startsWith('custom-')) throw new Error('错误使用系统模板')
        const cash = args.templateId.endsWith('cash_flow')
        return [{ id: 'item-' + args.templateId, template_id: args.templateId, item_code: cash ? 'CF1' : 'EQ321', item_name: cash ? '销售商品收款' : '所有者投入普通股', parent_id: null, item_level: 2, sort_order: 10, is_total: 0, formula: null, line_number: '1', calculation_sign: 1, is_enabled: 1 }]
      }
      if (command === 'get_voucher_template_types') return [{ id: 'type', company_id: args.companyId, name: '收付款', sort_order: 10 }]
      if (command === 'get_voucher_templates') { const entries = [{ account_code: 'LEAF', account_name: '应收客户', direction: 'debit', amount: null, summary: '原模板摘要', auxiliary_type: null, auxiliary_id: null }]; return [{ template: { id: 'vt', type_id: 'type', company_id: args.companyId, name: '原收款模板', entries_json: JSON.stringify(entries) }, entries }] }
      if (['create_matching_rule', 'update_matching_rule'].includes(command)) {
        if (window.__ruleWriteFail) throw new Error('模拟规则保存失败')
        if (window.__ruleDelayWrite) { window.__ruleDelayWrite = false; await new Promise(resolve => window.__ruleReleaseWrite = resolve); window.__ruleCompleted.push('old-write') }
        const { expected_rule, ...definition } = args.input
        let row = window.__ruleRecords.find(row => row.id === args.id)
        if (command === 'update_matching_rule' && (!row || !expected_rule || Object.keys(expected_rule).some(key => key !== 'hit_count' && (expected_rule[key] ?? null) !== (row[key] ?? null)))) throw new Error('原规则快照已变化')
        const before = row ? structuredClone(row) : null
        if (!row) { row = { ...base, id: 'created-' + window.__ruleRecords.length, hit_count: 0 }; window.__ruleRecords.push(row) }
        Object.assign(row, definition, { updated_at: '2026-11-30 12:00:00' })
        audit(before, structuredClone(row), before ? '修改规则' : '新增规则')
        return window.__ruleReplyMismatch ? { ...row, priority: 999 } : structuredClone(row)
      }
      if (command === 'delete_matching_rule') { if (window.__ruleWriteFail) throw new Error('模拟规则删除失败'); const original = window.__ruleRecords.find(row => row.id === args.id && row.company_id === args.companyId); if (!original || !args.expectedRule) throw new Error('缺少待删除定义'); audit(structuredClone(original), null, '删除规则'); window.__ruleRecords = window.__ruleRecords.filter(row => row.id !== args.id || row.company_id !== args.companyId); return null }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') return { ...args.input, id: 'export', operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:'2026-11-30T00:00:00Z', expires_at: null }
      window.__ruleUnexpected.push(command); throw new Error('Unexpected rule IPC: ' + command)
    } }
  }, data)
  const page = await context.newPage(); page.setDefaultTimeout(8000)
  const errors = []; page.on('pageerror', error => { errors.push(error.message); console.error(error) })
  await page.route('**/__rule-test', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">import {injectIntoGlobalHook} from "/@react-refresh";injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;const {useAuthStore}=await import("/src/stores/authStore.ts");useAuthStore.setState({isAuthenticated:true,user:{id:"rule-actor",username:"ui-reviewer",realName:"隔离验收员",role:"admin",roleId:null,permissions:[]}});history.replaceState(null,"","/settings/cash-flow-mapping");await import("/src/main.tsx");</script></body></html>' }))
  await page.goto(baseUrl + '/__rule-test')
  const root = page.locator('main').last()
  const navigate = path => page.evaluate(path => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')) }, path)
  const flag = (key, value) => page.evaluate(([key, value]) => window[key] = value, [key, value])
  const selectCompany = id => page.evaluate(async id => { const { useCompanyStore } = await import('/src/stores/companyStore.ts'); useCompanyStore.getState().selectCompany(id) }, id)
  let scenes = 0, xlsxDownloads = 0
  const audit = async (label, dialog = false, view = page) => {
    if (process.env.RULES_SKIP_AUDIT === '1') return
    for (const theme of ['light', 'dark']) {
      await view.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
      for (const width of [1440, 1024, 390]) {
        await view.setViewportSize({ width, height: 1000 })
        assert.equal(await view.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, label + ': page overflow')
        const target = dialog ? view.getByRole('dialog') : view.locator('main').last()
        assert.equal(await target.evaluate(node => node.scrollWidth > node.clientWidth + 1), false, label + ': content overflow')
        const result = await new AxeBuilder({ page: view }).include(dialog ? 'dialog[open]' : 'main main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
        assert.deepEqual(result.violations.map(row => ({ id: row.id, targets: row.nodes.map(node => node.target) })), [], label)
        await view.screenshot({ path: 'output/playwright/rules-' + label + '-' + theme + '-' + width + '.png', fullPage: true }); scenes++
      }
    }
    await view.setViewportSize({ width: 1440, height: 1000 }); await view.evaluate(() => document.documentElement.classList.remove('dark'))
  }
  await expect(root.getByText('收款分类', { exact: true }).first()).toBeVisible()
  await page.screenshot({ path: 'output/playwright/rules-before.png', fullPage: true })
  await expect(root.getByRole('button', { name: '查看规则 收款分类', exact: true }).first()).toBeVisible()
  await root.getByRole('button', { name: '查看规则 收款分类', exact: true }).first().click()
  const detail = page.getByRole('dialog', { name: '规则定义详情', exact: true })
  await expect(detail).toContainText('ROOT'); await expect(detail.getByRole('textbox')).toHaveCount(0); await expect(detail.getByRole('button', { name: /保存/ })).toHaveCount(0); await audit('mapping-detail', true)
  await detail.getByRole('button', { name: '关闭窗口', exact: true }).click(); await audit('cash-mapping')
  const download = async label => {
    const pending = page.waitForEvent('download'); await root.getByRole('button', { name: '导出Excel', exact: true }).click()
    const file = await pending; await file.saveAs('output/playwright/rules-' + label + '.xlsx')
    const result = await readXlsxFile(await file.path()); const rows = Array.isArray(result[0]?.data) ? result[0].data : result
    assert.ok(rows.some(row => row.includes(50) && row.includes(7)), 'priority and hit count must remain numeric'); xlsxDownloads++
  }
  await download('cash')
  await root.getByRole('button', { name: '编辑规则 收款分类', exact: true }).first().click()
  const editor = page.getByRole('dialog', { name: '规则编辑', exact: true })
  const source = editor.getByRole('combobox', { name: '规则对方科目', exact: true })
  await source.fill('应收客户'); await expect(page.getByRole('option', { name: /LEAF.*应收客户/ })).toBeVisible(); await audit('source-search', true); await source.press('Enter')
  await flag('__ruleWriteFail', true); await editor.getByRole('button', { name: '保存规则', exact: true }).click(); await expect(editor.getByRole('alert')).toContainText('模拟规则保存失败'); await audit('save-error', true)
  await flag('__ruleWriteFail', false); await editor.getByRole('button', { name: '保存规则', exact: true }).click(); await expect(editor).toHaveCount(0)
  assert.equal(await page.evaluate(() => window.__ruleRecords.find(row => row.id === 'cash').source_account_code), 'LEAF')
  await root.getByRole('button', { name: '启用规则 收款分类', exact: true }).first().click()
  const change = page.getByRole('dialog', { name: '规则变更确认', exact: true })
  await expect(change.getByRole('button', { name: '确认变更', exact: true })).toBeDisabled(); await audit('enable-confirmation', true)
  await change.getByRole('button', { name: '取消', exact: true }).click(); assert.equal(await page.evaluate(() => window.__ruleRecords.find(row => row.id === 'cash').is_enabled), 0)
  await root.getByRole('button', { name: '启用规则 收款分类', exact: true }).first().click(); await change.getByRole('checkbox', { name: '确认当前规则变更', exact: true }).check(); await change.getByRole('button', { name: '确认变更', exact: true }).click(); await expect(change).toHaveCount(0)
  for (const [path, label, title] of [['/settings/invoice-rules', 'invoice', '发票用途规则'], ['/settings/bill-rules', 'bill', '流水用途规则'], ['/settings/equity-change-mapping', 'equity', '股东投入分类']]) {
    await navigate(path); await expect(root.getByRole('button', { name: '查看规则 ' + title, exact: true }).first()).toBeVisible(); await audit(label); await download(label)
    await expect(root.getByRole('region',{name:'AI 规则建议与 L1 自动放行',exact:true})).toHaveCount(0)
  }
  await navigate('/settings/invoice-rules'); await root.getByRole('button', { name: '编辑规则 发票用途规则', exact: true }).first().click()
  const target = editor.getByRole('combobox', { name: '规则目标科目', exact: true }); await target.fill('往来根科目'); await expect(page.getByText('无匹配科目', { exact: true })).toBeVisible(); await target.fill('应收客户'); await target.press('Enter')
  await editor.getByRole('combobox', { name: '规则凭证模板', exact: true }).selectOption('vt'); await audit('invoice-editor', true)
  await editor.getByRole('button', { name: '保存规则', exact: true }).click(); await expect(editor).toHaveCount(0)
  assert.equal(await page.evaluate(() => window.__ruleRecords.find(row => row.id === 'invoice').voucher_template_id), 'vt')
  await flag('__ruleReadFail', true); await root.getByRole('button', { name: '刷新规则', exact: true }).click(); await expect(root.getByRole('alert')).toContainText('模拟规则读取失败'); await expect(root.getByRole('table')).toHaveCount(0); await expect(root.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled(); await audit('read-error')
  await flag('__ruleReadFail', false); await root.getByRole('button', { name: '刷新规则', exact: true }).click(); await expect(root.getByRole('button', { name: '新增规则', exact: true })).toBeEnabled()
  await flag('__ruleForeign', true); await root.getByRole('button', { name: '刷新规则', exact: true }).click(); await expect(root.getByRole('alert')).toContainText('归属'); await expect(root.getByRole('button', { name: '新增规则', exact: true })).toBeDisabled(); await flag('__ruleForeign', false)
  await root.getByRole('button', { name: '刷新规则', exact: true }).click(); await expect(root.getByRole('button', { name: '新增规则', exact: true })).toBeEnabled()
  await flag('__ruleReleaseRead', null); await flag('__ruleDelayRead', true); await root.getByRole('button', { name: '刷新规则', exact: true }).click(); await expect.poll(() => page.evaluate(() => typeof window.__ruleReleaseRead)).toBe('function')
  await selectCompany('company-b'); await expect(root).toContainText('隔离规则账套乙'); await selectCompany(data.company.id); await expect(root.getByRole('button', { name: '新增规则', exact: true })).toBeEnabled(); await page.evaluate(() => window.__ruleReleaseRead()); await expect.poll(() => page.evaluate(() => window.__ruleCompleted.includes('old-read'))).toBe(true); await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); await expect(root).not.toContainText('迟到的旧规则')
  await root.getByRole('button', { name: '编辑规则 发票用途规则', exact: true }).first().click(); await editor.getByRole('textbox', { name: '规则名称', exact: true }).fill('迟到保存的规则')
  await flag('__ruleReleaseWrite', null); await flag('__ruleDelayWrite', true); await editor.getByRole('button', { name: '保存规则', exact: true }).click(); await expect.poll(() => page.evaluate(() => typeof window.__ruleReleaseWrite)).toBe('function')
  await selectCompany('company-b'); await expect(editor).toHaveCount(0); await selectCompany(data.company.id); await expect(root.getByRole('button', { name: '新增规则', exact: true })).toBeEnabled()
  await root.getByRole('button', { name: '编辑规则 发票用途规则', exact: true }).first().click(); await editor.getByRole('textbox', { name: '规则名称', exact: true }).fill('当前范围未提交输入')
  await page.evaluate(() => window.__ruleReleaseWrite()); await expect.poll(() => page.evaluate(() => window.__ruleCompleted.includes('old-write'))).toBe(true); await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); await expect(editor.getByRole('textbox', { name: '规则名称', exact: true })).toHaveValue('当前范围未提交输入')
  await editor.getByRole('button', { name: '保存规则', exact: true }).click(); await expect(editor.getByRole('alert')).toContainText('已发生变化')
   await editor.getByRole('button', { name: '取消', exact: true }).click(); await chooseConfirmation(page); await root.getByRole('button', { name: '刷新规则', exact: true }).click(); await expect(root.getByRole('button', { name: '编辑规则 迟到保存的规则', exact: true }).first()).toBeVisible()
  await root.getByRole('button', { name: '编辑规则 迟到保存的规则', exact: true }).first().click(); await editor.getByRole('textbox', { name: '规则名称', exact: true }).fill('回读异常的保存')
  await flag('__ruleReplyMismatch', true); await editor.getByRole('button', { name: '保存规则', exact: true }).click(); await expect(editor.getByRole('alert')).toContainText('回读定义不一致'); await flag('__ruleReplyMismatch', false)
  const writesAfterMismatch = await page.evaluate(() => window.__ruleCalls.filter(row => row.command === 'update_matching_rule').length)
  await editor.getByRole('button', { name: '保存规则', exact: true }).click(); await expect(editor.getByRole('alert')).toContainText('已发生变化'); assert.equal(await page.evaluate(() => window.__ruleCalls.filter(row => row.command === 'update_matching_rule').length), writesAfterMismatch)
   await editor.getByRole('button', { name: '取消', exact: true }).click(); await chooseConfirmation(page);
  await navigate('/settings/cash-flow-mapping'); await expect(root.getByRole('button', { name: '新增规则', exact: true })).toBeEnabled(); await root.getByRole('button', { name: '新增规则', exact: true }).click()
  await expect(editor.getByRole('checkbox', { name: '启用此规则', exact: true })).not.toBeChecked(); await editor.getByRole('textbox', { name: '规则名称', exact: true }).fill('人工新增现金映射')
  await source.fill('往来根'); await source.press('Enter'); await editor.getByRole('combobox', { name: '规则报表项目', exact: true }).selectOption('CF1'); await editor.getByRole('button', { name: '保存规则', exact: true }).click(); await expect(editor).toHaveCount(0)
  assert.equal(await page.evaluate(() => window.__ruleRecords.find(row => row.name === '人工新增现金映射').is_enabled), 0)
  await root.getByRole('button', { name: '编辑规则 人工新增现金映射', exact: true }).first().click(); await editor.getByRole('checkbox', { name: '启用此规则', exact: true }).check(); await editor.getByRole('button', { name: '保存规则', exact: true }).click(); await expect(editor).toHaveCount(0); await expect(change).toBeVisible(); await change.getByRole('button', { name: '取消', exact: true }).click(); await expect(editor.getByRole('checkbox', { name: '启用此规则', exact: true })).toBeChecked()
  await editor.getByRole('button', { name: '保存规则', exact: true }).click(); await change.getByRole('checkbox', { name: '确认当前规则变更', exact: true }).check(); await change.getByRole('button', { name: '确认变更', exact: true }).click(); await expect(change).toHaveCount(0)
  await root.getByRole('button', { name: '删除规则 人工新增现金映射', exact: true }).first().click(); await change.getByRole('checkbox', { name: '确认当前规则变更', exact: true }).check(); await flag('__ruleWriteFail', true); await change.getByRole('button', { name: '确认变更', exact: true }).click(); await expect(change.getByRole('alert')).toContainText('模拟规则删除失败'); await audit('delete-error', true)
  await flag('__ruleWriteFail', false); await change.getByRole('button', { name: '确认变更', exact: true }).click(); await expect(change).toHaveCount(0); await expect(root.getByRole('button', { name: '查看规则 人工新增现金映射', exact: true })).toHaveCount(0)
  await root.getByText('规则与日志', { exact: true }).click(); await expect(root.getByRole('button', { name: '查看规则日志 人工新增现金映射', exact: true }).first()).toBeVisible()
  await root.getByRole('button', { name: '查看规则日志 人工新增现金映射', exact: true }).first().click(); const auditDetail = page.getByRole('dialog', { name: '规则变更记录', exact: true }); await expect(auditDetail).toContainText('隔离规则复核员'); await expect(auditDetail.getByRole('button', { name: /保存/ })).toHaveCount(0); await audit('audit-detail', true); await auditDetail.getByRole('button', { name: '关闭窗口', exact: true }).click()
  await flag('__ruleAuditFail', true); await root.getByRole('button', { name: '刷新规则', exact: true }).click(); await expect(root.getByRole('alert')).toContainText('模拟规则日志读取失败'); await expect(root.getByRole('button', { name: '新增规则', exact: true })).toBeEnabled(); await audit('audit-read-error'); await flag('__ruleAuditFail', false); await root.getByRole('button', { name: '刷新规则', exact: true }).click(); await expect(root.getByRole('alert')).toHaveCount(0)
  await root.getByRole('textbox', { name: '搜索规则', exact: true }).fill('无此映射'); await expect(root).toContainText('当前筛选没有规则定义'); await audit('empty'); await root.getByRole('textbox', { name: '搜索规则', exact: true }).fill('')
  for (const [key, text] of [['__ruleAccountsFail', '模拟规则科目读取失败'], ['__ruleItemsFail', '模拟映射项目读取失败']]) {
    await flag(key, true); await root.getByRole('button', { name: '刷新规则', exact: true }).click(); await expect(root.getByRole('alert')).toContainText(text); await expect(root.getByRole('button', { name: '新增规则', exact: true })).toBeDisabled(); await expect(root.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled(); await flag(key, false); await root.getByRole('button', { name: '刷新规则', exact: true }).click(); await expect(root.getByRole('button', { name: '新增规则', exact: true })).toBeEnabled()
  }
  await expect(root.getByRole('region',{name:'AI 规则建议与 L1 自动放行',exact:true})).toHaveCount(0)
  await navigate('/ai/rules')
  await expect(root.getByRole('region',{name:'AI 规则建议与 L1 自动放行',exact:true})).toContainText('暂无拒绝沉淀建议')
  await audit('training-only L1 empty state')
  const previewData = await page.evaluate(() => ({ rules: window.__ruleRecords, accounts: window.__ruleAccounts }))
  const previewContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await previewContext.addInitScript(({ data, previewData }) => {
    if (localStorage.getItem('__rulesSeeded')) return
    localStorage.setItem('__rulesSeeded', '1'); localStorage.setItem('accounting-preview-companies-v1', JSON.stringify([data.company])); localStorage.setItem('accounting-preview-periods-v1', JSON.stringify([data.period])); localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    localStorage.setItem('accounting-preview-account-code-data-v1', JSON.stringify(previewData.accounts))
    const rule = previewData.rules.find(row => row.rule_scope === 'invoice')
    localStorage.setItem('accounting-preview-matching-rules-v1', JSON.stringify([{ ...rule, id: 'local', name: '预览人工规则', voucher_template_id: null, created_at: null, extra: '保留原记录元数据' }, { ...rule, id: 'foreign', company_id: 'foreign-company', extra: '保留其他账套元数据' }]))
  }, { data, previewData })
  const preview = await previewContext.newPage(); preview.setDefaultTimeout(8000); preview.on('pageerror', error => { errors.push(error.message); console.error(error) }); await preview.goto(baseUrl + '/settings/invoice-rules')
  const previewRoot = preview.locator('main').last(), previewEditor = preview.getByRole('dialog', { name: '规则编辑', exact: true })
  await previewRoot.getByRole('button', { name: '编辑规则 预览人工规则', exact: true }).first().click(); await previewEditor.getByRole('textbox', { name: '匹配条件', exact: true }).fill('保留的人工条件')
  const beforeStorage = await preview.evaluate(() => localStorage.getItem('accounting-preview-matching-rules-v1'))
  await preview.evaluate(() => { const original = Storage.prototype.setItem; window.__restoreRuleStorage = () => Storage.prototype.setItem = original; Storage.prototype.setItem = function(key, value) { if (key === 'accounting-preview-matching-rules-v1') throw new Error('模拟规则存储失败'); return original.call(this, key, value) } })
  await previewEditor.getByRole('button', { name: '保存规则', exact: true }).click(); await expect(previewEditor.getByRole('alert')).toContainText('模拟规则存储失败'); await expect(previewEditor.getByRole('textbox', { name: '匹配条件', exact: true })).toHaveValue('保留的人工条件'); assert.equal(await preview.evaluate(() => localStorage.getItem('accounting-preview-matching-rules-v1')), beforeStorage); await audit('preview-storage-error', true, preview)
  await preview.evaluate(() => window.__restoreRuleStorage()); await previewEditor.getByRole('button', { name: '保存规则', exact: true }).click(); await expect(previewEditor).toHaveCount(0)
  const persisted = await preview.evaluate(() => JSON.parse(localStorage.getItem('accounting-preview-matching-rules-v1')))
  assert.equal(persisted.find(row => row.id === 'local').extra, '保留原记录元数据'); assert.equal(persisted.find(row => row.id === 'local').condition_text, '保留的人工条件'); assert.deepEqual(persisted.find(row => row.id === 'foreign'), JSON.parse(beforeStorage).find(row => row.id === 'foreign'))
  assert.equal(persisted.find(row => row.id === 'local').created_at, null, 'editing must not invent a missing original creation time')
  await preview.reload(); await previewRoot.getByRole('button', { name: '查看规则 预览人工规则', exact: true }).first().click(); await expect(preview.getByRole('dialog', { name: '规则定义详情', exact: true })).toContainText('保留的人工条件'); await preview.getByRole('dialog').getByRole('button', { name: '关闭窗口', exact: true }).click()
  await preview.evaluate(() => localStorage.setItem('accounting-preview-matching-rules-v1', '{bad')); await previewRoot.getByRole('button', { name: '刷新规则', exact: true }).click(); await expect(previewRoot.getByRole('alert')).toContainText('存储损坏'); await expect(previewRoot.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled(); assert.equal(await preview.evaluate(() => localStorage.getItem('accounting-preview-matching-rules-v1')), '{bad'); await audit('preview-corrupt-storage', false, preview); await previewContext.close()
  assert.deepEqual(errors, []); assert.deepEqual(await page.evaluate(() => window.__ruleUnexpected), [])
  console.log(JSON.stringify({ result: 'passed', scenes, xlsxDownloads, keywordAccountSelection: true, readOnlyDetails: true, realDatabaseWrites: false }))
  await context.close()
} finally { await browser.close(); await stopProcessTree(server) }
