import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
const workflow=await import('../src/lib/agencyClosingWorkflow.js').catch(()=>null)
const fp='a'.repeat(64)
test('agency batch period is an explicit canonical month, not an inferred company or current date',()=>{
  assert.ok(workflow?.normalizeAgencyBatchPeriod)
  assert.equal(workflow.normalizeAgencyBatchPeriod('2026-02'),'2026-02')
  for(const value of [null,'','2026-13','2026-2','0000-01','2026-02-01',' 2026-02'])assert.equal(workflow.normalizeAgencyBatchPeriod(value),'')
})
test('batch task selection rejects wrong-period, duplicate and malformed native task lists',()=>{
  const task=data().task
  assert.deepEqual(workflow.validateAgencyClosingTasks([task],'2026-02'),[task])
  for(const rows of [[{...task,period:'2026-03'}],[task,task],[{...task,status:'unknown'}],[{...task,requires_approval:true}]])assert.throws(()=>workflow.validateAgencyClosingTasks(rows,'2026-02'))
})
function data(status='awaiting_approval'){
  const checks=['sequence','drafts','closing_trial','settlement','foreign_currency_closing'].map(code=>({code,name:code,status:'passed',detail:'实际检查',amount:null,target_amount:null,difference:null,path:'/period-closing'}))
  const row={company_id:'a',company_code:'A',company_name:'甲企业',period_id:'a-feb',can_close:true,source_fingerprint:fp,checks}
  const blocked={company_id:'b',company_code:'B',company_name:'乙企业',period_id:null,can_close:false,source_fingerprint:null,checks:[{...checks[0],code:'period',status:'blocked',detail:'当前账期不存在'}]}
  const report={task_id:'task',period:'2026-02',companies:[row,blocked],fingerprint:fp}
  return{task:{id:'task',task_type:'closing_precheck',task_name:'批量结账预检',period:'2026-02',customer_scope:'待结账客户',status,requires_approval:1,progress_current:2,progress_total:2,result_summary:'通过1户',operator:'实际复核人',created_at:'2026-02-28',updated_at:'2026-02-28'},current:report,snapshot:{task_id:'task',version:1,report:structuredClone(report),checked_by:'实际预检人',checked_at:'2026-02-28'},fresh:true,running:false,logs:[],results:report.companies.map((c,i)=>({id:'item'+i,task_id:'task',company_id:c.company_id,period_id:c.period_id,status:c.can_close?'prechecked':'blocked'}))}
}
test('batch closing actions require a real fresh per-company financial snapshot',()=>{
  assert.ok(workflow,'agency closing workflow missing')
  const context=workflow.validateAgencyClosingContext(data(),'task','2026-02')
  assert.deepEqual(workflow.agencyClosingActions(context),{canPrecheck:true,canApprove:true,canExecute:false,canResume:false,passing:1,blocked:1})
  const legacy=data('prechecked');legacy.snapshot=null;legacy.fresh=false
  assert.equal(workflow.agencyClosingActions(workflow.validateAgencyClosingContext(legacy,'task','2026-02')).canExecute,false)
  const changed=data('prechecked');changed.current.fingerprint='b'.repeat(64);changed.fresh=false
  assert.equal(workflow.agencyClosingActions(workflow.validateAgencyClosingContext(changed,'task','2026-02')).canExecute,false)
})
test('batch closing rejects missing control evidence, forged freshness, scope and numeric readback',()=>{
  assert.ok(workflow)
  for(const change of [c=>c.task.period='2026-03',c=>c.current.task_id='foreign',c=>c.current.companies[0].checks[0].status='blocked',c=>c.current.companies[0].checks=[],c=>c.current.companies[0].checks[0].amount=NaN,c=>c.current.companies.push(c.current.companies[0]),c=>c.current.fingerprint='b'.repeat(64),c=>c.snapshot.version=0,c=>c.results=[],c=>c.results[1].status='completed']){
    const c=data();change(c);assert.throws(()=>workflow.validateAgencyClosingContext(c,'task','2026-02'))
  }
})
test('batch closing export keeps unknown amounts blank and separates saved from current evidence',()=>{
  assert.ok(workflow)
  const c=data();c.current.fingerprint='b'.repeat(64);c.fresh=false;c.current.companies[0].checks[0].detail='本次来源变化'
  const rows=workflow.agencyClosingExportRows(workflow.validateAgencyClosingContext(c,'task','2026-02'),false)
  assert.equal(rows.length,6);assert.equal(rows[0][0],'甲企业');assert.equal(rows[0][6],'本次来源变化');assert.deepEqual(rows[0].slice(7,10),['','',''])
  assert.equal(workflow.agencyClosingExportRows(c,true)[0][6],'实际检查')
})
test('interrupted closing can resume only outside an active native run, retaining saved scope',()=>{
  const c=data('processing');c.running=false;c.fresh=false;c.current.fingerprint='b'.repeat(64);c.results[0].status='processing'
  assert.equal(workflow.agencyClosingActions(workflow.validateAgencyClosingContext(c,'task','2026-02')).canResume,true)
  c.running=true;assert.equal(workflow.agencyClosingActions(c).canResume,false)
  c.running=false;c.snapshot=null;assert.equal(workflow.agencyClosingActions(c).canResume,false)
})
test('rejected financial snapshots remain readable but cannot execute or resume',()=>{
  const c=workflow.validateAgencyClosingContext(data('blocked'),'task','2026-02')
  assert.equal(workflow.agencyClosingActions(c).canExecute,false)
  assert.equal(workflow.agencyClosingActions(c).canResume,false)
  c.task.status='completed';assert.throws(()=>workflow.validateAgencyClosingContext(c,'task','2026-02'))
})
test('closing approval selection never accepts empty, blocked, duplicate or unknown companies',()=>{
  const c=data()
  assert.deepEqual(workflow.validateAgencyClosingSelection(c.snapshot.report,['a']),['a'])
  for(const ids of [[],['a','a'],['b'],['unknown'],['a','b']])assert.throws(()=>workflow.validateAgencyClosingSelection(c.snapshot.report,ids))
})
test('excluded passing companies remain terminal and are exported verbatim without enabling an empty execution',()=>{
  const c=data('prechecked')
  Object.assign(c.results[0],{status:'excluded',result_summary:'审批时人工排除，本次不结账',error_message:null})
  const checked=workflow.validateAgencyClosingContext(c,'task','2026-02')
  assert.equal(workflow.agencyClosingActions(checked).canExecute,false)
  assert.equal(workflow.agencyClosingExportRows(checked,true)[0][14],'excluded')
  c.task.status='processing';assert.equal(workflow.agencyClosingActions(c).canResume,false)
  c.task.status='awaiting_approval';assert.throws(()=>workflow.validateAgencyClosingContext(c,'task','2026-02'))
  c.task.status='prechecked';c.results[1].status='excluded';assert.throws(()=>workflow.validateAgencyClosingContext(c,'task','2026-02'))
})
test('agency result inspection labels an excluded item as terminal rather than pending',async()=>{
  const source=readFileSync(new URL('../src/pages/agency/AgencyModulePage.tsx',import.meta.url),'utf8')
  const ast=ts.createSourceFile('AgencyModulePage.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
  const declaration=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='mapAgencyBatchTaskStatus')
  assert.ok(declaration)
  const compiled=ts.transpileModule('export '+declaration.getText(ast),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText
  const {mapAgencyBatchTaskStatus}=await import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'))
  assert.equal(mapAgencyBatchTaskStatus('excluded'),'已排除')
  assert.equal(mapAgencyBatchTaskStatus('prechecked'),'待处理')
  assert.equal(mapAgencyBatchTaskStatus('completed'),'已完成')
  assert.equal(mapAgencyBatchTaskStatus('blocked'),'异常')
})
