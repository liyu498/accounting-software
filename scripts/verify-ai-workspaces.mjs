import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
const baseUrl = process.env.AI_WORKSPACE_TEST_URL || 'http://127.0.0.1:1462'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl); server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let i = 0; i < 100; i++) { try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch {} await new Promise(resolve => setTimeout(resolve, 200)) }
  if (!ready) { await stopProcessTree(server); throw new Error('AI workspace server did not start') }
}
const browser = await chromium.launch({ headless: true })
let observedPage
fs.mkdirSync('output/playwright', { recursive: true })
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true })
  const initialize = data => {
    sessionStorage.setItem('auth_token', crypto.randomUUID()); localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    window.__aiCalls = []; window.__aiUnexpected = []; window.__aiLogs = []; window.__aiCompleted = []
    const common = { company_id: data.company.id, company_name: data.company.name, period: '2026-11', source_module: '已登记资料', source_id: 'source-original', source_file: '/isolated/source.pdf', suggestion_no: null, debit_subject: null, credit_subject: null, suggestion_amount: null, generated_voucher_id: null, generated_voucher_number: null, confidence: null, result_summary: '原来源说明', risk_level: 'normal', reviewer: null, created_by: '原登记员', created_at: '2026-11-01', updated_at: '2026-11-01' }
    window.__aiJobs = [{ ...common, id: 'queue', job_type: 'invoice_recognition', status: 'queued' }, { ...common, id: 'recognized', job_type: 'invoice_recognition', status: 'pending_review', confidence: 0.92, result_summary: '实际识别字段' }, { ...common, id: 'proposal', job_type: 'voucher_suggestion', source_file: null, suggestion_no: 'S1', debit_subject: '6602', credit_subject: '1002', suggestion_amount: -0.29, status: 'waiting_confirmation' }]
    window.__aiProviders = [{ id: 'provider', company_id: data.company.id, provider_name: '隔离识别服务', provider_type: 'generic_json', endpoint: 'https://example.com/recognition', model: 'fixture-model', credential_env: 'AI_TEST_CREDENTIAL', timeout_seconds: 30, max_file_bytes: 1048576, is_enabled: 0, created_by: '原登记员', updated_by: '原登记员', created_at: '', updated_at: '' }]
    window.__aiRules = [{ id: 'rule', company_id: data.company.id, rule_scope: 'ai_training', name: '费用资料核对', condition_text: '登记的业务条件', action_text: '人工复核科目与来源', target_account_code: '6602', voucher_template_id: null, source_account_code: null, cash_direction: null, cash_flow_item_code: null, summary_keyword: null, priority: 50, is_enabled: 0, hit_count: 0, created_at: '', updated_at: '' }]
    window.__aiAccounts = [{ company_id: data.company.id, code: '6602', name: '管理费用', is_enabled: 1, is_detail: 1, parent_code: null, account_type: 'expense', normal_balance: 'debit', level: 1, has_auxiliary: 0, has_quantity: 0 }, { company_id: data.company.id, code: '1002', name: '银行存款', is_enabled: 1, is_detail: 1, parent_code: null, account_type: 'asset', normal_balance: 'debit', level: 1, has_auxiliary: 0, has_quantity: 0 }]
    const same = (actual, expected) => actual && expected && Object.keys(expected).every(key => JSON.stringify(actual[key] ?? null) === JSON.stringify(expected[key] ?? null))
    const note = (before, after, action, id, module_name = 'AI自动化') => window.__aiLogs.unshift({ id: crypto.randomUUID(), company_id: data.company.id, module_name, action, object_ref: id, result: 'success', risk_level: 'high', detail: JSON.stringify({ before, after }), operator: '隔离AI复核员', created_at: '2026-12-01 13:00:00' })
    if (data.preview) {
      if (!localStorage.getItem('__aiSeeded')) {
        localStorage.setItem('__aiSeeded', '1'); localStorage.setItem('accounting-preview-companies-v1', JSON.stringify([data.company])); localStorage.setItem('accounting-preview-periods-v1', JSON.stringify([data.period])); localStorage.setItem('accounting-preview-account-code-data-v1', JSON.stringify(window.__aiAccounts))
        localStorage.setItem('accounting-preview-agency-data-v1', JSON.stringify({ automationJobs: window.__aiJobs.map(row => ({ ...row, extra: '保留元数据' })), aiProviderConfigs: window.__aiProviders, contracts: [{ id: 'retain-contract' }], unknown: '保留未知资料' }))
      }
      return
    }
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__aiCalls.push({ command, args })
      if (command === 'get_companies') return [data.company, { ...data.company, id: 'company-b', name: 'AI隔离账套乙' }]
      if (command === 'get_agency_automation_jobs') return structuredClone(window.__aiJobs.filter(row => !args.period || row.period === args.period))
      if (command === 'get_export_jobs') return []
      if (['get_accounting_periods', 'ensure_periods'].includes(command)) return [{ ...data.period, id: args.companyId === 'company-b' ? 'period-b' : data.period.id, company_id: args.companyId, status: window.__aiClosed ? 'closed' : 'open' }]
      if (command === 'get_account_codes') return window.__aiAccounts.map(row => ({ ...row, company_id: args.companyId }))
      if (command === 'get_automation_jobs') {
        if (window.__aiReadFail) throw new Error('模拟任务读取失败')
        const rows = structuredClone(window.__aiJobs.filter(row => row.company_id === args.companyId && (!args.period || row.period === args.period)))
        if (window.__aiDelayRead) { window.__aiDelayRead = false; if (rows[0]) rows[0].source_module = '迟到旧任务'; await new Promise(resolve => window.__aiReleaseRead = resolve); window.__aiCompleted.push('old-read') }
        return window.__aiForeign ? rows.map(row => ({ ...row, company_id: 'foreign' })) : rows
      }
      if (command === 'get_ai_provider_configs') { if (window.__aiProviderFail) throw new Error('模拟服务读取失败'); return structuredClone(window.__aiProviders.filter(row => row.company_id === args.companyId)) }
      if (command === 'get_ai_recognition_runs') {
        if (window.__aiResultFail) throw new Error('模拟原结果读取失败')
        if (args.jobId === 'queue') return window.__aiQueueRun ? [window.__aiQueueRun] : []
        return args.jobId === 'recognized' ? [{ id: 'run', job_id: 'recognized', company_id: data.company.id, provider_config_id: 'provider', provider_name: '隔离识别服务', model: 'fixture-model', source_file_name: 'source.pdf', source_checksum: 'source-fixture-checksum', request_fingerprint: 'request-fixture', response_checksum: 'response-fixture', response_payload: window.__aiResultCorrupt ? '{broken' : JSON.stringify({ summary: '实际识别字段', confidence: 0.92, fields: { amount: 0, matched: false, document_no: 'DOC-1' } }), status: 'pending_review', http_status: 200, confidence: 0.92, result_summary: '实际识别字段', error_message: null, executed_by: '原执行员', started_at: '', completed_at: '', created_at: '' }] : []
      }
      if (command === 'run_ai_recognition_job') {
        if (!args.input.disclosure_confirmed || !args.input.expected_job || !args.input.expected_config) throw new Error('缺少逐次外发确认或原始快照')
        if (window.__aiRunFail) throw new Error('模拟外部识别失败')
        const job = window.__aiJobs.find(row => row.id === args.input.id)
        if (!same(job, args.input.expected_job)) throw new Error('执行前任务已变化')
        Object.assign(job, { status: 'pending_review', result_summary: '隔离执行返回的字段', confidence: 0, updated_at: '2026-12-01 13:00:00' })
        window.__aiQueueRun = { id: 'queue-run', job_id: job.id, company_id: job.company_id, provider_config_id: 'provider', provider_name: '更名服务', model: 'fixture-model', source_file_name: 'source.pdf', source_checksum: 'source-fixture', response_checksum: 'response-fixture', response_payload: JSON.stringify({ summary: job.result_summary, confidence: 0, fields: { document_no: 'QUEUE-DOC' } }), status: 'pending_review', http_status: 200, confidence: 0, result_summary: job.result_summary, error_message: null, executed_by: '隔离执行员', started_at: '', completed_at: '', created_at: '' }
        return structuredClone(job)
      }
      if (['create_automation_job', 'update_automation_job_status', 'upsert_ai_provider_config', 'update_matching_rule', 'create_matching_rule'].includes(command)) {
        if (window.__aiWriteFail) throw new Error('模拟AI保存失败')
        if (window.__aiDelayWrite) { window.__aiDelayWrite = false; await new Promise(resolve => window.__aiReleaseWrite = resolve); window.__aiCompleted.push('old-write') }
        const input = args.input, provider = command === 'upsert_ai_provider_config', rule = command.includes('matching_rule')
        const rows = provider ? window.__aiProviders : rule ? window.__aiRules : window.__aiJobs
        const id = args.id || input.id, original = id ? rows.find(row => row.id === id) : null
        if (id && (!original || !same(original, provider ? input.expected_config : rule ? input.expected_rule : input.expected_job))) throw new Error('AI原始定义已发生变化')
        const before = original ? structuredClone(original) : null
        const { expected_job, expected_config, expected_run, expected_rule, ...values } = JSON.parse(JSON.stringify(input))
        let saved
        if (provider) saved = { ...original, ...values, id: original?.id || crypto.randomUUID(), created_by: original?.created_by || '隔离登记员', updated_by: '隔离AI复核员', created_at: original?.created_at || '', updated_at: '2026-12-01 13:00:00' }
        else if (rule) saved = { ...window.__aiRules[0], ...original, ...values, id: original?.id || crypto.randomUUID(), hit_count: original?.hit_count || 0, updated_at: '2026-12-01 13:00:00' }
        else if (original) saved = { ...original, status: values.status, reviewer: '隔离AI复核员', updated_at: '2026-12-01 13:00:00' }
        else saved = { ...common, ...values, id: crypto.randomUUID(), source_id: values.source_id || null, source_file: values.source_file || null, suggestion_no: values.suggestion_no || null, debit_subject: values.debit_subject || null, credit_subject: values.credit_subject || null, suggestion_amount: values.suggestion_amount ?? null, result_summary: values.result_summary || null, created_by: '隔离登记员' }
        if (original) rows[rows.indexOf(original)] = saved; else rows.push(saved)
        note(before, saved, original ? '修改' : '新增', saved.id, rule ? '匹配规则' : 'AI自动化')
        return window.__aiReplyMismatch ? { ...saved, source_module: '错误回读' } : structuredClone(saved)
      }
      if (command === 'get_matching_rules') return structuredClone(window.__aiRules)
      if (command === 'get_operation_audit_logs') return window.__aiLogs.filter(row => row.company_id === args.companyId && row.module_name === args.moduleName)
      if (command === 'get_voucher_words') return [{ id: 'word', company_id: args.companyId, word_code: '记', word_name: '记', is_enabled: 1 }]
      if (command === 'get_next_voucher_number') return '记字第001号'
      if (command === 'get_account_auxiliary_setup') return null
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') return { ...args.input, id: 'export', operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at: '2026-11-30T00:00:00Z', expires_at: null }
      if (['get_voucher_template_types', 'get_voucher_templates', 'get_all_auxiliary_items', 'get_currencies', 'get_common_digests', 'get_business_tags', 'get_account_auxiliary_links', 'get_local_file_records'].includes(command)) return []
      window.__aiUnexpected.push(command); throw new Error('Unexpected AI IPC: ' + command)
    } }
  }
  await context.addInitScript(initialize, accountingLayoutData('enterprise'))
  const page = await context.newPage(); page.setDefaultTimeout(8000)
  observedPage = page
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  const externalRequests = []
  await context.route('https://**', route => { externalRequests.push(route.request().url()); return route.abort() })
  const routePage = route => {
    const target = new URL(route.request().url()).searchParams.get('page')
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">import {injectIntoGlobalHook} from "/@react-refresh";injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;const {useAuthStore}=await import("/src/stores/authStore.ts");useAuthStore.setState({isAuthenticated:true,user:{id:"ai-actor",username:"ui-reviewer",realName:"隔离验收员",role:"admin",roleId:null,permissions:[]}});history.replaceState(null,"",' + JSON.stringify(target) + ');await import("/src/main.tsx");</script></body></html>' })
  }
  await page.route('**/__ai-test?**', routePage)
  let scenes = 0, xlsxDownloads = 0
  const audit = async (label, dialog = false, view = page) => {
    if (process.env.AI_WORKSPACE_SKIP_AUDIT === '1') return
    for (const theme of ['light', 'dark']) {
      await view.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
      for (const width of [1440, 1024, 390]) {
        await view.setViewportSize({ width, height: 1000 })
        assert.equal(await view.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, label + ': page overflow')
        const target = dialog ? view.getByRole('dialog') : view.locator('main').last()
        assert.equal(await target.evaluate(node => node.scrollWidth > node.clientWidth + 1), false, label + ': content overflow')
        const result = await new AxeBuilder({ page: view }).include(dialog ? 'dialog[open]' : 'main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
        assert.deepEqual(result.violations.map(row => ({ id: row.id, nodes: row.nodes.map(node => node.target) })), [], label + ': accessibility')
        if (theme === 'dark' && width === 390 && ['stored recognition document', 'preview storage failure'].includes(label)) {
          const file = label === 'stored recognition document' ? 'ai-recognition-mobile-dark.png' : 'ai-suggestion-editor-mobile.png'
          await view.screenshot({ path: 'output/playwright/' + file, fullPage: true })
          if (label === 'stored recognition document') {
            await view.getByRole('dialog').evaluate(node => node.scrollTop = node.scrollHeight)
            await expect(view.getByRole('dialog').getByText('DOC-1', { exact: true })).toBeVisible()
            await view.screenshot({ path: 'output/playwright/ai-recognition-mobile-fields-dark.png', fullPage: true })
            await view.getByRole('dialog').evaluate(node => node.scrollTop = 0)
          }
        }
        scenes++
      }
    }
    await view.setViewportSize({ width: 1440, height: 1000 })
  }
  const root = page.locator('main').last(), modal = page.getByRole('dialog')
  const go = async name => { if (page.url().startsWith(baseUrl)) assert.deepEqual(await page.evaluate(() => window.__aiUnexpected || []), []); await page.goto(baseUrl + '/__ai-test?page=/ai/' + name) }
  const flag = (key, value) => page.evaluate(([key, value]) => window[key] = value, [key, value])
  const close = () => modal.getByRole('button', { name: '关闭窗口', exact: true }).click()
  for (const name of ['jobs', 'recognition', 'suggestions', 'rules']) {
    await go(name); await expect(root.getByRole('table').first()).toBeVisible(); await audit(name + ' register')
    const downloadEvent = page.waitForEvent('download'); await root.getByRole('button', { name: '导出Excel', exact: true }).click(); const download = await downloadEvent; const workbook = await readXlsxFile(await download.path()); const rows = Array.isArray(workbook[0]?.data) ? workbook[0].data : workbook; assert.ok(rows.length >= 5); assert.ok(rows.flat().includes(({ jobs: 'queue', recognition: 'recognized', suggestions: 'S1', rules: '费用资料核对' })[name]), name + ': exported identity missing'); if (name === 'suggestions') assert.ok(rows.flat().includes(-0.29)); xlsxDownloads++
    await page.screenshot({ path: 'output/playwright/ai-current-' + name + '.png', fullPage: true })
  }
  await page.goto(baseUrl + '/__ai-test?page=/ai/recognition')
  await expect(page.getByRole('button', { name: '查看识别结果 recognized', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '查看识别结果 recognized', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('DOC-1')
  await expect(modal.locator('input,select,textarea')).toHaveCount(0); await expect(modal.getByText('false', { exact: true })).toBeVisible(); await expect(modal.getByText('0', { exact: true })).toBeVisible()
  await audit('stored recognition document', true); await page.screenshot({ path: 'output/playwright/ai-recognition-document-dark.png', fullPage: true })
  await modal.getByRole('button', { name: '人工复核通过', exact: true }).click(); await modal.getByRole('checkbox', { name: '已核对原始内容和本次变更', exact: true }).check(); await flag('__aiWriteFail', true)
  await modal.getByRole('button', { name: '保存复核结论', exact: true }).click(); await expect(modal.getByRole('alert')).toContainText('保存失败'); await audit('review save failure', true)
  await flag('__aiWriteFail', false); await modal.getByRole('button', { name: '保存复核结论', exact: true }).click(); await expect(modal).toHaveCount(0)
  const reviewed = await page.evaluate(() => window.__aiJobs.find(row => row.id === 'recognized')); assert.equal(reviewed.status, 'completed'); assert.equal(reviewed.confidence, 0.92)
  await root.getByRole('button', { name: '查看识别结果 recognized', exact: true }).click(); await expect(modal.getByRole('button', { name: '人工复核通过', exact: true })).toHaveCount(0); await close()
  await flag('__aiResultFail', true); await root.getByRole('button', { name: '查看识别结果 recognized', exact: true }).click(); await expect(modal.getByRole('alert')).toContainText('原结果读取失败'); await audit('recognition read failure', true); await close()
  await flag('__aiResultFail', false); await flag('__aiResultCorrupt', true); await root.getByRole('button', { name: '查看识别结果 recognized', exact: true }).click(); await expect(modal.getByRole('alert')).toContainText('损坏'); await close(); await flag('__aiResultCorrupt', false)
  await root.getByRole('button', { name: '查看识别结果 recognized', exact: true }).click(); await expect(modal).toContainText('DOC-1'); await close()
  await go('suggestions'); await root.getByRole('button', { name: '查看建议 proposal', exact: true }).click(); await expect(modal.locator('input,select,textarea')).toHaveCount(0); await audit('signed suggestion document', true); await page.screenshot({ path: 'output/playwright/ai-suggestion-red-dark.png', fullPage: true })
  await modal.getByRole('button', { name: '确认建议', exact: true }).click(); await modal.getByRole('checkbox', { name: '已核对原始内容和本次变更', exact: true }).check(); await modal.getByRole('button', { name: '保存复核结论', exact: true }).click(); await expect(modal).toHaveCount(0)
  await root.getByRole('button', { name: '查看建议 proposal', exact: true }).click(); await modal.getByRole('button', { name: '带入凭证草稿', exact: true }).click(); await expect(page).toHaveURL(/\/vouchers\/new\?source=ai_suggestion&sourceId=proposal/)
  await expect(page.getByRole('table', { name: '凭证分录', exact: true }).getByLabel('分录 1 借方金额', { exact: true })).toHaveValue('-0.29')
  await expect(page.getByRole('table', { name: '凭证分录', exact: true }).getByLabel('分录 2 贷方金额', { exact: true })).toHaveValue('-0.29')
  assert.equal(await page.evaluate(() => window.__aiCalls.some(row => row.command === 'create_voucher')), false)
  await go('jobs'); await root.getByRole('button', { name: '识别服务设置', exact: true }).click(); await modal.getByRole('combobox', { name: '当前配置', exact: true }).selectOption('provider'); await modal.getByRole('textbox', { name: '服务名称', exact: true }).fill('更名服务'); await modal.getByRole('checkbox', { name: '启用服务', exact: true }).check(); await modal.getByRole('checkbox', { name: '已核对原始内容和本次变更', exact: true }).check()
  await flag('__aiWriteFail', true); await modal.getByRole('button', { name: '保存', exact: true }).click(); await expect(modal.getByRole('alert')).toContainText('保存失败'); await audit('provider rename failure', true)
  await flag('__aiWriteFail', false); await modal.getByRole('button', { name: '保存', exact: true }).click(); await expect(modal).toHaveCount(0); assert.equal(await page.evaluate(() => window.__aiProviders.length), 1)
  await root.getByRole('button', { name: '执行识别 queue', exact: true }).click(); await expect(modal.getByRole('button', { name: '确认外发并识别', exact: true })).toBeDisabled(); await modal.getByRole('combobox', { name: '外发服务', exact: true }).selectOption('provider'); await expect(modal.getByRole('button', { name: '确认外发并识别', exact: true })).toBeDisabled(); await audit('explicit egress confirmation', true)
  assert.equal(await page.evaluate(() => window.__aiCalls.some(row => row.command === 'run_ai_recognition_job')), false)
  await modal.getByRole('checkbox', { name: '已核对本次文件、接收服务，并同意本次外发', exact: true }).check(); await flag('__aiRunFail', true); await modal.getByRole('button', { name: '确认外发并识别', exact: true }).click(); await expect(modal.getByRole('alert')).toContainText('外部识别失败')
  await flag('__aiRunFail', false); await modal.getByRole('button', { name: '确认外发并识别', exact: true }).click(); await expect(modal).toHaveCount(0); await root.getByRole('button', { name: '查看任务 queue', exact: true }).click(); await expect(modal).toContainText('QUEUE-DOC'); await close()
  await root.getByRole('button', { name: '新建任务', exact: true }).click(); await modal.getByRole('textbox', { name: '来源模块', exact: true }).fill('原表单保留输入'); await flag('__aiWriteFail', true); await modal.getByRole('button', { name: '保存', exact: true }).click(); await expect(modal.getByRole('alert')).toContainText('保存失败'); await expect(modal.getByRole('textbox', { name: '来源模块', exact: true })).toHaveValue('原表单保留输入'); await audit('new source save failure', true); await flag('__aiWriteFail', false); await modal.getByRole('button', { name: '保存', exact: true }).click(); await expect(modal).toHaveCount(0)
  await root.getByRole('button', { name: '新建任务', exact: true }).click(); await modal.getByRole('textbox', { name: '来源模块', exact: true }).fill('回读异常的任务'); await flag('__aiReplyMismatch', true); await modal.getByRole('button', { name: '保存', exact: true }).click(); await expect(modal.getByRole('alert')).toContainText('回读不一致'); await expect(modal.getByRole('button', { name: '保存', exact: true })).toBeDisabled(); await flag('__aiReplyMismatch', false); await modal.getByRole('button', { name: '取消', exact: true }).click(); await root.getByRole('button', { name: '刷新AI记录', exact: true }).click()
  await flag('__aiDelayRead', true); await root.getByRole('button', { name: '刷新AI记录', exact: true }).click(); await page.waitForFunction(() => typeof window.__aiReleaseRead === 'function')
  const selectCompany = id => page.evaluate(async id => { const { useCompanyStore } = await import('/src/stores/companyStore.ts'); useCompanyStore.getState().selectCompany(id) }, id)
  await selectCompany('company-b'); await expect(root.getByText(/AI隔离账套乙/)).toBeVisible(); await selectCompany(accountingLayoutData('enterprise').company.id); await expect(root.getByRole('button', { name: '查看任务 queue', exact: true })).toBeVisible(); await page.evaluate(() => window.__aiReleaseRead()); await page.waitForFunction(() => window.__aiCompleted.includes('old-read')); await expect(root.getByText('迟到旧任务', { exact: true })).toHaveCount(0)
  await root.getByRole('button', { name: '新建任务', exact: true }).click(); await modal.getByRole('textbox', { name: '来源模块', exact: true }).fill('迟到旧保存'); await flag('__aiDelayWrite', true); await modal.getByRole('button', { name: '保存', exact: true }).click(); await page.waitForFunction(() => typeof window.__aiReleaseWrite === 'function')
  await selectCompany('company-b'); await expect(root.getByText(/AI隔离账套乙/)).toBeVisible(); await selectCompany(accountingLayoutData('enterprise').company.id); await expect(root.getByRole('button', { name: '新建任务', exact: true })).toBeEnabled(); await root.getByRole('button', { name: '新建任务', exact: true }).click(); await modal.getByRole('textbox', { name: '来源模块', exact: true }).fill('新范围输入'); await page.evaluate(() => window.__aiReleaseWrite()); await page.waitForFunction(() => window.__aiCompleted.includes('old-write')); await expect(modal.getByRole('textbox', { name: '来源模块', exact: true })).toHaveValue('新范围输入'); await modal.getByRole('button', { name: '取消', exact: true }).click()
  await flag('__aiReadFail', true); await root.getByRole('button', { name: '刷新AI记录', exact: true }).click(); await expect(root.getByRole('alert')).toContainText('读取失败'); await expect(root.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled(); await expect(root.getByRole('button', { name: '查看任务 queue', exact: true })).toHaveCount(0); await audit('cleared failed sources')
  await flag('__aiReadFail', false); await flag('__aiForeign', true); await root.getByRole('button', { name: '刷新AI记录', exact: true }).click(); await expect(root.getByRole('alert')).toContainText('不属于'); await flag('__aiForeign', false); await root.getByRole('button', { name: '刷新AI记录', exact: true }).click(); await expect(root.getByRole('button', { name: '查看任务 queue', exact: true })).toBeVisible()
  await root.getByRole('button', { name: '规则与日志', exact: true }).click(); await expect(modal).toContainText('隔离AI复核员'); await audit('actual audit records', true); await close()
  await page.evaluate(async () => { const { usePeriodStore } = await import('/src/stores/periodStore.ts'); usePeriodStore.setState(state => ({ periods: state.periods.map(row => ({ ...row, status: 'closed' })) })) })
  await expect(root.getByRole('button', { name: '新建任务', exact: true })).toBeDisabled()
  await expect(root.getByRole('button', { name: '识别服务设置', exact: true })).toBeEnabled(); await root.getByRole('button', { name: '识别服务设置', exact: true }).click(); await modal.getByRole('combobox', { name: '当前配置', exact: true }).selectOption('provider'); await modal.getByRole('checkbox', { name: '已核对原始内容和本次变更', exact: true }).check(); await expect(modal.getByRole('button', { name: '保存', exact: true })).toBeEnabled(); await modal.getByRole('button', { name: '取消', exact: true }).click()
  await go('rules'); await root.getByRole('button', { name: '查看规则 费用资料核对', exact: true }).click(); await expect(modal.locator('input,select,textarea')).toHaveCount(0); await audit('training read-only definition', true); await close()
  await root.getByRole('button', { name: '编辑规则 费用资料核对', exact: true }).click(); await modal.getByRole('textbox', { name: '规则名称', exact: true }).fill('复核条件改名'); await modal.getByRole('combobox', { name: '规则目标科目', exact: true }).fill('管理'); await modal.getByRole('combobox', { name: '规则目标科目', exact: true }).press('Enter'); await flag('__aiWriteFail', true); await modal.getByRole('button', { name: '保存规则', exact: true }).click(); await expect(modal.getByRole('alert')).toContainText('保存失败'); await audit('training failed editor', true)
  await flag('__aiWriteFail', false); await modal.getByRole('button', { name: '保存规则', exact: true }).click(); await expect(modal).toHaveCount(0); await expect(root.getByText('复核条件改名', { exact: true }).first()).toBeVisible()
  for (const [id, target] of [['recognized', 'recognition'], ['proposal', 'suggestions']]) {
    assert.deepEqual(await page.evaluate(() => window.__aiUnexpected), [])
    await page.goto(baseUrl + '/__ai-test?page=/agency/automation')
    const row = root.getByRole('row').filter({ has: page.getByRole('checkbox', { name: '选择记录 ' + id, exact: true }) })
    await expect(row).toBeVisible(); await selectCompany('company-b')
    await row.getByRole('button', { name: '复核任务', exact: true }).click()
    await expect(page).toHaveURL(new RegExp('/ai/' + target + '\\?task=' + id + '$'))
    await expect(modal).toBeVisible(); await expect(modal.locator('input,select,textarea')).toHaveCount(0)
    if (id === 'recognized') await expect(modal.getByText('DOC-1', { exact: true })).toBeVisible()
    const actualScope = await page.evaluate(async () => { const { useCompanyStore } = await import('/src/stores/companyStore.ts'); const { usePeriodStore } = await import('/src/stores/periodStore.ts'); return { companyId: useCompanyStore.getState().selectedCompanyId, periodId: usePeriodStore.getState().currentPeriodId } })
    const fixture = accountingLayoutData('enterprise'); assert.deepEqual(actualScope, { companyId: fixture.company.id, periodId: fixture.period.id })
    assert.equal(await page.evaluate(() => window.__aiCalls.some(row => ['update_automation_job_status', 'run_ai_recognition_job', 'create_voucher'].includes(row.command))), false)
    await close()
  }
  const previewContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await previewContext.route('https://**', route => { externalRequests.push(route.request().url()); return route.abort() })
  await previewContext.addInitScript(initialize, { ...accountingLayoutData('enterprise'), preview: true })
  const previewPage = await previewContext.newPage(); previewPage.setDefaultTimeout(8000); previewPage.on('pageerror', error => errors.push(error.message)); await previewPage.route('**/__ai-test?**', routePage)
  await previewPage.goto(baseUrl + '/__ai-test?page=/ai/suggestions')
  const previewRoot = previewPage.locator('main').last(), previewModal = previewPage.getByRole('dialog')
  await previewRoot.getByRole('button', { name: '登记建议', exact: true }).click(); await previewModal.getByRole('textbox', { name: '来源模块', exact: true }).fill('预览真实来源'); await previewModal.getByRole('textbox', { name: '建议金额', exact: true }).fill('-0.29')
  await previewModal.getByRole('combobox', { name: '建议借方科目', exact: true }).fill('管理'); await previewModal.getByRole('combobox', { name: '建议借方科目', exact: true }).press('Enter'); await previewModal.getByRole('combobox', { name: '建议贷方科目', exact: true }).fill('银行'); await previewModal.getByRole('combobox', { name: '建议贷方科目', exact: true }).press('Enter')
  await previewPage.evaluate(() => { const original = Storage.prototype.setItem; window.__restoreAiStorage = () => Storage.prototype.setItem = original; Storage.prototype.setItem = function(key, value) { if (key === 'accounting-preview-agency-data-v1') throw new Error('QuotaExceeded'); return original.call(this, key, value) } })
  await previewModal.getByRole('button', { name: '保存', exact: true }).click(); await expect(previewModal.getByRole('alert')).toContainText('QuotaExceeded'); await audit('preview storage failure', true, previewPage)
  await previewPage.evaluate(() => window.__restoreAiStorage()); await previewModal.getByRole('button', { name: '保存', exact: true }).click(); await expect(previewModal).toHaveCount(0)
  const document = await previewPage.evaluate(() => JSON.parse(localStorage.getItem('accounting-preview-agency-data-v1')))
  assert.equal(document.contracts[0].id, 'retain-contract'); assert.equal(document.unknown, '保留未知资料'); assert.equal(document.automationJobs.find(row => row.id === 'proposal').extra, '保留元数据')
  const created = document.automationJobs.find(row => row.source_module === '预览真实来源'); assert.equal(created.suggestion_amount, -0.29); assert.equal(created.status, 'waiting_confirmation'); assert.equal('expected_job' in created, false)
  await previewRoot.getByRole('button', { name: '查看建议 ' + created.id, exact: true }).click(); await previewModal.getByRole('button', { name: '确认建议', exact: true }).click(); await previewModal.getByRole('checkbox', { name: '已核对原始内容和本次变更', exact: true }).check(); await previewModal.getByRole('button', { name: '保存复核结论', exact: true }).click(); await expect(previewModal).toHaveCount(0)
  await previewPage.reload(); await previewRoot.getByRole('button', { name: '查看建议 ' + created.id, exact: true }).click(); await expect(previewModal.getByRole('button', { name: '带入凭证草稿', exact: true })).toBeVisible(); await previewModal.getByRole('button', { name: '关闭窗口', exact: true }).click()
  await previewPage.goto(baseUrl + '/__ai-test?page=/ai/jobs'); await previewRoot.getByRole('button', { name: '识别服务设置', exact: true }).click(); await previewModal.getByRole('combobox', { name: '当前配置', exact: true }).selectOption('provider'); await previewModal.getByRole('textbox', { name: '服务名称', exact: true }).fill('预览服务改名'); await previewModal.getByRole('checkbox', { name: '已核对原始内容和本次变更', exact: true }).check(); await previewModal.getByRole('button', { name: '保存', exact: true }).click(); await expect(previewModal).toHaveCount(0)
  const renamed = await previewPage.evaluate(() => JSON.parse(localStorage.getItem('accounting-preview-agency-data-v1')).aiProviderConfigs)
  assert.equal(renamed.length, 1); assert.equal(renamed[0].id, 'provider'); assert.equal(renamed[0].created_at, '', 'unknown original creation time must remain unknown')
  await previewPage.goto(baseUrl + '/__ai-test?page=/ai/suggestions'); await expect(previewRoot.getByRole('button', { name: '登记建议', exact: true })).toBeEnabled()
  await previewPage.evaluate(() => localStorage.setItem('accounting-preview-agency-data-v1', '{broken')); await previewRoot.getByRole('button', { name: '刷新AI记录', exact: true }).click(); await expect(previewRoot.getByRole('alert')).toContainText('损坏'); await expect(previewRoot.getByRole('button', { name: '登记建议', exact: true })).toBeDisabled(); assert.equal(await previewPage.evaluate(() => localStorage.getItem('accounting-preview-agency-data-v1')), '{broken')
  await previewContext.close()
  assert.deepEqual(errors, []); assert.deepEqual(await page.evaluate(() => window.__aiUnexpected), []); assert.deepEqual(externalRequests, [])
  console.log(JSON.stringify({ result: 'passed', scenes, xlsxDownloads, storedRecognitionFields: true, sourceAndLateResponseIsolation: true, signedSuggestionPrefill: true, agencyOriginalScopeHandoff: true, realDatabaseWrites: false, externalRequests: externalRequests.length }))
  await context.close()
} catch (failure) {
  if (observedPage && !observedPage.isClosed()) {
    console.error(JSON.stringify({ alerts: await observedPage.getByRole('alert').allTextContents(), unexpected: await observedPage.evaluate(() => window.__aiUnexpected || []) }))
    await observedPage.screenshot({ path: 'output/playwright/ai-failure-current.png', fullPage: true })
  }
  throw failure
} finally { await browser.close(); await stopProcessTree(server) }
