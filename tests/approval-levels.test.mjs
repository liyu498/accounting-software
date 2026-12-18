import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { pathToFileURL } from 'node:url'
const root=process.cwd(), read=file=>fs.readFileSync(path.join(root,file),'utf8')
const json=read('src/lib/agentActionPolicies.json')
const asModule=source=>'data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64')
const policyUrl=asModule(read('src/lib/approvalPolicy.ts').replace("import policyJson from './agentActionPolicies.json?raw'",'const policyJson='+JSON.stringify(json)))
const policy=await import(policyUrl)
const preview=await import(asModule(read('src/lib/approvalPreview.ts').replace("from './approvalPolicy'",`from '${policyUrl}'`).replace("from './auditLogWorkflow.js'",`from '${pathToFileURL(path.join(root,'src/lib/auditLogWorkflow.js'))}'`)))
const create=(code='suggest_voucher_draft')=>({company_id:'a',period:'2026-12',period_id:'p',action_code:code,target_ids_json:'["target"]',summary_json:'{"count":1}',evidence_refs_json:'["invoice-ref"]',snapshot_fingerprint:'source-v1'})
const decision=(row,overrides={})=>({id:row.id,expected_company_id:row.company_id,expected_period:row.period,expected_snapshot_fingerprint:row.snapshot_fingerprint,decision:'approved',...overrides})
function fixture(){
  const values=new Map(),storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)}
  const context={actor:'实际预览审批人',check:(company)=>{if(company&&company!=='a')throw Error('无权访问账套')},period:(company,label,id)=>{if(company!=='a'||label!=='2026-12'||id!=='p')throw Error('期间不一致')},targets:()=>{}}
  return {storage,values,context,call:(command,input)=>preview.approvalPreview(storage,command,input,context)}
}
test('Rust and frontend use one 17-action policy source and local exports remain L0',()=>{
  const table=JSON.parse(json)
  assert.deepEqual(table,policy.agentActionPolicies)
  assert.match(read('src-tauri/src/commands/approvals.rs'),/include_str!\("\.\.\/\.\.\/\.\.\/src\/lib\/agentActionPolicies.json"\)/)
  assert.deepEqual(['L0','L1','L2','L3'].map(level=>table.filter(p=>p.authorizationLevel===level).length),[4,2,7,4])
  const expected={L0:['query_invoices','query_bank_transactions','query_ledgers_and_reports','export_local_report'],L1:['suggest_voucher_draft','suggest_invoice_bank_matching'],L2:['approve_voucher','reverse_approve_voucher','reverse_voucher','restore_voucher','close_period','reopen_period','agency_batch_close_period'],L3:['submit_tax_declaration','permanent_delete_voucher','delete_company_vouchers','deliver_external_report']}
  for(const [level,codes] of Object.entries(expected))assert.deepEqual(table.filter(p=>p.authorizationLevel===level).map(p=>p.actionCode).sort(),codes.sort())
  assert.equal(policy.isLocalExportWithoutApproval('export_local_report'),true)
  assert.equal(policy.getAgentActionPolicy('deliver_external_report').authorizationLevel,'L3')
  for(const p of table){assert.equal(p.supportsSimilarDraft,p.authorizationLevel==='L1');assert.equal(p.requiresSecondConfirmation,p.authorizationLevel==='L3')}
  const changed=structuredClone(table);changed[16].authorizationLevel='L1';assert.throws(()=>policy.validateAgentPolicies(changed),/定级/)
  assert.throws(()=>policy.getAgentActionPolicy('unknown'),/编码/)
})
test('L2 and L3 never permit similar-draft grants at compile time',()=>{
  const virtual=path.join(root,'output','approval-type-check.ts')
  const source=`import type {DecideApprovalInput} from '${path.join(root,'src/lib/approvalPolicy').replaceAll('\\','/')}';
    const context={id:'r',expectedCompanyId:'a',expectedPeriod:'2026-12',expectedSnapshotFingerprint:'source'};
    const valid1:DecideApprovalInput={...context,authorizationLevel:'L1',decision:'approved',allowSimilarDraft:true};
    const valid3:DecideApprovalInput={...context,authorizationLevel:'L3',decision:'approved',secondConfirmation:true};
    // @ts-expect-error L3 can never grant similar drafts
    const invalid3:DecideApprovalInput={...context,authorizationLevel:'L3',decision:'approved',secondConfirmation:true,allowSimilarDraft:true};
    // @ts-expect-error L2 can never grant similar drafts
    const invalid2:DecideApprovalInput={...context,authorizationLevel:'L2',decision:'approved',allowSimilarDraft:true};
    // @ts-expect-error rejection cannot grant similar drafts
    const invalidRejection:DecideApprovalInput={...context,authorizationLevel:'L1',decision:'rejected',allowSimilarDraft:true};
    // @ts-expect-error L3 approval requires a second confirmation
    const missingConfirmation:DecideApprovalInput={...context,authorizationLevel:'L3',decision:'approved'};
    // @ts-expect-error there is no unrestricted policy option
    const always:DecideApprovalInput={...context,authorizationLevel:'L3',decision:'approved',secondConfirmation:true,always_allow:true};`
  const options={noEmit:true,strict:true,skipLibCheck:true,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,moduleResolution:ts.ModuleResolutionKind.Bundler,types:[]}
  const host=ts.createCompilerHost(options),readFile=host.readFile.bind(host),fileExists=host.fileExists.bind(host)
  host.readFile=file=>file===virtual?source:readFile(file);host.fileExists=file=>file===virtual||fileExists(file)
  const original=host.getSourceFile.bind(host);host.getSourceFile=(file,language,...args)=>file===virtual?ts.createSourceFile(file,source,language,true):original(file,language,...args)
  const program=ts.createProgram([virtual,path.join(root,'src/env.d.ts')],options,host)
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d=>ts.flattenDiagnosticMessageText(d.messageText,'\n')),[])
})
test('preview creates derived agent-only records, rejects L0 and forged metadata',()=>{
  const f=fixture()
  assert.equal(f.call('get_agent_action_policies',{}).length,17)
  for(const raw of [create('export_local_report'),{...create(),authorization_level:'L1'},{...create(),initiator_kind:'human'},{...create(),created_by:'forged'},{...create(),summary_json:'{"rows":[1]}'},{...create(),period_id:'foreign'},{...create(),company_id:'b'},{...create(),target_ids_json:'["a","a"]'}])assert.throws(()=>f.call('create_approval_record',{input:raw}))
  const row=f.call('create_approval_record',{input:create()})
  assert.equal(row.created_by,f.context.actor);assert.equal(row.authorization_level,'L1');assert.equal(row.allow_similar_draft,0);assert.equal(row.status,'pending')
  assert.throws(()=>f.call('get_approval_records',{companyId:'b'}),/账套/)
  assert.equal(f.call('get_approval_records',{companyId:'a',status:'pending'}).length,1)
})
test('preview decisions enforce exact context, per-level grants and L3 confirmation',()=>{
  for(const code of ['suggest_voucher_draft','approve_voucher','deliver_external_report']){
    const f=fixture(),row=f.call('create_approval_record',{input:create(code)})
    for(const change of [{expected_company_id:'b'},{expected_period:'2026-11'},{expected_snapshot_fingerprint:'stale'},{always_allow:true}])assert.throws(()=>f.call('decide_approval_record',{input:decision(row,change)}))
    if(row.authorization_level!=='L1')assert.throws(()=>f.call('decide_approval_record',{input:decision(row,{allow_similar_draft:true,second_confirmation:true})}))
    if(row.authorization_level==='L3')assert.throws(()=>f.call('decide_approval_record',{input:decision(row)}),/二次确认/)
    const saved=f.call('decide_approval_record',{input:decision(row,{allow_similar_draft:row.authorization_level==='L1',second_confirmation:row.authorization_level==='L3'})})
    assert.equal(saved.status,'approved');assert.equal(saved.decided_by,f.context.actor)
    assert.throws(()=>f.call('decide_approval_record',{input:decision(row,{second_confirmation:true})}),/状态/)
  }
})
test('L1 rejection retains the reason and records a suggestion without changing live rules',()=>{
  const f=fixture(),key='accounting-preview-agency-data-v1'
  f.storage.setItem(key,JSON.stringify({matchingRules:[{id:'active',condition:'unchanged'}],contracts:[{id:'retain'}]}))
  const row=f.call('create_approval_record',{input:create()})
  assert.throws(()=>f.call('decide_approval_record',{input:decision(row,{decision:'rejected',decision_reason:' '})}),/原因/)
  const saved=f.call('decide_approval_record',{input:decision(row,{decision:'rejected',decision_reason:' 不采用 '})})
  assert.equal(saved.rule_suggestion_status,'pending_review');assert.equal(saved.decision_reason,'不采用')
  const stored=JSON.parse(f.storage.getItem(key));assert.deepEqual(stored.matchingRules,[{id:'active',condition:'unchanged'}]);assert.deepEqual(stored.contracts,[{id:'retain'}])
  assert.equal(stored.operationAuditLogs.length,2);assert.equal(stored.operationAuditLogs[0].object_ref,row.id)
  assert.equal(JSON.parse(stored.operationAuditLogs[0].detail).decision_reason,'不采用')
})
test('preview atomic storage preserves approvals and audit on quota and readback failures',()=>{
  const f=fixture(),key='accounting-preview-agency-data-v1',row=f.call('create_approval_record',{input:create()}),before=f.storage.getItem(key),write=f.storage.setItem
  f.storage.setItem=()=>{throw Error('QuotaExceeded')}
  assert.throws(()=>f.call('decide_approval_record',{input:decision(row)}),/QuotaExceeded/);assert.equal(f.storage.getItem(key),before)
  let changed=false
  f.storage.setItem=(k,v)=>{if(!changed){changed=true;write(k,'{}')}else write(k,v)}
  assert.throws(()=>f.call('decide_approval_record',{input:decision(row)}),/回读/);assert.equal(f.storage.getItem(key),before)
})
test('preview rechecks permissions and rejects corrupt record identity without mutating storage',()=>{
  const f=fixture(),key='accounting-preview-agency-data-v1',row=f.call('create_approval_record',{input:create()}),before=f.storage.getItem(key)
  f.context.check=()=>{throw Error('权限已撤销')}
  assert.throws(()=>f.call('decide_approval_record',{input:decision(row)}),/权限/)
  assert.equal(f.storage.getItem(key),before)
  for(const [field,value] of [['id',42],['created_by',true],['created_at',{}],['decision_reason',20]])assert.throws(()=>policy.mapApprovalRecord({...row,[field]:value}))
  assert.throws(()=>policy.validateApprovalDecisionReason('rejected',' '),/原因/)
  assert.equal(policy.validateApprovalDecisionReason('rejected',' 不符合依据 '),'不符合依据')
})
test('ordinary browser preview saves preserve the new approval namespace without coercing corruption',()=>{
  const parsed=ts.createSourceFile('tauri.ts',read('src/lib/tauri.ts'),ts.ScriptTarget.Latest,true)
  const functions=parsed.statements.filter(node=>ts.isFunctionDeclaration(node)&&['loadBrowserAgencyPreviewData','emptyBrowserAgencyPreviewData'].includes(node.name?.text)).map(node=>node.getText(parsed)).join('\n')
  assert.equal(functions.length>0,true)
  const source=`const AGENCY_PREVIEW_STORAGE_KEY='accounting-preview-agency-data-v1';function browserStorage(){return storage};${functions};return loadBrowserAgencyPreviewData()`
  const load=new Function('storage',ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText)
  const f=fixture(),key='accounting-preview-agency-data-v1',row=f.call('create_approval_record',{input:create()})
  const data=load(f.storage);data.contracts.push({id:'ordinary-save'})
  f.storage.setItem(key,JSON.stringify(data))
  assert.deepEqual(f.call('get_approval_records',{companyId:'a'}),[row])
  f.storage.setItem(key,JSON.stringify({...data,approvalRecords:'corrupt'}))
  assert.equal(load(f.storage).approvalRecords,'corrupt')
  assert.throws(()=>f.call('get_approval_records',{companyId:'a'}),/存储损坏/)
})
test('SQL guards cover audit deletion/update/replacement and immutable approval snapshots',()=>{
  const db=read('src-tauri/src/db.rs')
  for(const token of ['trg_operation_audit_logs_no_delete','trg_operation_audit_logs_no_update','trg_operation_audit_logs_no_replace','trg_approval_records_no_delete','trg_approval_records_single_decision','trg_approval_records_no_replace'])assert.ok(db.includes(token))
  for(const key of ['id','company_id','period','period_id','action_code','authorization_level','initiator_kind','target_ids_json','summary_json','evidence_refs_json','snapshot_fingerprint','created_by','created_at'])assert.ok(db.includes('NEW.'+key+' IS NOT OLD.'+key))
  assert.doesNotMatch(read('src-tauri/src/commands/approvals.rs'),/UPDATE matching_rules|INSERT INTO matching_rules|DELETE FROM matching_rules/)
})
test('L1 policy mapping rejects non-L1, wrong flags and missing provenance',()=>{
  assert.deepEqual(policy.L1_AGENT_ACTION_CODES,['suggest_voucher_draft','suggest_invoice_bank_matching'])
  const raw={company_id:'a',action_code:'suggest_voucher_draft',enabled:false,updated_by:null,updated_at:null}
  assert.equal(policy.mapAgentL1AutoAllowPolicy(raw).enabled,false)
  for(const changes of [{action_code:'export_local_report'},{action_code:'approve_voucher'},{action_code:'submit_tax_declaration'},{enabled:1},{enabled:true},{company_id:''}])assert.throws(()=>policy.mapAgentL1AutoAllowPolicy({...raw,...changes}))
})
test('preview L1 policy toggles persist with audit and prohibit higher-level overrides',()=>{
  const f=fixture(),get=()=>f.call('get_agent_l1_auto_allow_policies',{companyId:'a'})
  assert.equal(get().length,2);assert.ok(get().every(row=>row.enabled===false&&row.updated_by===null))
  for(const enabled of [true,false]){
    f.call('set_agent_l1_auto_allow_policy',{input:{company_id:'a',action_code:'suggest_voucher_draft',enabled}})
    assert.equal(get()[0].enabled,enabled);assert.equal(get()[0].updated_by,f.context.actor)
  }
  const before=f.storage.getItem('accounting-preview-agency-data-v1')
  for(const action_code of policy.agentActionPolicies.filter(p=>p.authorizationLevel!=='L1').map(p=>p.actionCode))assert.throws(()=>f.call('set_agent_l1_auto_allow_policy',{input:{company_id:'a',action_code,enabled:true}}),/仅 L1/)
  assert.equal(f.storage.getItem('accounting-preview-agency-data-v1'),before)
  assert.throws(()=>f.call('get_agent_l1_auto_allow_policies',{companyId:'b'}),/账套/)
  const logs=JSON.parse(before).operationAuditLogs
  assert.equal(logs.length,2);assert.equal(logs[0].module_name,'智能体授权');assert.equal(logs[0].risk_level,'medium');assert.equal(logs[0].object_ref,'a:suggest_voucher_draft')
  f.context.check=(_company,_resource,action)=>{if(action==='edit')throw Error('只有查看权限')}
  assert.equal(get().length,2)
  assert.throws(()=>f.call('set_agent_l1_auto_allow_policy',{input:{company_id:'a',action_code:'suggest_voucher_draft',enabled:true}}),/查看权限/)
  assert.equal(f.storage.getItem('accounting-preview-agency-data-v1'),before)
})
test('preview L1 approval updates the policy atomically and ordinary saves preserve it',()=>{
  const f=fixture(),key='accounting-preview-agency-data-v1',row=f.call('create_approval_record',{input:create()}),before=f.storage.getItem(key),write=f.storage.setItem
  f.storage.setItem=()=>{throw Error('QuotaExceeded')}
  assert.throws(()=>f.call('decide_approval_record',{input:decision(row,{allow_similar_draft:true})}),/QuotaExceeded/)
  assert.equal(f.storage.getItem(key),before)
  f.storage.setItem=write
  f.call('decide_approval_record',{input:decision(row,{allow_similar_draft:true})})
  assert.equal(f.call('get_agent_l1_auto_allow_policies',{companyId:'a'})[0].enabled,true)
  assert.match(read('src/lib/tauri.ts'),/agentL1Policies: parsed\.agentL1Policies/)
  const saved=f.storage.getItem(key)
  f.context.check=(_company,_resource,action)=>{if(action==='edit')throw Error('只读')}
  assert.throws(()=>f.call('set_agent_l1_auto_allow_policy',{input:{company_id:'a',action_code:'suggest_invoice_bank_matching',enabled:true}}),/只读/)
  assert.equal(f.storage.getItem(key),saved)
})
test('rejected L1 suggestion drafts keep original reasons and always start disabled',()=>{
  const f=fixture(),row=f.call('create_approval_record',{input:{...create(),summary_json:'{"keyword":"房租","counterparty":"原始供应商"}'}})
  const saved=policy.mapApprovalRecord(f.call('decide_approval_record',{input:decision(row,{decision:'rejected',decision_reason:'原发票税率错误，待人工复核'})}))
  const draft=policy.draftRuleFromL1Rejection(saved)
  assert.equal(draft.isEnabled,false);assert.equal(draft.keyword,'房租');assert.ok(draft.notes.includes(saved.id));assert.ok(draft.notes.includes(saved.decisionReason))
  assert.equal(policy.draftRuleFromL1Rejection({...saved,summary:{}}).keyword,'')
  assert.throws(()=>policy.draftRuleFromL1Rejection({...saved,authorizationLevel:'L2'}))
  assert.throws(()=>policy.draftRuleFromL1Rejection({...saved,status:'approved'}))
  assert.match(read('src/App.tsx'),/pathname:'\/agency\/permissions', search:location.search, hash:location.hash/)
})
