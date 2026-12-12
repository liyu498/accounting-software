import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'

const baseUrl = process.env.REPORT_FORMULA_TEST_URL || 'http://127.0.0.1:1458'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl)
  server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let i = 0; i < 100; i++) { try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch {} await new Promise(resolve => setTimeout(resolve, 200)) }
  if (!ready) { await stopProcessTree(server); throw new Error('Formula settings server did not start') }
}
const browser = await chromium.launch({ headless: true })
fs.mkdirSync('output/playwright', { recursive: true })
try {
  const data = accountingLayoutData('enterprise')
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true })
  const initialize = data => {
    if (data.preview && localStorage.getItem('__formulaSeeded')) return
    sessionStorage.setItem('auth_token', crypto.randomUUID())
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    const template = { id: 'custom-income', template_code: 'CUSTOM-IS', template_name: '账套利润表', report_type: 'income_statement', company_id: data.company.id, accounting_system: data.company.accounting_system, form_code: null, reporting_frequency: '月报', is_statutory: 0, is_system: 0, created_at: '2026-11-01' }
    const row = { template_id: template.id, parent_id: null, item_level: 1, calculation_sign: 1, is_enabled: 1 }
    window.__formulaTemplates = [template, ...['balance_sheet', 'income_statement', 'cash_flow', 'equity_change'].map(report_type => ({ ...template, id: 'sys-' + report_type, template_code: 'SYSTEM-' + report_type, template_name: ({ balance_sheet: '资产负债表', income_statement: data.company.accounting_system === 'non_profit' ? '业务活动表' : '利润表', cash_flow: '现金流量表', equity_change: '权益变动表' })[report_type], report_type, company_id: null, is_system: 1, is_statutory: 1, form_code: '原标准表号' }))]
    window.__formulaItems = [
      { ...row, id: 'revenue', item_code: 'IS001', item_name: '营业收入', sort_order: 1, is_total: 0, formula: '6001', line_number: '1' },
      { ...row, id: 'total', item_code: 'IS015', item_name: '净利润', sort_order: 2, is_total: 1, formula: null, line_number: '2' },
    ]
    window.__formulaItems.push(...window.__formulaTemplates.filter(row => row.is_system === 1).map(header => ({ ...row, id: 'item-' + header.id, template_id: header.id, item_code: header.report_type === 'income_statement' ? 'IS001' : header.report_type === 'balance_sheet' ? 'BS101' : header.report_type === 'cash_flow' ? 'CF001' : 'EQ001', item_name: '原标准取数项目', sort_order: 1, is_total: 0, formula: '1001', line_number: '1' })))
    window.__formulaAccounts = [{ company_id: data.company.id, code: '6001', name: '主营业务收入', account_type: 'income', normal_balance: 'credit', is_enabled: 1, is_detail: 1, level: 1, parent_code: null, has_quantity: 0, has_auxiliary: 0, default_unit: null }, { company_id: data.company.id, code: '1001', name: '库存现金', account_type: 'asset', normal_balance: 'debit', is_enabled: 1, is_detail: 0, level: 1, parent_code: null, has_quantity: 0, has_auxiliary: 0, default_unit: null }, { company_id: data.company.id, code: '100101', name: '现金明细甲', account_type: 'asset', normal_balance: 'debit', is_enabled: 1, is_detail: 1, level: 2, parent_code: '1001', has_quantity: 0, has_auxiliary: 0, default_unit: null }]
    window.__formulaCalls = []; window.__formulaUnexpected = []; window.__formulaLogs = []; window.__formulaCompleted = []
    const note = (before, after, action, templateId, itemId) => window.__formulaLogs.unshift({ id: crypto.randomUUID(), company_id: data.company.id, template_id: templateId, report_item_id: itemId, action, before_json: before ? JSON.stringify(before) : null, after_json: after ? JSON.stringify(after) : null, operator: '隔离公式复核员', created_at: '2026-12-01 09:30:00' })
    if (data.preview) {
      localStorage.setItem('__formulaSeeded', '1'); localStorage.setItem('accounting-preview-companies-v1', JSON.stringify([data.company])); localStorage.setItem('accounting-preview-periods-v1', JSON.stringify([data.period]))
      localStorage.setItem('accounting-preview-report-templates-v1', JSON.stringify(window.__formulaTemplates))
      localStorage.setItem('accounting-preview-report-formulas-v1', JSON.stringify([...window.__formulaItems.map(item => ({ ...item, company_id: item.template_id.startsWith('sys-') ? '__system__' : data.company.id, extra: '保留扩展信息' })), { ...window.__formulaItems[0], id: 'foreign', template_id: 'foreign-template', company_id: 'company-b', extra: '保留其他账套' }]))
      localStorage.setItem('accounting-preview-account-code-data-v1', JSON.stringify(window.__formulaAccounts))
    }
    if (!data.preview) window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__formulaCalls.push({ command, args })
      if (command === 'get_companies') return [data.company, { ...data.company, id: 'company-b', name: '隔离报表账套乙' }]
      if (['get_accounting_periods', 'ensure_periods'].includes(command)) return [{ ...data.period, company_id: args.companyId, id: args.companyId === 'company-b' ? 'period-b' : data.period.id }]
      if (command === 'get_report_templates') {
        if (window.__formulaReadFail) throw new Error('模拟报表读取失败')
        const result = structuredClone(window.__formulaTemplates.filter(row => row.company_id === args.companyId || row.company_id === null))
        return window.__formulaWrongSystem ? result.map(row => ({ ...row, accounting_system: 'wrong-system' })) : result
      }
      if (command === 'get_report_items') {
        const result = structuredClone(window.__formulaItems.filter(row => row.template_id === args.templateId))
        if (window.__formulaDelayRead && args.templateId === 'custom-income') { window.__formulaDelayRead = false; if (result[0]) result[0].item_name = '迟到旧项目'; await new Promise(resolve => window.__formulaReleaseRead = resolve); window.__formulaCompleted.push('old-read') }
        return result
      }
      if (command === 'get_account_codes') return window.__formulaAccounts.map(row => ({ ...row, company_id: args.companyId }))
      if (command === 'get_operation_audit_logs') return []
      if (command === 'get_report_formula_notes') { if (window.__formulaLogsFail) throw new Error('模拟变更日志读取失败'); return structuredClone(window.__formulaLogs.filter(row => row.company_id === args.companyId && row.template_id === args.templateId).slice(0, args.limit)) }
      if (command === 'update_report_item' || command === 'create_report_item') {
        if (window.__formulaWriteFail) throw new Error('模拟项目保存失败')
        if (window.__formulaDelayWrite) { window.__formulaDelayWrite = false; await new Promise(resolve => window.__formulaReleaseWrite = resolve); window.__formulaCompleted.push('old-write') }
        let row, definition
        if (command === 'update_report_item') {
          row = window.__formulaItems.find(row => row.id === args.input.id)
          if (!row || JSON.stringify(row) !== JSON.stringify(args.input.expected_item)) throw new Error('原始项目定义已变化')
          const { expected_item, ...fields } = args.input; definition = fields
        } else {
          row = { id: crypto.randomUUID(), template_id: args.templateId, parent_id: args.parentId || null, item_level: args.itemLevel, is_enabled: 1 }
          definition = { item_code: args.itemCode, item_name: args.itemName, sort_order: args.sortOrder, is_total: args.isTotal, is_enabled: args.isEnabled, calculation_sign: args.calculationSign, formula: args.formula, line_number: args.lineNumber }
        }
        const before = command === 'update_report_item' ? structuredClone(row) : null
        Object.assign(row, definition, { formula: definition.formula?.trim() || null, line_number: definition.line_number?.trim() || null })
        if (!before) window.__formulaItems.push(row)
        note(before, structuredClone(row), before ? 'update' : 'create', row.template_id, row.id)
        return window.__formulaReplyMismatch ? { ...row, item_name: '错误回读名称' } : structuredClone(row)
      }
      if (command === 'delete_report_item') { if (window.__formulaWriteFail) throw new Error('项目仍被映射引用'); const row = window.__formulaItems.find(row => row.id === args.id); if (!row || JSON.stringify(row) !== JSON.stringify(args.expectedItem)) throw new Error('原始项目定义已变化'); note(structuredClone(row), null, 'delete', row.template_id, row.id); window.__formulaItems = window.__formulaItems.filter(row => row.id !== args.id); return null }
      if (command === 'clone_report_template_for_company') {
        if (window.__formulaWriteFail) throw new Error('模拟复制失败')
        const source = window.__formulaTemplates.find(row => row.id === args.templateId)
        if (JSON.stringify(source) !== JSON.stringify(args.expectedTemplate)) throw new Error('源模板已变化')
        const header = { ...source, id: 'copy-' + source.id, company_id: args.companyId, template_code: 'CUSTOM-' + source.template_code, template_name: source.template_name + '（账套自定义）', is_system: 0, is_statutory: 0, form_code: null, created_at: '2026-12-01 09:30:00' }
        const sourceItems = window.__formulaItems.filter(row => row.template_id === source.id), ids = new Map(sourceItems.map(row => [row.id, crypto.randomUUID()]))
        window.__formulaTemplates.push(header); window.__formulaItems.push(...sourceItems.map(row => ({ ...row, id: ids.get(row.id), template_id: header.id, parent_id: row.parent_id ? ids.get(row.parent_id) : null })))
        note(structuredClone(source), structuredClone(header), 'clone', header.id, null); return structuredClone(header)
      }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') return { ...args.input, id: 'export', operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:'2026-11-30T00:00:00Z', expires_at: null }
      window.__formulaUnexpected.push(command); throw new Error('Unexpected formula IPC: ' + command)
    } }
  }
  await context.addInitScript(initialize, data)
  const page = await context.newPage(); page.setDefaultTimeout(8000)
  const errors = []; page.on('pageerror', error => { errors.push(error.message); console.error(error) })
  const bootstrap = '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">import {injectIntoGlobalHook} from "/@react-refresh";injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;const {useAuthStore}=await import("/src/stores/authStore.ts");useAuthStore.setState({isAuthenticated:true,user:{id:"formula-actor",username:"ui-reviewer",realName:"隔离验收员",role:"admin",roleId:null,permissions:[]}});history.replaceState(null,"","/settings/report-formulas");await import("/src/main.tsx");</script></body></html>'
  await page.route('**/__formula-test', route => route.fulfill({ contentType: 'text/html', body: bootstrap }))
  await page.goto(baseUrl + '/__formula-test')
  const root = page.locator('main').last()
  const visibleButton = name => root.getByRole('button', { name, exact: true }).filter({ visible: true })
  const flag = (key, value) => page.evaluate(([key, value]) => window[key] = value, [key, value])
  const selectCompany = id => page.evaluate(async id => { const { useCompanyStore } = await import('/src/stores/companyStore.ts'); useCompanyStore.getState().selectCompany(id) }, id)
  let scenes = 0, xlsxDownloads = 0
  const audit = async (label, dialog = false, view = page) => {
    for (const theme of ['light', 'dark']) {
      await view.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
      for (const width of [1440, 1024, 390]) {
        await view.setViewportSize({ width, height: 1000 })
        assert.equal(await view.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, label + ': page overflow')
        const target = dialog ? view.getByRole('dialog') : view.locator('main').last()
        assert.equal(await target.evaluate(node => node.scrollWidth > node.clientWidth + 1), false, label + ': content overflow')
        const result = await new AxeBuilder({ page: view }).include(dialog ? 'dialog[open]' : 'main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
        assert.deepEqual(result.violations.map(row => ({ id: row.id, nodes: row.nodes.map(node => node.target) })), [], label + ': accessibility')
        scenes++
      }
    }
    await view.setViewportSize({ width: 1440, height: 1000 })
  }
  await expect(root.getByText('净利润', { exact: true }).first()).toBeVisible()
  await root.getByRole('button', { name: /^(编辑公式|编辑项目 净利润)$/ }).filter({ visible: true }).last().click()
  const editor = page.getByRole('dialog')
  await editor.getByRole('textbox', { name: /项目名称/ }).fill('净利润新名称')
  await editor.getByRole('checkbox', { name: '已复核本次报表定义变更', exact: true }).check()
  await editor.getByRole('button', { name: /^(保存修改|保存项目)$/ }).click()
  await expect(editor).toHaveCount(0)
  const saved = await page.evaluate(() => window.__formulaItems.find(row => row.id === 'total'))
  assert.equal(saved.item_name, '净利润新名称')
  assert.equal(saved.formula, null, 'renaming an automatic total must preserve the native null-formula aggregation')
  assert.equal(saved.is_total, 1)
  await audit('formula register')
  await visibleButton('查看项目 净利润新名称').click()
  await expect(editor.locator('input,select,textarea')).toHaveCount(0)
  await expect(editor.getByRole('heading', { name: '无科目公式', exact: true })).toBeVisible()
  await audit('readonly automatic total', true)
  await page.screenshot({ path: 'output/playwright/formula-total-dark.png', fullPage: true })
  await editor.getByRole('button', { name: '关闭窗口' }).click()
  const exportResult = page.waitForEvent('download'); await root.getByRole('button', { name: '导出Excel', exact: true }).click()
  const exportFile = 'output/playwright/report-formulas.xlsx'; await (await exportResult).saveAs(exportFile)
  const sheet = (await readXlsxFile(exportFile))[0].data, headerIndex = sheet.findIndex(row => row[0] === '模板名称')
  assert.ok(headerIndex >= 0); assert.equal(sheet[headerIndex + 1][6], 1); assert.equal(sheet[headerIndex + 1][7], 1); assert.equal(sheet[headerIndex + 2][12], null); xlsxDownloads++

  await visibleButton('编辑项目 营业收入').click()
  await editor.getByRole('textbox', { name: '取数公式', exact: true }).fill('unknown:6001')
  await editor.getByRole('checkbox', { name: '已复核本次报表定义变更', exact: true }).check()
  await editor.getByRole('button', { name: '保存项目', exact: true }).click(); await expect(editor.getByRole('alert')).toContainText('公式')
  await editor.getByRole('textbox', { name: '取数公式', exact: true }).fill('6001')
  await editor.getByRole('combobox', { name: '取数类型', exact: true }).selectOption('debit')
  const account = editor.getByRole('combobox', { name: '插入公式科目', exact: true })
  await account.fill('库存现金'); await account.press('Enter')
  await editor.getByRole('button', { name: '插入取数项', exact: true }).click()
  await expect(editor.getByRole('textbox', { name: '取数公式', exact: true })).toHaveValue('6001+debit:1001')
  await audit('formula editor and subject builder', true)
  await page.setViewportSize({ width: 390, height: 1000 }); await editor.evaluate(node => node.scrollTop = 0); await page.screenshot({ path: 'output/playwright/formula-editor-mobile.png', fullPage: true }); await page.setViewportSize({ width: 1440, height: 1000 })
  await flag('__formulaWriteFail', true); await editor.getByRole('button', { name: '保存项目', exact: true }).click()
  await expect(editor.getByRole('alert')).toContainText('模拟项目保存失败')
  await expect(editor.getByRole('textbox', { name: '取数公式', exact: true })).toHaveValue('6001+debit:1001')
  await audit('failed formula form', true)
  await flag('__formulaWriteFail', false); await editor.getByRole('button', { name: '保存项目', exact: true }).click(); await expect(editor).toHaveCount(0)
  assert.equal(await page.evaluate(() => window.__formulaItems.find(row => row.id === 'revenue').formula), '6001+debit:1001')

  await visibleButton('编辑项目 营业收入').click(); await page.evaluate(() => window.__formulaItems.find(row => row.id === 'revenue').item_name = '外部已修改')
  await editor.getByRole('textbox', { name: '项目名称', exact: true }).fill('旧表单覆盖')
  await editor.getByRole('checkbox', { name: '已复核本次报表定义变更', exact: true }).check(); await editor.getByRole('button', { name: '保存项目', exact: true }).click()
  await expect(editor.getByRole('alert')).toContainText('变化'); await editor.getByRole('button', { name: '取消', exact: true }).click(); await root.getByRole('button', { name: '刷新公式', exact: true }).click()
  await visibleButton('编辑项目 外部已修改').click(); await editor.getByRole('textbox', { name: '项目名称', exact: true }).fill('回读异常的保存')
  await editor.getByRole('checkbox', { name: '已复核本次报表定义变更', exact: true }).check(); await flag('__formulaReplyMismatch', true); await editor.getByRole('button', { name: '保存项目', exact: true }).click()
  await expect(editor.getByRole('alert')).toContainText('回读不一致'); await flag('__formulaReplyMismatch', false); await editor.getByRole('button', { name: '保存项目', exact: true }).click()
  await expect(editor.getByRole('alert')).toContainText('变化'); await editor.getByRole('button', { name: '取消', exact: true }).click(); await root.getByRole('button', { name: '刷新公式', exact: true }).click()
  await visibleButton('删除项目 回读异常的保存').click(); await editor.getByRole('checkbox', { name: '已复核本次报表定义变更', exact: true }).check()
  await flag('__formulaWriteFail', true); await editor.getByRole('button', { name: '确认删除', exact: true }).click(); await expect(editor.getByRole('alert')).toContainText('引用')
  await flag('__formulaWriteFail', false); await editor.getByRole('button', { name: '确认删除', exact: true }).click(); await expect(editor).toHaveCount(0)
  await root.getByRole('button', { name: '规则与日志', exact: true }).click()
  await expect(editor.getByText('最近50条记录', { exact: true })).toBeVisible()
  await editor.getByRole('button', { name: '查看变更前后', exact: true }).first().click()
  await expect(editor.getByRole('heading', { name: '变更前后', exact: true })).toBeVisible()
  await expect(editor.getByText('无此定义', { exact: true })).toBeVisible()
  await audit('deleted definition history', true)
  await page.screenshot({ path: 'output/playwright/formula-deleted-history-dark.png', fullPage: true })
  await editor.getByRole('button', { name: '关闭窗口' }).click()
  await flag('__formulaLogsFail', true); await root.getByRole('button', { name: '规则与日志', exact: true }).click()
  await expect(editor.getByRole('alert')).toContainText('日志读取失败')
  await audit('history read failure', true)
  await editor.getByRole('button', { name: '关闭窗口' }).click(); await flag('__formulaLogsFail', false)
  await root.getByRole('button', { name: '规则与日志', exact: true }).click()
  await expect(editor.getByRole('button', { name: '查看变更前后', exact: true }).first()).toBeVisible()
  await editor.getByRole('button', { name: '关闭窗口' }).click()

  await root.getByRole('combobox', { name: '报表模板', exact: true }).selectOption('sys-balance_sheet')
  await expect(root.getByRole('button', { name: '新增项目', exact: true })).toBeDisabled()
  await visibleButton('查看项目 原标准取数项目').click(); await expect(editor.locator('input,select,textarea')).toHaveCount(0); await editor.getByRole('button', { name: '关闭窗口' }).click()
  await root.getByRole('button', { name: '复制为账套模板', exact: true }).click(); await editor.getByRole('checkbox', { name: '已复核本次报表定义变更', exact: true }).check()
  await audit('clone confirmation', true)
  await flag('__formulaWriteFail', true); await editor.getByRole('button', { name: '确认复制', exact: true }).click(); await expect(editor.getByRole('alert')).toContainText('复制失败')
  await flag('__formulaWriteFail', false); await editor.getByRole('button', { name: '确认复制', exact: true }).click(); await expect(editor).toHaveCount(0)
  await expect(root.getByRole('combobox', { name: '报表模板', exact: true })).toHaveValue('copy-sys-balance_sheet')
  const cloned = await page.evaluate(() => window.__formulaTemplates.find(row => row.id === 'copy-sys-balance_sheet'))
  assert.equal(cloned.is_system, 0); assert.equal(cloned.is_statutory, 0); assert.equal(cloned.form_code, null)
  await root.getByRole('combobox', { name: '报表模板', exact: true }).selectOption('sys-balance_sheet')
  await root.getByRole('button', { name: '打开账套模板', exact: true }).click(); await expect(root.getByRole('combobox', { name: '报表模板', exact: true })).toHaveValue('copy-sys-balance_sheet')
  await root.getByRole('combobox', { name: '报表模板', exact: true }).selectOption('custom-income')
  await flag('__formulaReadFail', true); await root.getByRole('button', { name: '刷新公式', exact: true }).click(); await expect(root.getByRole('alert')).toContainText('读取失败')
  await expect(root.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled(); await expect(root.getByText('净利润新名称', { exact: true })).toHaveCount(0)
  await flag('__formulaReadFail', false); await flag('__formulaWrongSystem', true); await root.getByRole('button', { name: '刷新公式', exact: true }).click(); await expect(root.getByRole('alert')).toContainText('准则')
  await flag('__formulaWrongSystem', false); await root.getByRole('button', { name: '刷新公式', exact: true }).click(); await expect(visibleButton('编辑项目 净利润新名称')).toBeVisible()
  await flag('__formulaDelayRead', true); await root.getByRole('button', { name: '刷新公式', exact: true }).click(); await page.waitForFunction(() => typeof window.__formulaReleaseRead === 'function')
  await selectCompany('company-b'); await expect(root.getByText(/隔离报表账套乙/)).toBeVisible()
  await selectCompany(data.company.id); await expect(visibleButton('编辑项目 净利润新名称')).toBeVisible()
  await page.evaluate(() => window.__formulaReleaseRead()); await page.waitForFunction(() => window.__formulaCompleted.includes('old-read'))
  await expect(root.getByText('迟到旧项目', { exact: true })).toHaveCount(0)
  await visibleButton('编辑项目 净利润新名称').click(); await editor.getByRole('textbox', { name: '项目名称', exact: true }).fill('迟到保存的总计')
  await editor.getByRole('checkbox', { name: '已复核本次报表定义变更', exact: true }).check(); await flag('__formulaDelayWrite', true); await editor.getByRole('button', { name: '保存项目', exact: true }).click(); await page.waitForFunction(() => typeof window.__formulaReleaseWrite === 'function')
  await selectCompany('company-b'); await expect(editor).toHaveCount(0); await selectCompany(data.company.id); await expect(visibleButton('编辑项目 净利润新名称')).toBeVisible()
  await root.getByRole('button', { name: '新增项目', exact: true }).click(); await editor.getByRole('textbox', { name: '项目名称', exact: true }).fill('新范围未保存输入')
  await page.evaluate(() => window.__formulaReleaseWrite()); await page.waitForFunction(() => window.__formulaCompleted.includes('old-write'))
  await expect(editor.getByRole('textbox', { name: '项目名称', exact: true })).toHaveValue('新范围未保存输入'); await editor.getByRole('button', { name: '取消', exact: true }).click(); await root.getByRole('button', { name: '刷新公式', exact: true }).click()
  await expect(visibleButton('编辑项目 迟到保存的总计')).toBeVisible()
  await root.getByRole('button', { name: '新增项目', exact: true }).click()
  await editor.getByRole('textbox', { name: '项目名称', exact: true }).fill('新增子项目'); await editor.getByRole('textbox', { name: '项目编码', exact: true }).fill('ISNEW')
  await editor.getByRole('combobox', { name: '上级项目', exact: true }).selectOption('total')
  await expect(editor.getByRole('spinbutton', { name: '项目层级', exact: true })).toHaveValue('2')
  await editor.getByRole('textbox', { name: '取数公式', exact: true }).fill('debit:6001'); await editor.getByRole('spinbutton', { name: '排序', exact: true }).fill('50')
  await editor.getByRole('textbox', { name: '行次', exact: true }).fill('003'); await editor.getByRole('checkbox', { name: '已复核本次报表定义变更', exact: true }).check(); await editor.getByRole('button', { name: '保存项目', exact: true }).click(); await expect(editor).toHaveCount(0)
  const child = await page.evaluate(() => window.__formulaItems.find(row => row.item_code === 'ISNEW'))
  assert.equal(child.parent_id, 'total'); assert.equal(child.item_level, 2); assert.equal(child.line_number, '003')
  await visibleButton('编辑项目 新增子项目').click(); await editor.getByRole('checkbox', { name: '启用项目', exact: true }).uncheck(); await editor.getByRole('checkbox', { name: '已复核本次报表定义变更', exact: true }).check(); await editor.getByRole('button', { name: '保存项目', exact: true }).click(); await expect(editor).toHaveCount(0)
  assert.equal(await page.evaluate(() => window.__formulaItems.find(row => row.item_code === 'ISNEW').is_enabled), 0)

  const previewContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await previewContext.addInitScript(initialize, { ...data, preview: true })
  const previewPage = await previewContext.newPage(); previewPage.setDefaultTimeout(8000); previewPage.on('pageerror', error => { errors.push(error.message); console.error(error) })
  await previewPage.route('**/__formula-test', route => route.fulfill({ contentType: 'text/html', body: bootstrap })); await previewPage.goto(baseUrl + '/__formula-test')
  const previewRoot = previewPage.locator('main').last(), previewEditor = previewPage.getByRole('dialog')
  const foreign = await previewPage.evaluate(() => JSON.parse(localStorage.getItem('accounting-preview-report-formulas-v1')).find(row => row.id === 'foreign'))
  await previewRoot.getByRole('button', { name: '编辑项目 净利润', exact: true }).filter({ visible: true }).click()
  await previewEditor.getByRole('textbox', { name: '项目名称', exact: true }).fill('预览自动汇总改名'); await previewEditor.getByRole('checkbox', { name: '已复核本次报表定义变更', exact: true }).check()
  await previewPage.evaluate(() => { const original = Storage.prototype.setItem; window.__restoreFormulaStorage = () => Storage.prototype.setItem = original; Storage.prototype.setItem = function(key, value) { if (key === 'accounting-preview-report-formulas-v1') throw new Error('QuotaExceeded'); return original.call(this, key, value) } })
  await previewEditor.getByRole('button', { name: '保存项目', exact: true }).click(); await expect(previewEditor.getByRole('alert')).toContainText('QuotaExceeded')
  await audit('preview storage failure', true, previewPage)
  await previewPage.evaluate(() => window.__restoreFormulaStorage()); await previewEditor.getByRole('button', { name: '保存项目', exact: true }).click(); await expect(previewEditor).toHaveCount(0)
  const stored = await previewPage.evaluate(() => JSON.parse(localStorage.getItem('accounting-preview-report-formulas-v1')))
  assert.deepEqual(stored.find(row => row.id === 'foreign'), foreign); assert.equal(stored.find(row => row.id === 'total').formula, null); assert.equal(stored.find(row => row.id === 'total').extra, '保留扩展信息'); assert.equal('expected_item' in stored.find(row => row.id === 'total'), false)
  await previewPage.reload(); await expect(previewRoot.getByRole('button', { name: '查看项目 预览自动汇总改名', exact: true }).filter({ visible: true })).toBeVisible()
  await previewRoot.getByRole('combobox', { name: '报表模板', exact: true }).selectOption('sys-balance_sheet')
  await previewRoot.getByRole('button', { name: '复制为账套模板', exact: true }).click()
  await previewEditor.getByRole('checkbox', { name: '已复核本次报表定义变更', exact: true }).check()
  const originalCloneStorage = await previewPage.evaluate(() => ({ headers: localStorage.getItem('accounting-preview-report-templates-v1'), items: localStorage.getItem('accounting-preview-report-formulas-v1') }))
  await previewPage.evaluate(() => { const original = Storage.prototype.setItem; window.__restoreFormulaStorage = () => Storage.prototype.setItem = original; Storage.prototype.setItem = function(key, value) { if (key === 'accounting-preview-report-formulas-v1') throw new Error('QuotaExceeded'); return original.call(this, key, value) } })
  await previewEditor.getByRole('button', { name: '确认复制', exact: true }).click(); await expect(previewEditor.getByRole('alert')).toContainText('QuotaExceeded')
  assert.deepEqual(await previewPage.evaluate(() => ({ headers: localStorage.getItem('accounting-preview-report-templates-v1'), items: localStorage.getItem('accounting-preview-report-formulas-v1') })), originalCloneStorage)
  await audit('preview two-key clone rollback', true, previewPage)
  await previewPage.evaluate(() => window.__restoreFormulaStorage()); await previewEditor.getByRole('button', { name: '确认复制', exact: true }).click(); await expect(previewEditor).toHaveCount(0)
  const previewCopy = await previewPage.evaluate(() => { const headers = JSON.parse(localStorage.getItem('accounting-preview-report-templates-v1')); const header = headers.find(row => row.company_id && row.report_type === 'balance_sheet'); return { header, rows: JSON.parse(localStorage.getItem('accounting-preview-report-formulas-v1')).filter(row => row.template_id === header.id) } })
  assert.equal(previewCopy.header.is_statutory, 0); assert.equal(previewCopy.header.form_code, null); assert.equal(previewCopy.rows.length, 1); assert.equal(previewCopy.rows[0].extra, '保留扩展信息')
  await previewPage.reload(); await expect(previewRoot.getByRole('combobox', { name: '报表模板', exact: true })).toBeEnabled()
  await previewRoot.getByRole('combobox', { name: '报表模板', exact: true }).selectOption(previewCopy.header.id)
  await expect(previewRoot.getByRole('button', { name: '查看项目 原标准取数项目', exact: true }).filter({ visible: true })).toBeVisible()
  await previewPage.evaluate(() => localStorage.setItem('accounting-preview-report-formulas-v1', '{broken'))
  await previewRoot.getByRole('button', { name: '刷新公式', exact: true }).click(); await expect(previewRoot.getByRole('alert')).toContainText('损坏')
  await expect(previewRoot.getByRole('button', { name: '新增项目', exact: true })).toBeDisabled(); assert.equal(await previewPage.evaluate(() => localStorage.getItem('accounting-preview-report-formulas-v1')), '{broken')
  await previewContext.close()
  for (const system of ['small_enterprise', 'non_profit', 'cooperative']) {
    const otherContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); await otherContext.addInitScript(initialize, accountingLayoutData(system))
    const otherPage = await otherContext.newPage(); otherPage.on('pageerror', error => { errors.push(error.message); console.error(error) }); await otherPage.route('**/__formula-test', route => route.fulfill({ contentType: 'text/html', body: bootstrap })); await otherPage.goto(baseUrl + '/__formula-test')
    await expect(otherPage.locator('main').last().getByText('净利润', { exact: true }).first()).toBeVisible(); await audit('accounting standard ' + system, false, otherPage); await otherContext.close()
  }
  assert.deepEqual(errors, []); assert.deepEqual(await page.evaluate(() => window.__formulaUnexpected), [])
  console.log(JSON.stringify({ result: 'passed', scenes, xlsxDownloads, automaticTotalPreserved: true, strictSyntaxAndReferences: true, logsAndConflicts: true, scopeIsolation: true, fourAccountingSystems: true, realDatabaseWrites: false }))
  await context.close()
} finally { await browser.close(); await stopProcessTree(server) }
