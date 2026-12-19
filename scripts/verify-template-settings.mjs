import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'

const baseUrl = process.env.TEMPLATE_SETTINGS_TEST_URL || 'http://127.0.0.1:1457'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl)
  server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let i = 0; i < 100; i++) { try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch {} await new Promise(resolve => setTimeout(resolve, 200)) }
  if (!ready) { await stopProcessTree(server); throw new Error('Template settings server did not start') }
}
const browser = await chromium.launch({ headless: true })
fs.mkdirSync('output/playwright', { recursive: true })
try {
  const data = accountingLayoutData()
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true })
  const initialize = data => {
    sessionStorage.setItem('auth_token', crypto.randomUUID())
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    window.__templateCalls = []; window.__templateUnexpected = []; window.__templateCompleted = []
    const entries = [
      { account_code: 'LEAF', account_name: '应收旧称', direction: 'debit', amount: 20.25, summary: '首行原摘要', auxiliary_type: 'customers', auxiliary_id: 'customer', auxiliary_items: [{ auxiliary_category_id: 'customers', auxiliary_item_id: 'customer' }], doc_number: '原回单-1', quantity: 2, unit_price: 10.125, unit: '件', currency_id: 'usd', exchange_rate: 7.25, original_amount: 2.793103, future_metadata: { keep: '保留未知原字段' } },
      { account_code: 'BANK', account_name: '银行存款', direction: 'debit', amount: -0.29, summary: '红字借方', auxiliary_type: null, auxiliary_id: null },
      { account_code: 'REV', account_name: '业务收入', direction: 'credit', amount: 20.25, summary: '首条贷方', auxiliary_type: null, auxiliary_id: null },
      { account_code: 'BANK', account_name: '银行存款', direction: 'credit', amount: -0.29, summary: '红字贷方', auxiliary_type: null, auxiliary_id: null },
      { account_code: 'LEAF', account_name: '应收旧称', direction: 'debit', amount: null, summary: '待填借方', auxiliary_type: null, auxiliary_id: null },
      { account_code: 'REV', account_name: '业务收入', direction: 'credit', amount: null, summary: '待填贷方', auxiliary_type: null, auxiliary_id: null },
    ]
    if (data.preview) {
      localStorage.setItem('accounting-preview-companies-v1', JSON.stringify([data.company]))
      localStorage.setItem('accounting-preview-periods-v1', JSON.stringify([data.period]))
      for (const entry of entries) {
        entry.account_code = ({ LEAF: '1122', BANK: '1002', REV: '5001' })[entry.account_code]
        if (entry.auxiliary_type) {
          entry.auxiliary_type = data.company.id + ':aux-category:customer'
          entry.auxiliary_id = data.company.id + ':aux-item:customer-C001'
          entry.auxiliary_items = [{ auxiliary_category_id: entry.auxiliary_type, auxiliary_item_id: entry.auxiliary_id }]
        }
        delete entry.currency_id; delete entry.exchange_rate; delete entry.original_amount
      }
    }
    window.__templateOriginal = structuredClone(entries)
    window.__templateRecord = { id: 'six-lines', company_id: data.company.id, type_id: 'type', name: '六行原模板', entries_json: JSON.stringify(entries) }
    window.__templateDigests = [{ id: 'digest', company_id: data.company.id, content: '收到客户货款' }]
    window.__templateTypes = [{ id: 'type', company_id: data.company.id, name: '原分类', sort_order: 10 }]
    const projected = rows => rows.map(({ future_metadata, ...row }) => row)
    if (data.preview) {
      localStorage.setItem('accounting-preview-voucher-template-types-v1', JSON.stringify(window.__templateTypes))
      localStorage.setItem('accounting-preview-voucher-templates-v1', JSON.stringify([{ template: window.__templateRecord, entries }, { template: { ...window.__templateRecord, id: 'foreign', company_id: 'company-b' }, entries, untouched_metadata: '保留其他账套' }]))
      localStorage.setItem('accounting-preview-common-digests-v1', JSON.stringify(window.__templateDigests))
    }
    if (!data.preview) window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__templateCalls.push({ command, args })
      if (command === 'get_trial_balance') return { items: [], total_opening_debit: 0, total_opening_credit: 0, total_period_debit: 0, total_period_credit: 0, total_cumulative_debit: 0, total_cumulative_credit: 0, total_closing_debit: 0, total_closing_credit: 0, is_balanced: true }
      if (command === 'get_companies') return [data.company, { ...data.company, id: 'company-b', name: '隔离账套乙' }]
      if (['get_accounting_periods', 'ensure_periods'].includes(command)) return [{ ...data.period, company_id: args.companyId, id: args.companyId === 'company-b' ? 'period-b' : data.period.id }]
      if (command === 'get_common_digests') { if (window.__templateReadFail) throw new Error('模拟读取失败'); return structuredClone(window.__templateDigests.filter(row => row.company_id === args.companyId)) }
      if (command === 'get_voucher_template_types') { if (window.__templateReadFail) throw new Error('模拟读取失败'); return structuredClone(window.__templateTypes.filter(row => row.company_id === args.companyId)) }
      if (command === 'get_voucher_templates') {
        const rows = window.__templateRecord ? [{ template: structuredClone(window.__templateRecord), entries: projected(JSON.parse(window.__templateRecord.entries_json)) }] : []
        if (window.__templateDelayRead) { window.__templateDelayRead = false; if (rows[0]) rows[0].template.name = '迟到旧模板'; await new Promise(resolve => window.__templateReleaseRead = resolve); window.__templateCompleted.push('old-read') }
        return window.__templateForeign ? rows.map(row => ({ ...row, template: { ...row.template, company_id: 'foreign' } })) : rows
      }
      if (command === 'get_account_codes') return [['ROOT', '往来根科目', null, 0], ['LEAF', '应收新称', 'ROOT', 1], ['BANK', '银行存款', null, 1], ['REV', '业务收入', null, 1]].map(([code, name, parent_code, is_detail]) => ({ company_id: data.company.id, code, name, parent_code, is_detail, is_enabled: 1, account_type: code === 'REV' ? 'income' : 'asset', normal_balance: code === 'REV' ? 'credit' : 'debit', level: parent_code ? 2 : 1, has_quantity: code === 'LEAF' ? 1 : 0, default_unit: code === 'LEAF' ? '件' : null, has_auxiliary: code === 'LEAF' ? 1 : 0 }))
      if (command === 'get_auxiliary_categories') return [{ id: 'customers', company_id: data.company.id, code: 'CUSTOMER', name: '客户', is_system: 0, sort_order: 1 }]
      if (command === 'get_all_auxiliary_items') return [{ id: 'customer', company_id: data.company.id, category_id: 'customers', code: 'C1', name: '项目甲', is_enabled: 1, remarks: null }]
      if (command === 'get_account_auxiliary_links') return args.accountCode === 'LEAF' ? [{ id: 'link', company_id: data.company.id, account_code: 'LEAF', auxiliary_category_id: 'customers', is_required: 0 }] : []
      if (command === 'get_currencies') return [{ id: 'usd', company_id: data.company.id, code: 'USD', name: '美元', exchange_rate: 7.2, is_base: 0 }]
      if (command === 'get_operation_audit_logs') return []
      if (['create_voucher_template', 'update_voucher_template'].includes(command)) {
        if (window.__templateWriteFail) throw new Error('模拟保存失败')
        if (window.__templateDelayWrite) { window.__templateDelayWrite = false; await new Promise(resolve => window.__templateReleaseWrite = resolve); window.__templateCompleted.push('old-write') }
        if (command === 'update_voucher_template' && JSON.stringify(args.expectedTemplate) !== JSON.stringify(window.__templateRecord)) throw new Error('模板快照已变化')
        window.__templateRecord = { id: args.id || 'created-template', company_id: args.input.company_id, type_id: args.input.type_id, name: args.input.name, entries_json: args.input.entries_json }
        return window.__templateReplyMismatch ? { ...window.__templateRecord, name: '错误回读' } : structuredClone(window.__templateRecord)
      }
      if (command === 'delete_voucher_template') { if (window.__templateWriteFail) throw new Error('模板仍被匹配规则引用'); window.__templateRecord = null; return null }
      if (command === 'create_voucher_template_type') { const row = { id: crypto.randomUUID(), company_id: args.input.company_id, name: args.input.name, sort_order: args.input.sort_order }; window.__templateTypes.push(row); return row }
      if (['create_common_digest', 'update_common_digest'].includes(command)) { if (window.__templateWriteFail) throw new Error('模拟摘要保存失败'); const row = { id: args.id || crypto.randomUUID(), ...args.input }; window.__templateDigests = window.__templateDigests.filter(row => row.id !== args.id); window.__templateDigests.push(row); return row }
      if (command === 'delete_common_digest') { window.__templateDigests = window.__templateDigests.filter(row => row.id !== args.id); return null }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') return { ...args.input, id: 'export', operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:'2026-11-30T00:00:00Z', expires_at: null }
      window.__templateUnexpected.push(command); throw new Error('Unexpected template IPC: ' + command)
    } }
  }
  await context.addInitScript(initialize, data)
  const page = await context.newPage(); page.setDefaultTimeout(8000)
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  await page.route('**/__template-test', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">import {injectIntoGlobalHook} from "/@react-refresh";injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;const {useAuthStore}=await import("/src/stores/authStore.ts");useAuthStore.setState({isAuthenticated:true,user:{id:"template-actor",username:"ui-reviewer",realName:"隔离验收员",role:"admin",roleId:null,permissions:[]}});history.replaceState(null,"","/settings/voucher-templates");await import("/src/main.tsx");</script></body></html>' }))
  await page.goto(baseUrl + '/__template-test')
  const root = page.locator('main').last()
  const navigate = path => page.evaluate(path => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')) }, path)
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
  await expect(root.getByText('六行原模板', { exact: true }).first()).toBeVisible()
  await page.screenshot({ path: 'output/playwright/templates-before.png', fullPage: true })
  await root.getByRole('button', { name: /^(编辑|编辑模板 .*)$/ }).first().click()
  const editor = page.getByRole('dialog')
  await editor.getByRole('textbox', { name: /模板名称/ }).fill('仅改模板名称')
  await editor.getByRole('button', { name: /^(保存修改|保存模板)$/ }).click()
  await expect(editor).toHaveCount(0)
  const saved = await page.evaluate(() => JSON.parse(window.__templateRecord.entries_json))
  const original = await page.evaluate(() => window.__templateOriginal)
  assert.equal(saved.length, 6, 'renaming a template must not collapse its entries to one debit and one credit')
  assert.deepEqual(saved, original, 'metadata-only editing must retain every original accounting dimension and unknown field')
  await audit('template directory')
  await root.getByRole('button', { name: '查看模板 仅改模板名称', exact: true }).click()
  const detail = page.getByRole('dialog')
  await expect(detail.locator('input,select,textarea')).toHaveCount(0)
  await expect(detail.getByText('保留未知原字段', { exact: false })).toBeVisible()
  await expect(detail.getByText('USD / 7.25', { exact: true })).toBeVisible()
  await expect(detail.getByText('借 -0.29', { exact: true })).toBeVisible()
  await audit('complete readonly template', true)
  await page.screenshot({ path: 'output/playwright/template-complete-dark.png', fullPage: true })
  await detail.getByRole('button', { name: '关闭窗口' }).click()

  const exportResult = page.waitForEvent('download')
  await root.getByRole('button', { name: '导出Excel', exact: true }).click()
  const download = await exportResult, file = 'output/playwright/template-complete.xlsx'
  await download.saveAs(file)
  const sheet = (await readXlsxFile(file))[0].data, headerIndex = sheet.findIndex(row => row[0] === '模板名称')
  assert.ok(headerIndex >= 0)
  const exported = sheet.slice(headerIndex + 1, headerIndex + 7)
  assert.deepEqual(exported.map(row => row[2]), [1, 2, 3, 4, 5, 6])
  assert.equal(exported[1][7], -.29); assert.equal(exported[4][7], null); assert.equal(exported[0][11], 10.125); assert.equal(exported[0][14], 7.25)
  assert.equal(exported[0][16], 2.793103)
  xlsxDownloads++
  await root.getByRole('button', { name: '编辑模板 仅改模板名称', exact: true }).click()
  await expect(editor.getByRole('button', { name: '保存模板', exact: true })).toBeEnabled()
  assert.equal(await editor.getByRole('combobox', { name: /会计科目$/ }).count(), 6)
  const account = editor.getByRole('combobox', { name: '分录 1 会计科目', exact: true })
  await account.fill('未选关键词')
  await expect(account).toHaveAttribute('aria-invalid', 'true')
  assert.equal(await account.evaluate(node => node.checkValidity()), false)
  await account.press('Escape')
  await editor.getByRole('button', { name: '下移分录 2', exact: true }).click()
  await expect(editor.getByRole('textbox', { name: '分录 3 摘要', exact: true })).toHaveValue('红字借方')
  await editor.getByRole('button', { name: '上移分录 3', exact: true }).click()
  await editor.getByRole('button', { name: '新增分录', exact: true }).click()
  await expect(editor.getByRole('combobox', { name: /会计科目$/ })).toHaveCount(7)
  await editor.getByRole('button', { name: '删除分录 7', exact: true }).click()
  await editor.getByRole('button', { name: /辅助与数量外币/ }).first().click()
  await expect(editor.getByRole('spinbutton', { name: '分录 1 汇率', exact: true })).toHaveValue('7.25')
  await expect(editor.getByRole('spinbutton', { name: '分录 1 原币金额', exact: true })).toHaveValue('2.793103')
  await audit('complete template editor', true)
  await page.setViewportSize({ width: 390, height: 1000 }); await editor.evaluate(node => node.scrollTop = 0); await page.screenshot({ path: 'output/playwright/template-editor-mobile.png', fullPage: true }); await page.setViewportSize({ width: 1440, height: 1000 })
  await editor.getByRole('spinbutton', { name: '分录 2 固定金额', exact: true }).fill('0')
  await editor.getByRole('button', { name: '保存模板', exact: true }).click()
  await expect(editor.getByRole('alert')).toContainText('固定金额')
  await editor.getByRole('spinbutton', { name: '分录 2 固定金额', exact: true }).fill('-0.29')
  await editor.getByRole('textbox', { name: '模板名称', exact: true }).fill('失败后保留输入')
  await flag('__templateWriteFail', true)
  await editor.getByRole('button', { name: '保存模板', exact: true }).click()
  await expect(editor.getByRole('alert')).toContainText('模拟保存失败')
  await expect(editor.getByRole('textbox', { name: '模板名称', exact: true })).toHaveValue('失败后保留输入')
  await audit('failed template form', true)
  await flag('__templateWriteFail', false)
  await editor.getByRole('button', { name: '保存模板', exact: true }).click()
  await expect(editor).toHaveCount(0)
  assert.deepEqual(await page.evaluate(() => JSON.parse(window.__templateRecord.entries_json)), original)

  await root.getByRole('button', { name: '编辑模板 失败后保留输入', exact: true }).click()
  await page.evaluate(() => window.__templateRecord.name = '其他窗口修改')
  await editor.getByRole('textbox', { name: '模板名称', exact: true }).fill('旧窗口覆盖')
  await editor.getByRole('button', { name: '保存模板', exact: true }).click()
  await expect(editor.getByRole('alert')).toContainText('变化')
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await root.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(root.getByText('其他窗口修改', { exact: true })).toBeVisible()
  await flag('__templateReadFail', true); await root.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(root.getByRole('alert')).toContainText('模拟读取失败')
  await expect(root.getByRole('button', { name: '新增模板', exact: true })).toBeDisabled()
  await expect(root.getByText('其他窗口修改', { exact: true })).toHaveCount(0)
  await flag('__templateReadFail', false); await flag('__templateForeign', true); await root.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(root.getByRole('alert')).toContainText('账套')
  await flag('__templateForeign', false); await root.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(root.getByText('其他窗口修改', { exact: true })).toBeVisible()
  await flag('__templateDelayRead', true); await root.getByRole('button', { name: '刷新', exact: true }).click()
  await page.waitForFunction(() => typeof window.__templateReleaseRead === 'function')
  await selectCompany('company-b'); await expect(root.getByText('暂无分类。', { exact: true })).toBeVisible()
  await selectCompany(data.company.id); await expect(root.getByText('其他窗口修改', { exact: true })).toBeVisible()
  await page.evaluate(() => window.__templateReleaseRead()); await page.waitForFunction(() => window.__templateCompleted.includes('old-read'))
  await expect(root.getByText('迟到旧模板', { exact: true })).toHaveCount(0)

  await root.getByRole('button', { name: '编辑模板 其他窗口修改', exact: true }).click()
  await editor.getByRole('textbox', { name: '模板名称', exact: true }).fill('迟到保存名称')
  await flag('__templateDelayWrite', true); await editor.getByRole('button', { name: '保存模板', exact: true }).click()
  await page.waitForFunction(() => typeof window.__templateReleaseWrite === 'function')
  await selectCompany('company-b'); await expect(editor).toHaveCount(0)
  await selectCompany(data.company.id); await expect(root.getByText('其他窗口修改', { exact: true })).toBeVisible()
  await root.getByRole('button', { name: '新增模板', exact: true }).click()
  await editor.getByRole('textbox', { name: '模板名称', exact: true }).fill('新范围未保存输入')
  await page.evaluate(() => window.__templateReleaseWrite()); await page.waitForFunction(() => window.__templateCompleted.includes('old-write'))
  await expect(editor.getByRole('textbox', { name: '模板名称', exact: true })).toHaveValue('新范围未保存输入')
  await editor.getByRole('button', { name: '取消', exact: true }).click(); await root.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(root.getByText('迟到保存名称', { exact: true })).toBeVisible()
  await root.getByRole('button', { name: '删除模板 迟到保存名称', exact: true }).click()
  await flag('__templateWriteFail', true); await editor.getByRole('button', { name: '确认删除', exact: true }).click()
  await expect(editor.getByRole('alert')).toContainText('引用')
  await flag('__templateWriteFail', false); await editor.getByRole('button', { name: '确认删除', exact: true }).click(); await expect(editor).toHaveCount(0)
  await expect(root.getByText('迟到保存名称', { exact: true })).toHaveCount(0)

  await root.getByRole('button', { name: '新增模板', exact: true }).click()
  await editor.getByRole('textbox', { name: '模板名称', exact: true }).fill('实际多行新模板')
  await expect(editor.getByRole('button', { name: '保存模板', exact: true })).toBeEnabled()
  for (const [index, keyword] of [[1, '应收'], [2, '业务收入']]) {
    const combo = editor.getByRole('combobox', { name: '分录 ' + index + ' 会计科目', exact: true })
    await combo.fill(keyword); await page.getByRole('option', { name: index === 1 ? /LEAF 应收新称/ : /REV 业务收入/ }).click()
    await editor.getByRole('textbox', { name: '分录 ' + index + ' 摘要', exact: true }).fill('新模板独立摘要 ' + index)
  }
  await editor.getByRole('button', { name: '保存模板', exact: true }).click(); await expect(editor).toHaveCount(0)
  await expect(root.getByText('实际多行新模板', { exact: true })).toBeVisible()
  await root.getByRole('button', { name: '编辑模板 实际多行新模板', exact: true }).click()
  await editor.getByRole('textbox', { name: '模板名称', exact: true }).fill('回读异常的保存')
  await flag('__templateReplyMismatch', true); await editor.getByRole('button', { name: '保存模板', exact: true }).click()
  await expect(editor.getByRole('alert')).toContainText('回读不一致')
  await flag('__templateReplyMismatch', false); await editor.getByRole('button', { name: '保存模板', exact: true }).click()
  await expect(editor.getByRole('alert')).toContainText('变化')
  await editor.getByRole('button', { name: '取消', exact: true }).click()

  await page.evaluate(async companyId => {
    const { useTemplateStore } = await import('/src/stores/templateStore.ts')
    await useTemplateStore.getState().fetchTemplateWorkspace(companyId)
    window.__templateDelayRead = true
    delete window.__templateReleaseRead
    window.__templateStoreOldRead = useTemplateStore.getState().fetchTemplateWorkspace(companyId)
  }, data.company.id)
  await page.waitForFunction(() => typeof window.__templateReleaseRead === 'function')
  await page.evaluate(async companyId => {
    const { useTemplateStore } = await import('/src/stores/templateStore.ts')
    await useTemplateStore.getState().fetchTemplateWorkspace('company-b')
    await useTemplateStore.getState().fetchTemplateWorkspace(companyId)
    window.__templateReleaseRead(); await window.__templateStoreOldRead
  }, data.company.id)
  assert.equal(await page.evaluate(async () => (await import('/src/stores/templateStore.ts')).useTemplateStore.getState().voucherTemplates[0].template.name), '回读异常的保存')
  await page.evaluate(async companyId => { const { useTemplateStore } = await import('/src/stores/templateStore.ts'); window.__templateReadFail = true; await useTemplateStore.getState().fetchTemplateWorkspace(companyId) }, data.company.id)
  assert.deepEqual(await page.evaluate(async () => { const s = (await import('/src/stores/templateStore.ts')).useTemplateStore.getState(); return [s.voucherTemplates.length, s.commonDigests.length, Boolean(s.error)] }), [0, 0, true])
  await flag('__templateReadFail', false)

  await navigate('/settings/common-digests'); await expect(root.getByText('收到客户货款', { exact: true })).toBeVisible()
  await audit('digest catalog')
  await root.getByRole('button', { name: '查看摘要', exact: true }).click(); await expect(editor.locator('input,textarea,select')).toHaveCount(0); await editor.getByRole('button', { name: '关闭窗口' }).click()
  await root.getByRole('button', { name: '编辑摘要', exact: true }).click()
  await editor.getByRole('textbox', { name: '摘要内容', exact: true }).fill('仅摘要文本\n不生成凭证')
  await audit('digest editor', true)
  await editor.getByRole('button', { name: '保存', exact: true }).click(); await expect(editor).toHaveCount(0)
  const digestExport = page.waitForEvent('download'); await root.getByRole('button', { name: '导出Excel', exact: true }).click()
  const digestFile = 'output/playwright/digest-catalog.xlsx'; await (await digestExport).saveAs(digestFile)
  const digestSheet = (await readXlsxFile(digestFile))[0].data; assert.ok(digestSheet.some(row => typeof row[1] === 'number')); xlsxDownloads++
  assert.deepEqual(errors, []); assert.deepEqual(await page.evaluate(() => window.__templateUnexpected), [])

  const previewContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await previewContext.addInitScript(initialize, { ...data, preview: true })
  const previewPage = await previewContext.newPage(); previewPage.on('pageerror', error => errors.push(error.message))
  await previewPage.route('**/__template-test', async route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import {injectIntoGlobalHook} from "/@react-refresh";injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;const {useAuthStore}=await import("/src/stores/authStore.ts");useAuthStore.setState({isAuthenticated:true,user:{id:"template-actor",username:"ui-reviewer",realName:"隔离验收员",role:"admin",roleId:null,permissions:[]}});history.replaceState(null,"","/settings/voucher-templates");await import("/src/main.tsx");</script></body></html>' }))
  await previewPage.goto(baseUrl + '/__template-test')
  const previewRoot = previewPage.locator('main').last(), previewEditor = previewPage.getByRole('dialog')
  await expect(previewRoot.getByText('六行原模板', { exact: true })).toBeVisible()
  const foreign = await previewPage.evaluate(() => JSON.parse(localStorage.getItem('accounting-preview-voucher-templates-v1'))[1])
  await previewRoot.getByRole('button', { name: '编辑模板 六行原模板', exact: true }).click()
  await expect(previewEditor.getByRole('button', { name: '保存模板', exact: true })).toBeEnabled()
  await previewEditor.getByRole('textbox', { name: '模板名称', exact: true }).fill('浏览器完整保存')
  await previewPage.evaluate(() => { const original = Storage.prototype.setItem; window.__restoreTemplateStorage = () => Storage.prototype.setItem = original; Storage.prototype.setItem = function(key, value) { if (key === 'accounting-preview-voucher-templates-v1') throw new Error('QuotaExceeded'); return original.call(this, key, value) } })
  await previewEditor.getByRole('button', { name: '保存模板', exact: true }).click(); await expect(previewEditor.getByRole('alert')).toContainText('QuotaExceeded')
  await audit('preview storage failure', true, previewPage)
  await previewPage.evaluate(() => window.__restoreTemplateStorage())
  await previewEditor.getByRole('button', { name: '保存模板', exact: true }).click(); await expect(previewEditor).toHaveCount(0)
  const stored = await previewPage.evaluate(() => JSON.parse(localStorage.getItem('accounting-preview-voucher-templates-v1')))
  assert.deepEqual(stored[1], foreign); assert.deepEqual(JSON.parse(stored[0].template.entries_json), await previewPage.evaluate(() => window.__templateOriginal))
  await previewPage.evaluate(() => localStorage.setItem('accounting-preview-voucher-templates-v1', '{broken'))
  await previewRoot.getByRole('button', { name: '刷新', exact: true }).click(); await expect(previewRoot.getByRole('alert')).toContainText('损坏')
  await expect(previewRoot.getByRole('button', { name: '新增模板', exact: true })).toBeDisabled()
  assert.equal(await previewPage.evaluate(() => localStorage.getItem('accounting-preview-voucher-templates-v1')), '{broken')
  assert.deepEqual(errors, [])
  await previewContext.close()
  assert.deepEqual(errors, []); assert.deepEqual(await page.evaluate(() => window.__templateUnexpected), [])
  console.log(JSON.stringify({ result: 'passed', scenes, xlsxDownloads, preservesAllEntriesAndDimensions: true, conflictsAndLateRequests: true, strictPreviewPersistence: true, realDatabaseWrites: false }))
  await context.close()
} finally { await browser.close(); await stopProcessTree(server) }
