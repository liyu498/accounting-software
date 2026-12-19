import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
const baseUrl = process.env.AI_WORKSPACE_TEST_URL || 'http://127.0.0.1:1462'
const approvalPolicies = JSON.parse(fs.readFileSync('src/lib/agentActionPolicies.json','utf8'))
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
  await context.grantPermissions(['local-network-access'],{origin:baseUrl})
  const handledInvokeFailures=[]
  await context.exposeBinding('__aiHandledInvokeFailure',(_source,command,message)=>handledInvokeFailures.push(`[tauri.ts] Invoke '${command}' failed: Error: ${message}`))
  const initialize = data => {
    sessionStorage.setItem('auth_token', crypto.randomUUID()); localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    window.__aiCalls = []; window.__aiUnexpected = []; window.__aiLogs = []; window.__aiCompleted = []
    window.__aiApprovals = []
    window.__aiL1Policies = []
    const common = { failure_category: null, company_id: data.company.id, company_name: data.company.name, period: '2026-11', source_module: '已登记资料', source_id: 'source-original', source_file: '/isolated/source.pdf', suggestion_no: null, debit_subject: null, credit_subject: null, suggestion_amount: null, generated_voucher_id: null, generated_voucher_number: null, confidence: null, result_summary: '原来源说明', risk_level: 'normal', reviewer: null, created_by: '原登记员', created_at: '2026-11-01', updated_at: '2026-11-01' }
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
      if (command === 'get_trial_balance') return { items: [], total_opening_debit: 0, total_opening_credit: 0, total_period_debit: 0, total_period_credit: 0, total_cumulative_debit: 0, total_cumulative_credit: 0, total_closing_debit: 0, total_closing_credit: 0, is_balanced: true }
      if (command === 'get_agent_action_policies') return data.approvalPolicies
      if (command === 'get_agent_l1_auto_allow_policies') {
        if(window.__aiL1ReadFail)throw Error('模拟 L1 策略读取失败')
        return data.approvalPolicies.filter(p=>p.authorizationLevel==='L1').map(p=>structuredClone(window.__aiL1Policies.find(r=>r.company_id===args.companyId&&r.action_code===p.actionCode)??{company_id:args.companyId,action_code:p.actionCode,enabled:false,updated_by:null,updated_at:null}))
      }
      if (command === 'set_agent_l1_auto_allow_policy') {
        if(window.__aiL1WriteFail)throw Error('模拟 L1 策略保存失败')
        const input=args.input
        if(!data.approvalPolicies.some(p=>p.actionCode===input.action_code&&p.authorizationLevel==='L1')||typeof input.enabled!=='boolean')throw Error('仅 L1 可配置')
        const saved={...input,updated_by:'隔离策略复核员',updated_at:'2026-12-15T12:00:00Z'}
        window.__aiL1Policies=window.__aiL1Policies.filter(r=>r.company_id!==input.company_id||r.action_code!==input.action_code).concat(saved)
        return structuredClone(saved)
      }
      if (['get_roles','get_users_with_roles'].includes(command)) return []
      if (command === 'get_approval_records') {
        if(window.__aiApprovalReadFail)throw Error('模拟审批读取失败')
        const rows=structuredClone(window.__aiApprovals.filter(row=>row.company_id===args.companyId&&(!args.period||row.period===args.period)&&(!args.status||row.status===args.status)))
        if(window.__aiApprovalDelayRead){window.__aiApprovalDelayRead=false;await new Promise(resolve=>window.__aiApprovalReleaseRead=resolve);window.__aiCompleted.push('approval-old-read')}
        return rows
      }
      if (command === 'decide_approval_record') {
        const input=args.input,row=window.__aiApprovals.find(row=>row.id===input.id)
        if(window.__aiApprovalWriteFail)throw Error('模拟审批保存失败')
        if(!row||row.status!=='pending'||input.expected_company_id!==row.company_id||input.expected_period!==row.period||input.expected_snapshot_fingerprint!==row.snapshot_fingerprint)throw Error('审批上下文或状态不一致')
        if(input.allow_similar_draft&&(row.authorization_level!=='L1'||input.decision!=='approved'))throw Error('授权定级不允许')
        if(row.authorization_level==='L3'&&input.decision==='approved'&&!input.second_confirmation)throw Error('缺少二次确认')
        if(input.decision==='rejected'&&!input.decision_reason?.trim())throw Error('缺少拒绝原因')
        Object.assign(row,{status:input.decision,allow_similar_draft:input.allow_similar_draft?1:0,decision_reason:input.decision_reason?.trim()||null,rule_suggestion_status:row.authorization_level==='L1'&&input.decision==='rejected'?'pending_review':null,decided_by:'隔离审批员',decided_at:'2026-12-14T12:00:00Z',updated_at:'2026-12-14T12:00:00Z'})
        if(row.allow_similar_draft)window.__aiL1Policies=window.__aiL1Policies.filter(p=>p.company_id!==row.company_id||p.action_code!==row.action_code).concat({company_id:row.company_id,action_code:row.action_code,enabled:true,updated_by:row.decided_by,updated_at:row.decided_at})
        return structuredClone(row)
      }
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
        return args.jobId === 'recognized' ? [{ id: 'run', job_id: 'recognized', company_id: data.company.id, provider_config_id: 'provider', provider_name: '隔离识别服务', model: 'fixture-model', source_file_name: window.__aiReview ? 'source.png' : 'source.pdf', source_checksum: 'source-fixture-checksum', request_fingerprint: 'request-fixture', response_checksum: 'response-fixture', response_payload: window.__aiResultCorrupt ? '{broken' : JSON.stringify({ summary: '实际识别字段', confidence: 0.92, fields: { amount: 0, matched: false, document_no: 'DOC-1' } }), status: 'pending_review', http_status: 200, confidence: 0.92, result_summary: '实际识别字段', error_message: null, executed_by: '原执行员', started_at: '', completed_at: '', created_at: '' }] : []
      }
      if (command === 'run_ai_recognition_job') {
        if (!args.input.disclosure_confirmed || !args.input.expected_job || !args.input.expected_config) throw new Error('缺少逐次外发确认或原始快照')
        if (window.__aiRunFail) throw new Error('模拟外部识别失败')
        const job = window.__aiJobs.find(row => row.id === args.input.id)
        if (!same(job, args.input.expected_job)) throw new Error('执行前任务已变化')
        Object.assign(job, { failure_category: null, status: 'pending_review', result_summary: '隔离执行返回的字段', confidence: 0, updated_at: '2026-12-01 13:00:00' })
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
        else if (original) saved = { ...original, failure_category: values.status === 'failed' ? values.failure_category ?? original.failure_category ?? null : null, status: values.status, reviewer: '隔离AI复核员', updated_at: '2026-12-01 13:00:00' }
        else saved = { ...common, ...values, id: crypto.randomUUID(), source_id: values.source_id || null, source_file: values.source_file || null, suggestion_no: values.suggestion_no || null, debit_subject: values.debit_subject || null, credit_subject: values.credit_subject || null, suggestion_amount: values.suggestion_amount ?? null, result_summary: values.result_summary || null, created_by: '隔离登记员' }
        if (original) rows[rows.indexOf(original)] = saved; else rows.push(saved)
        note(before, saved, original ? '修改' : '新增', saved.id, rule ? '匹配规则' : 'AI自动化')
        return window.__aiReplyMismatch ? { ...saved, source_module: '错误回读' } : structuredClone(saved)
      }
      if (command === 'get_attachment_records') return window.__aiOriginal ? [window.__aiForeignOriginal ? { ...window.__aiOriginal, record: { ...window.__aiOriginal.record, company_id: 'foreign' } } : window.__aiOriginal] : []
      if (command === 'read_attachment_original') {
        if (args.recordId !== window.__aiOriginal.record.id || args.expectedSha256 !== window.__aiOriginal.original_sha256) throw new Error('原件快照不一致')
        return { base64: window.__aiOriginalBase64, receipt: { file_name: window.__aiOriginal.record.file_name, sha256: window.__aiOriginal.original_sha256, byte_length: window.__aiOriginal.original_size, mime_type: 'image/png' } }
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
    const mockedInvoke=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=async(command,args)=>{
      try{return await mockedInvoke(command,args)}catch(error){await window.__aiHandledInvokeFailure(command,error.message);throw error}
    }
  }
  await context.addInitScript(initialize, {...accountingLayoutData('enterprise'),approvalPolicies})
  const page = await context.newPage(); page.setDefaultTimeout(8000)
  observedPage = page
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  page.on('console',message=>{
    if(message.type()!=='error')return
    const text=message.text(),index=handledInvokeFailures.findIndex(expected=>text===expected||text.startsWith(expected+'\n'))
    if(index>=0)handledInvokeFailures.splice(index,1);else errors.push(text)
  })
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
        const result = await new AxeBuilder({ page: view }).include(dialog ? 'dialog[open], [role="dialog"][aria-modal="true"]' : 'main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
        assert.deepEqual(result.violations.map(row => ({ id: row.id, nodes: row.nodes.map(node => node.target) })), [], label + ': accessibility')
        if (theme === 'dark' && width === 390 && ['stored recognition document', 'preview storage failure'].includes(label)) {
          const file = label === 'stored recognition document' ? 'ai-recognition-mobile-dark.png' : 'ai-suggestion-editor-mobile.png'
          await view.screenshot({ path: 'output/playwright/' + file, fullPage: true })
          if (label === 'stored recognition document') {
            await (await view.getByRole('dialog').getByRole('region', { name: /内容$/ }).count() ? view.getByRole('dialog').getByRole('region', { name: /内容$/ }) : view.getByRole('dialog')).evaluate(node => node.scrollTop = node.scrollHeight)
            await expect(view.getByRole('dialog').getByText('DOC-1', { exact: true })).toBeVisible()
            await view.screenshot({ path: 'output/playwright/ai-recognition-mobile-fields-dark.png', fullPage: true })
            await (await view.getByRole('dialog').getByRole('region', { name: /内容$/ }).count() ? view.getByRole('dialog').getByRole('region', { name: /内容$/ }) : view.getByRole('dialog')).evaluate(node => node.scrollTop = 0)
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
  await go('recognition')
  await root.getByRole('button', { name: '查看识别结果 recognized', exact: true }).click()
  await expect(modal.getByRole('button', { name: '需重查', exact: true })).toBeEnabled()
  await modal.getByRole('button', { name: '需重查', exact: true }).click()
  await expect(modal).toHaveAccessibleName('确认人工复核')
  await expect(modal.getByRole('combobox', { name: '失败分类', exact: true })).toHaveValue('')
  await modal.getByRole('combobox', { name: '失败分类', exact: true }).selectOption('match_ambiguous')
  await modal.getByRole('checkbox', { name: '已核对原始内容和本次变更', exact: true }).check()
  await modal.getByRole('button', { name: '保存复核结论', exact: true }).click()
  await expect(modal).toHaveCount(0)
  assert.equal(await page.evaluate(() => window.__aiJobs.find(row => row.id === 'recognized').failure_category), 'match_ambiguous')
  for (const name of ['jobs', 'recognition', 'suggestions', 'rules']) {
    await go(name); await expect(root.getByRole('table').first()).toBeVisible(); await audit(name + ' register')
    const downloadEvent = page.waitForEvent('download'); await root.getByRole('button', { name: '导出Excel', exact: true }).click(); const download = await downloadEvent; const workbook = await readXlsxFile(await download.path()); const rows = Array.isArray(workbook[0]?.data) ? workbook[0].data : workbook; assert.ok(rows.length >= 5); assert.ok(rows.flat().includes(({ jobs: 'queue', recognition: 'recognized', suggestions: 'S1', rules: '费用资料核对' })[name]), name + ': exported identity missing'); if (name === 'suggestions') assert.ok(rows.flat().includes(-0.29)); if (name !== 'rules') assert.ok(rows.flat().includes('失败分类')); xlsxDownloads++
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
  await page.evaluate(() => Object.assign(window.__aiJobs.find(row => row.id === 'queue'), { status: 'failed', failure_category: 'recognition_failed' }))
  await root.getByRole('button', { name: '刷新AI记录', exact: true }).click()
  await root.getByRole('button', { name: '执行识别 queue', exact: true }).click(); await expect(modal.getByRole('button', { name: '确认外发并识别', exact: true })).toBeDisabled(); await modal.getByRole('combobox', { name: '外发服务', exact: true }).selectOption('provider'); await expect(modal.getByRole('button', { name: '确认外发并识别', exact: true })).toBeDisabled(); await audit('explicit egress confirmation', true)
  assert.equal(await page.evaluate(() => window.__aiCalls.some(row => row.command === 'run_ai_recognition_job')), false)
  await modal.getByRole('checkbox', { name: '已核对本次文件、接收服务，并同意本次外发', exact: true }).check(); await flag('__aiRunFail', true); await modal.getByRole('button', { name: '确认外发并识别', exact: true }).click(); await expect(modal.getByRole('alert')).toContainText('外部识别失败')
  await flag('__aiRunFail', false); await modal.getByRole('button', { name: '确认外发并识别', exact: true }).click(); await expect(modal).toHaveCount(0); await root.getByRole('button', { name: '查看任务 queue', exact: true }).click(); await expect(modal).toContainText('QUEUE-DOC'); await close()
  assert.equal(await page.evaluate(() => window.__aiJobs.find(row => row.id === 'queue').failure_category), null)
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

  const reviewDirectory = 'output/playwright/p3a-review'
  fs.mkdirSync(reviewDirectory, { recursive: true })
  const screenshots = []
  const seedReview = async () => page.evaluate(async () => {
    window.__aiReview = true
    const base = window.__aiJobs[0]
    window.__aiJobs = [
      ...['recognition_failed', 'match_ambiguous', 'voucher_number_conflict'].map((failure_category, index) => ({ ...base, id: 'failure-' + index, source_module: '界面验收（模拟数据）', status: 'failed', failure_category })),
      { ...window.__aiJobs[1], source_file: '/isolated/source.png', status: 'failed', failure_category: 'recognition_failed' },
      { ...window.__aiJobs[2], failure_category: 'match_ambiguous' },
    ]
    const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6ioAAAAASUVORK5CYII='
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('')
    window.__aiOriginalBase64 = base64
    window.__aiOriginal = {
      record: { id: 'original', record_kind: 'attachment', company_id: base.company_id, period: base.period, module_name: 'AI识别', operation: '归档原件', file_name: 'source.png', file_size: bytes.length, file_format: 'PNG', checksum: hash, status: '已校验', related_document: 'source-original', operator: '隔离验收员', created_at: '2026-12-14', updated_at: '2026-12-14' },
      original_state: 'stored', original_id: 'original-bytes', original_sha256: hash, original_size: bytes.length, original_mime: 'image/png', original_deleted_at: null, original_deleted_by: null, source_resource: 'vouchers', entity_kind: null, entity_id: null, original_stored_by: '隔离验收员', original_stored_at: '2026-12-14',
    }
  })
  const captureReview = async (name, theme, directory = reviewDirectory) => {
    fs.mkdirSync(directory,{recursive:true})
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
    const target = await modal.count() ? modal : root
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false)
    assert.equal(await target.evaluate(node => node.scrollWidth > node.clientWidth + 1), false)
    const axe = await new AxeBuilder({ page }).include(await modal.count() ? 'dialog[open], [role="dialog"][aria-modal="true"]' : 'main').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze()
    assert.deepEqual(axe.violations, [])
    const file = directory + '/' + name + '-' + theme + '.png'
    await page.screenshot({ path: file, animations: 'disabled' })
    const image = fs.readFileSync(file)
    assert.equal(image.readUInt32BE(16), 1440); assert.equal(image.readUInt32BE(20), 900)
    screenshots.push(file)
  }
  for (const theme of ['light', 'dark']) {
    await go('jobs'); await seedReview(); await root.getByRole('button', { name: '刷新AI记录', exact: true }).click()
    await expect(root.getByRole('button', { name: '重新识别', exact: true }).first()).toBeVisible()
    for (const label of ['识别失败', '匹配不确定', '凭证号冲突']) await expect(root.getByRole('table').getByText(label, { exact: true }).first()).toBeVisible()
    await root.getByRole('combobox', { name: '失败分类', exact: true }).selectOption('match_ambiguous')
    await expect(root.getByRole('button', { name: '查看任务 failure-0', exact: true })).toHaveCount(0)
    await expect(root.getByRole('button', { name: '查看任务 failure-1', exact: true })).toBeVisible()
    await root.getByRole('combobox', { name: '失败分类', exact: true }).selectOption('all')
    await captureReview('ai-queue-failures', theme)
    await root.getByRole('button', { name: '重新识别', exact: true }).first().click()
    await expect(modal).toHaveAccessibleName('确认外发识别资料')
    assert.equal(await page.evaluate(() => window.__aiCalls.some(row => row.command === 'run_ai_recognition_job')), false)
    await close()
    await go('recognition'); await seedReview(); await root.getByRole('button', { name: '刷新AI记录', exact: true }).click()
    const trigger = root.getByRole('button', { name: '查看识别结果 recognized', exact: true })
    await trigger.click()
    await expect(modal.getByRole('button', { name: '查看原件预览 · source.png', exact: true })).toBeVisible()
    for (const label of ['执行摘要与失败说明','展开层','证据层']) await expect(modal.getByRole('region', { name: label, exact: true })).toBeVisible()
    await expect(modal.locator('input,select,textarea')).toHaveCount(0)
    await captureReview('ai-recognition-drawer', theme)
    await modal.getByRole('button', { name: '查看原件预览 · source.png', exact: true }).click()
    const original = page.getByRole('dialog', { name: '附件原件预览', exact: true })
    await expect(original.locator('img[data-original-document]')).toBeVisible()
    await page.keyboard.press('Escape'); await expect(original).toHaveCount(0); await expect(modal).toBeVisible()
    await page.keyboard.press('Escape'); await expect(modal).toHaveCount(0); await expect(trigger).toBeFocused()
    await flag('__aiForeignOriginal', true); await trigger.click()
    await expect(modal.getByRole('alert')).toContainText('另一账套')
    await expect(modal.getByRole('button', { name: /查看原件预览/ })).toHaveCount(0); await close()
    await go('suggestions'); await seedReview(); await root.getByRole('button', { name: '刷新AI记录', exact: true }).click()
    await root.getByRole('button', { name: '查看建议 proposal', exact: true }).click()
    await expect(modal.getByRole('button', { name: '确认建议', exact: true })).toBeVisible()
    await expect(modal.locator('input,select,textarea')).toHaveCount(0)
    await captureReview('ai-suggestion-drawer', theme); await close()
  }
  fs.writeFileSync(reviewDirectory + '/report.json', JSON.stringify({ screenshots, viewport: { width: 1440, height: 900 }, dataSource: 'isolated native IPC fixtures in the actual React app; not an installed Tauri or live SQLite screenshot', sourceModuleInjection: true, realDatabaseWrites: false }, null, 2) + '\n')

  const approvalDirectory='output/playwright/p3c-review'
  const seedApprovals=async()=>{
    await page.evaluate(()=>{
      const job=window.__aiJobs[0]
      window.__aiApprovals=[['l1','L1','suggest_voucher_draft'],['l2','L2','approve_voucher'],['l3','L3','permanent_delete_voucher']].map(([id,authorization_level,action_code])=>({id,company_id:job.company_id,period:job.period,period_id:'approval-period',action_code,authorization_level,initiator_kind:'agent',status:'pending',target_ids_json:'["source-original"]',summary_json:JSON.stringify({before:{amount:100},after:{amount:90}}),evidence_refs_json:JSON.stringify([{invoice_no:'INV-2026-001',document_id:'source-original'}]),snapshot_fingerprint:'a'.repeat(64),allow_similar_draft:0,decision_reason:null,rule_suggestion_status:null,created_by:'界面验收（模拟智能体）',decided_by:null,decided_at:null,created_at:'2026-12-14T10:00:00Z',updated_at:'2026-12-14T10:00:00Z'}))
    })
    await root.getByRole('button',{name:'刷新审批记录',exact:true}).click()
    await expect(root.getByRole('button',{name:'查看审批 l1',exact:true})).toBeVisible()
  }
  for(const theme of ['light','dark']){
    await go('jobs');await seedApprovals()
    const rules=await page.evaluate(()=>structuredClone(window.__aiRules))
    await root.getByRole('button',{name:'查看审批 l1',exact:true}).click()
    await expect(modal.getByRole('checkbox',{name:'同类草稿始终允许',exact:true})).toBeVisible()
    await modal.getByRole('button',{name:'拒绝',exact:true}).click()
    await expect(modal.getByRole('button',{name:'确认拒绝',exact:true})).toBeDisabled()
    await modal.getByRole('textbox',{name:'拒绝原因',exact:true}).fill('来源与原始发票不一致，请人工复核')
    await expect(modal).toContainText('不会自动改写生效中的匹配规则')
    await captureReview('approval-l1-drawer',theme,approvalDirectory);await audit('L1 scoped approval',true)
    await modal.getByRole('button',{name:'确认拒绝',exact:true}).click();await expect(modal).toHaveCount(0)
    assert.deepEqual(await page.evaluate(()=>window.__aiRules),rules)
    const panel=root.getByRole('region',{name:'智能体待审批',exact:true})
    await panel.getByRole('button',{name:'已处理',exact:true}).click();await panel.getByRole('button',{name:'查看审批 l1',exact:true}).click()
    await expect(modal.locator('input,select,textarea')).toHaveCount(0);await expect(modal).toContainText('待确认规则建议');await expect(modal).toContainText('隔离审批员');await close()
    await panel.getByRole('button',{name:'待审批',exact:true}).click();await panel.getByRole('button',{name:'查看审批 l2',exact:true}).click()
    await expect(modal.getByRole('checkbox')).toHaveCount(0);await expect(modal).not.toContainText('始终允许')
    await captureReview('approval-l2-drawer',theme,approvalDirectory);await audit('L2 scoped approval',true)
    await modal.getByRole('button',{name:'批准',exact:true}).dblclick();await expect(modal).toHaveCount(0)
    assert.equal(await page.evaluate(()=>window.__aiCalls.filter(c=>c.command==='decide_approval_record'&&c.args.input.id==='l2').length),1)
    await panel.getByRole('button',{name:'查看审批 l3',exact:true}).click()
    await expect(modal).not.toContainText('始终允许');await expect(modal.getByRole('button',{name:'确认本次批准',exact:true})).toBeDisabled()
    await captureReview('approval-l3-dialog',theme,approvalDirectory);await audit('L3 scoped approval',true)
    await modal.getByRole('checkbox').check();await modal.getByRole('button',{name:'确认本次批准',exact:true}).click();await expect(modal).toHaveCount(0)
    assert.equal(await page.evaluate(()=>window.__aiCalls.find(c=>c.command==='decide_approval_record'&&c.args.input.id==='l3').args.input.second_confirmation),true)
    await expect(panel.getByRole('status')).toContainText('已批准')
  }
  await go('jobs');await seedApprovals()
  await root.getByRole('button',{name:'查看审批 l2',exact:true}).click();await flag('__aiApprovalWriteFail',true)
  await modal.getByRole('button',{name:'批准',exact:true}).click();await expect(modal.getByRole('alert')).toContainText('模拟审批保存失败');await expect(modal.getByRole('button',{name:'批准',exact:true})).toBeDisabled();await close();await flag('__aiApprovalWriteFail',false)
  await root.getByRole('button',{name:'查看审批 l1',exact:true}).click()
  await page.evaluate(()=>window.__aiApprovals.find(row=>row.id==='l1').snapshot_fingerprint='b'.repeat(64))
  await modal.getByRole('button',{name:'批准',exact:true}).click();await expect(modal.getByRole('alert')).toContainText('审批上下文或状态不一致');await expect(modal.getByRole('button',{name:'批准',exact:true})).toBeDisabled();await close()
  await page.evaluate(async()=>{const{useAuthStore}=await import('/src/stores/authStore.ts');useAuthStore.setState(state=>({user:{...state.user,role:'viewer'}}))})
  await root.getByRole('button',{name:'查看审批 l2',exact:true}).click();await expect(modal.getByRole('button',{name:'批准',exact:true})).toBeDisabled();await expect(modal.getByRole('button',{name:'拒绝',exact:true})).toBeDisabled();await close()
  await page.evaluate(async()=>{const{useAuthStore}=await import('/src/stores/authStore.ts');useAuthStore.setState(state=>({user:{...state.user,role:'admin'}}))})
  await expect(root.getByRole('button',{name:'查看审批 l2',exact:true})).toBeVisible()
  await page.evaluate(async()=>{
    const [{mountApprovalContextProbe},{mapApprovalRecord}]=await Promise.all([import('/tests/fixtures/approval-context-probe.tsx'),import('/src/lib/approvalPolicy.ts')])
    mountApprovalContextProbe(mapApprovalRecord(window.__aiApprovals.find(row=>row.id==='l2')))
  })
  await expect(modal.getByRole('alert')).toContainText('当前账套或账期与记录不一致');await expect(modal.getByRole('button',{name:'批准',exact:true})).toBeDisabled();await expect(modal.getByRole('button',{name:'拒绝',exact:true})).toBeEnabled();await audit('mismatched approval context',true)
  await modal.getByRole('button',{name:'拒绝',exact:true}).click();await modal.getByRole('textbox',{name:'拒绝原因',exact:true}).fill('上下文不一致，拒绝该原始请求');await modal.getByRole('button',{name:'确认拒绝',exact:true}).click();await expect(modal).toHaveCount(0)
  assert.equal(await page.evaluate(()=>window.__aiApprovals.find(row=>row.id==='l2').status),'rejected')
  await flag('__aiApprovalReadFail',true);await root.getByRole('button',{name:'刷新审批记录',exact:true}).click();await expect(root.getByRole('region',{name:'智能体待审批'})).toContainText('读取失败');await flag('__aiApprovalReadFail',false)
  await page.evaluate(()=>window.__aiApprovals.find(row=>row.id==='l1').summary_json='{"constructor":"原始字段","__proto__":{"text":"原始资料"}}')
  await root.getByRole('button',{name:'刷新审批记录',exact:true}).click();await expect(root.getByRole('button',{name:'查看审批 l1',exact:true})).toBeVisible()
  await root.getByRole('button',{name:'查看审批 l1',exact:true}).click();await expect(modal).toContainText('__proto__');await expect(modal).toContainText('原始资料');await close()
  await flag('__aiApprovalDelayRead',true);await root.getByRole('button',{name:'刷新审批记录',exact:true}).click();await page.waitForFunction(()=>typeof window.__aiApprovalReleaseRead==='function')
  await selectCompany('company-b');await page.evaluate(()=>window.__aiApprovalReleaseRead());await page.waitForFunction(()=>window.__aiCompleted.includes('approval-old-read'));await expect(root.getByRole('button',{name:'查看审批 l1',exact:true})).toHaveCount(0)
  await selectCompany(accountingLayoutData('enterprise').company.id)
  fs.writeFileSync(approvalDirectory+'/ai-report.json',JSON.stringify({screenshots:screenshots.filter(file=>file.startsWith(approvalDirectory)),viewport:{width:1440,height:900},scopedDecisions:true,l3SecondConfirmation:true,readOnlyDecisionHistory:true,lateResponseIsolation:true,sourceModuleInjection:true,realDatabaseWrites:false},null,2)+'\n')

  const p3dDirectory='output/playwright/p3d-review'
  const navigate=path=>page.evaluate(path=>{history.pushState(null,'',path);dispatchEvent(new PopStateEvent('popstate'))},path)
  await go('jobs');await seedApprovals()
  await root.getByRole('button',{name:'查看审批 l1',exact:true}).click()
  await modal.getByRole('checkbox',{name:'同类草稿始终允许',exact:true}).check()
  await modal.getByRole('button',{name:'批准',exact:true}).click();await expect(modal).toHaveCount(0)
  await navigate('/settings/roles?tab=agent-policies')
  const policyPanel=root.getByRole('region',{name:'AI 动作授权策略',exact:true})
  const switches=policyPanel.getByRole('switch')
  await expect(switches).toHaveCount(2);await expect(switches.first()).toBeChecked()
  for(const level of ['L0','L2','L3'])await expect(policyPanel.getByRole('region',{name:new RegExp('^'+level+' ')}).locator('input,[role="switch"]')).toHaveCount(0)
  await expect(policyPanel).toContainText('export_local_report')
  await switches.first().uncheck();await expect(policyPanel.getByRole('status')).toContainText('已恢复先审核')
  await flag('__aiL1WriteFail',true);await switches.first().click();await expect(policyPanel.getByRole('alert')).toContainText('模拟 L1 策略保存失败');await expect(switches.first()).not.toBeChecked();await flag('__aiL1WriteFail',false)
  await switches.first().check();await expect(policyPanel.getByRole('status')).toContainText('已允许同类草稿')
  await audit('L1 policy controls')
  for(const theme of ['light','dark'])await captureReview('roles-agent-policies',theme,p3dDirectory)
  await root.getByRole('button',{name:'成员授权',exact:true}).click();await expect(root.getByRole('heading',{name:'成员授权',exact:true})).toBeVisible()
  await root.getByRole('button',{name:'角色与权限矩阵',exact:true}).click();await expect(root.getByRole('heading',{name:'角色清单',exact:true})).toBeVisible()
  await navigate('/settings/roles?tab=agent-policies');await expect(switches.first()).toBeChecked()
  await page.evaluate(async()=>{const{useAuthStore}=await import('/src/stores/authStore.ts');useAuthStore.setState(state=>({user:{...state.user,role:'viewer'}}))})
  await expect(switches.first()).toBeDisabled()
  await page.evaluate(async()=>{const{useAuthStore}=await import('/src/stores/authStore.ts');useAuthStore.setState(state=>({user:{...state.user,role:'admin'}}))})
  await expect(switches.first()).toBeEnabled()
  await page.evaluate(()=>{
    const row=window.__aiApprovals.find(r=>r.id==='l1')
    window.__aiApprovals.push({...row,id:'rejected-l1',status:'rejected',allow_similar_draft:0,decision_reason:'原始发票与房租摘要不一致，请核对对方户名',rule_suggestion_status:'pending_review',summary_json:JSON.stringify({keyword:'房租',counterparty:'原始房屋出租方'})})
  })
  await navigate('/ai/rules')
  const suggestions=root.getByRole('region',{name:'AI 规则建议与 L1 自动放行',exact:true})
  await expect(suggestions).toContainText('原始发票与房租摘要不一致')
  const oldRules=await page.evaluate(()=>structuredClone(window.__aiRules))
  for(const theme of ['light','dark']){
    await captureReview('ai-rules-suggestions',theme,p3dDirectory)
    await suggestions.getByRole('button',{name:'据此起草 AI 规则 rejected-l1',exact:true}).click()
    await expect(modal.getByRole('checkbox',{name:'启用此规则',exact:true})).not.toBeChecked()
    await expect(modal.getByRole('textbox',{name:'匹配条件',exact:true})).toHaveValue('房租')
    await expect(modal).toContainText('来源于 L1 审批拒绝');await expect(modal).toContainText('原始发票与房租摘要不一致')
    assert.deepEqual(await page.evaluate(()=>window.__aiRules),oldRules)
    await captureReview('ai-rules-prefill-dialog',theme,p3dDirectory);await audit('rejected L1 disabled draft',true)
    await modal.getByRole('button',{name:'取消',exact:true}).click()
  }
  await suggestions.getByRole('button',{name:'据此起草 AI 规则 rejected-l1',exact:true}).click()
  await modal.getByRole('button',{name:'保存规则',exact:true}).click();await expect(modal).toHaveCount(0)
  const manualDraft=await page.evaluate(()=>window.__aiRules.find(r=>r.name.startsWith('[L1拒绝建议]')))
  assert.equal(manualDraft.is_enabled,0);assert.ok(manualDraft.action_text.includes('rejected-l1'));assert.ok(manualDraft.action_text.includes('原始发票与房租摘要不一致'))
  fs.writeFileSync(p3dDirectory+'/report.json',JSON.stringify({screenshots:screenshots.filter(p=>p.startsWith(p3dDirectory)),viewport:{width:1440,height:900},l1OnlyControls:true,approvalGrantSync:true,noAutomaticRuleSave:true,manualRuleSaveDisabled:true,sourceModuleInjection:true,realDatabaseWrites:false},null,2)+'\n')

  const previewContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await previewContext.grantPermissions(['local-network-access'],{origin:baseUrl})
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
  const previewCategories = await previewPage.evaluate(async companyId => {
    const { automationApi } = await import('/src/lib/api.ts')
    const results = []
    for (const failureCategory of ['recognition_failed', 'match_ambiguous', 'voucher_number_conflict']) {
      const created = await automationApi.createAutomationJob({ companyId, period: '2026-11', jobType: 'tax_profile_collection', sourceModule: '分类隔离验收', failureCategory })
      if (!created.success) throw new Error(created.error)
      const saved = await automationApi.updateAutomationJobStatus({ companyId, id: created.data.id, status: 'failed', expectedJob: created.data })
      if (!saved.success) throw new Error(saved.error)
      results.push([created.data.failureCategory, saved.data.failureCategory])
    }
    const invalid = await automationApi.createAutomationJob({ companyId, period: '2026-11', jobType: 'tax_profile_collection', sourceModule: '不应保存', failureCategory: 'invalid' })
    return { results, invalidRejected: !invalid.success }
  }, accountingLayoutData('enterprise').company.id)
  assert.deepEqual(previewCategories, { results: ['recognition_failed','match_ambiguous','voucher_number_conflict'].map(value => [value,value]), invalidRejected: true })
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
