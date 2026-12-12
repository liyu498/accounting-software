import assert from 'node:assert/strict'
import test from 'node:test'
const workflow=await import('../src/lib/periodEndWorkflow.js').catch(()=>null)
const scope={companyId:'c',periodId:'p',period:'2026-11'}
const period={id:'p',company_id:'c',period_year:2026,period_month:11,start_date:'2026-11-01',end_date:'2026-11-30',status:'open',closed_at:null,closed_by:null}
const voucher=index=>({id:'v'+index,company_id:'c',period_id:'p',voucher_number:'记'+index,voucher_date:'2026-11-12',status:'approved',total_debit:0.29,total_credit:0.29,is_deleted:0,is_settlement:0,settlement_rule_id:null,attachment_count:0,created_by:'实际记账人',created_at:'2026-11-12',entries:[]})
const rule={id:'r',company_id:'c',name:'本年损益',rule_type:'profit_loss',priority:10,is_enabled:1,source_formula:null,target_account_code:'3031',voucher_word_id:null,summary_template:null}
const check={code:'book',name:'账表核对',source:'来源',target:'目标',source_amount:0.29,target_amount:0.29,difference:0,status:'passed',detail:'独立控制结果'}
const foreign={...check,code:'foreign_currency_closing',name:'外币期末完整性',source_amount:0,target_amount:0,difference:0,available:true,detail:'按实际外币来源核对，无未处理差额'}
const reconciliation={company_id:'c',period_id:'p',accounting_system:'small_enterprise',checks:[check,foreign],passed_count:2,blocked_count:0,is_reconciled:true}
const trial={items:[],total_opening_debit:0,total_opening_credit:0,total_period_debit:0.29,total_period_credit:0.29,total_cumulative_debit:0.29,total_cumulative_credit:0.29,total_closing_debit:0.29,total_closing_credit:0.29,is_balanced:true}
const balance={period_id:'p',total_assets:0.29,total_liabilities:0,total_equity:0.29,is_balanced:true,items:[]}
function endpoint(changes={}){const calls=[];const all=changes.vouchers||Array.from({length:205},(_,index)=>voucher(index+1));return{calls,invoke:async(command,args)=>{
  calls.push({command,args})
  if(command==='get_accounting_periods')return changes.periods||[period]
  if(command==='query_vouchers'){if(changes.queryFailure)throw new Error('模拟分页失败');const page=args.input.page;return{vouchers:all.slice((page-1)*100,page*100),total:all.length,page,page_size:100}}
  if(command==='get_accounting_reconciliation'){if(changes.reconciliationFailure)throw new Error('模拟账表读取失败');return changes.reconciliation||reconciliation}
  if(command==='get_trial_balance')return changes.trial||trial
  if(command==='get_balance_sheet')return balance
  if(command==='get_settlement_rules')return changes.rules||[rule]
  if(command==='get_invoices'){if(changes.invoiceFailure)throw new Error('模拟发票读取失败');return changes.invoices||[]}
  if(command==='preview_settlement_rule')throw new Error(changes.previewError||'当前账期没有可结转的来源科目发生额')
  throw new Error('Unexpected period endpoint '+command)
}}}
test('period-end reads every voucher page and blocks a draft after the first 200 rows',async()=>{
  assert.ok(workflow,'period-end workflow missing');const vouchers=Array.from({length:205},(_,index)=>voucher(index+1));vouchers[204].status='draft';const source=endpoint({vouchers})
  const snapshot=await workflow.readPeriodEndSnapshot(scope,source.invoke,{closing:true});assert.equal(snapshot.vouchers.length,205);assert.deepEqual(source.calls.filter(row=>row.command==='query_vouchers').map(row=>row.args.input.page),[1,2,3])
  const result=workflow.closingChecklist(snapshot);assert.equal(result.canClose,false);assert.match(result.checks.find(row=>row.id==='vouchers').detail,/1.*草稿/)
})
test('period-end failure, foreign periods and damaged reports cannot become partial success',async()=>{
  assert.ok(workflow)
  for(const changes of [{queryFailure:true},{reconciliationFailure:true},{reconciliation:{...reconciliation,company_id:'foreign'}},{trial:{...trial,total_closing_debit:NaN}},{periods:[{...period,company_id:'foreign'}]},{reconciliation:{...reconciliation,checks:[],passed_count:0}},{reconciliation:{...reconciliation,checks:[{...check,target_amount:0.28,difference:0.01}]}}])await assert.rejects(workflow.readPeriodEndSnapshot(scope,endpoint(changes).invoke,{closing:true}))
  await assert.rejects(workflow.readPeriodEndSnapshot(scope,endpoint({invoiceFailure:true}).invoke,{risk:true}),/发票读取失败/)
})
test('closing distinguishes no activity, preview failures, duplicate settlement vouchers and readonly periods',async()=>{
  assert.ok(workflow)
  const none=await workflow.readPeriodEndSnapshot(scope,endpoint().invoke,{closing:true});assert.equal(none.settlements[0].status,'no_activity');assert.equal(workflow.closingChecklist(none).canClose,true)
  const broken=await workflow.readPeriodEndSnapshot(scope,endpoint({previewError:'读取来源失败'}).invoke,{closing:true});assert.equal(broken.settlements[0].status,'invalid');assert.equal(workflow.closingChecklist(broken).canClose,false)
  const all=[{...voucher(1),is_settlement:1,settlement_rule_id:'r'},{...voucher(2),is_settlement:1,settlement_rule_id:'r'}];const duplicates=await workflow.readPeriodEndSnapshot(scope,endpoint({vouchers:all}).invoke,{closing:true});assert.equal(duplicates.settlements[0].status,'invalid')
  const closed=endpoint({periods:[{...period,status:'closed'}]});const historical=await workflow.readPeriodEndSnapshot(scope,closed.invoke,{closing:true});assert.equal(workflow.closingChecklist(historical).canClose,false);assert.ok(!closed.calls.some(row=>row.command==='preview_settlement_rule'))
})
test('earlier open periods and inconsistent trial or statement controls block closing',async()=>{
  assert.ok(workflow)
  const older={...period,id:'old',period_month:10,start_date:'2026-10-01',end_date:'2026-10-31'}
  const snapshot=await workflow.readPeriodEndSnapshot(scope,endpoint({periods:[period,older]}).invoke,{closing:true});assert.equal(workflow.closingChecklist(snapshot).canClose,false)
  const unbalanced=await workflow.readPeriodEndSnapshot(scope,endpoint({trial:{...trial,total_closing_credit:0.28}}).invoke,{closing:true});assert.equal(workflow.closingChecklist(unbalanced).checks.find(row=>row.id==='trial').status,'blocked')
})
test('risk groups empty sources without inventing passed checks or invoice closing blockers',async()=>{
  assert.ok(workflow)
  const invoice={id:'inv',company_id:'c',period_id:'p',invoice_type:'input',invoice_no:'INV1',invoice_date:'2026-10-01',amount:1,tax_amount:0,total_amount:1,status:'rejected',voucher_id:null,seller_name:'实际销售方',buyer_name:null,created_at:'2026-11-01',updated_at:'2026-11-01'}
  const snapshot=await workflow.readPeriodEndSnapshot(scope,endpoint({vouchers:[],invoices:[invoice]}).invoke,{risk:true});const risks=workflow.periodRiskFindings(snapshot)
  assert.equal(risks.find(row=>row.id==='invoice-inv').blocksClosing,false);assert.equal(risks.filter(row=>row.category==='凭证'&&row.status==='empty').length,2)
  assert.ok(!risks.some(row=>row.category==='凭证'&&row.status==='passed'))
})
test('unavailable controls show unknown monetary values and retain the actual reason',async()=>{
  assert.ok(workflow)
  const unavailable={...check,available:false,status:'blocked',source_amount:0,target_amount:0,difference:1,detail:'当前环境缺少完整账簿'}
  const snapshot=await workflow.readPeriodEndSnapshot(scope,endpoint({reconciliation:{...reconciliation,checks:[unavailable],passed_count:0,blocked_count:1,is_reconciled:false}}).invoke,{risk:true})
  const row=workflow.periodRiskFindings(snapshot).find(row=>row.id==='control-book');assert.equal(row.amount,null);assert.equal(row.difference,null);assert.match(row.detail,/缺少完整账簿/);assert.equal(row.blocksClosing,true)
})
test('foreign-currency closing has its own actionable check and keeps unknown amounts unknown',async()=>{
  const fx={...check,code:'foreign_currency_closing',name:'外币期末完整性',available:false,status:'blocked',source_amount:0,target_amount:0,difference:0,detail:'历史原币缺失，不能自动反推'}
  const snapshot=await workflow.readPeriodEndSnapshot(scope,endpoint({reconciliation:{...reconciliation,checks:[fx],passed_count:0,blocked_count:1,is_reconciled:false}}).invoke,{closing:true,risk:true})
  const row=workflow.closingChecklist(snapshot).checks.find(row=>row.id==='foreign-currency')
  assert.ok(row,'foreign currency must not be hidden inside a generic report check')
  assert.equal(row.status,'blocked');assert.equal(row.value,null);assert.equal(row.path,'/settings/currencies?view=revaluation')
  const risk=workflow.periodRiskFindings(snapshot).find(row=>row.id==='control-foreign_currency_closing')
  assert.equal(risk.path,row.path);assert.equal(risk.amount,null);assert.equal(risk.blocksClosing,true)
})
test('a missing foreign-currency control cannot make an otherwise balanced closing checklist pass',async()=>{
  const snapshot=await workflow.readPeriodEndSnapshot(scope,endpoint({reconciliation:{...reconciliation,checks:[check],passed_count:1}}).invoke,{closing:true,risk:true})
  assert.equal(workflow.closingChecklist(snapshot).canClose,false)
  assert.match(workflow.closingChecklist(snapshot).checks.find(row=>row.id==='foreign-currency').detail,/未取数/)
  assert.equal(workflow.periodRiskFindings(snapshot).find(row=>row.id==='control-foreign_currency_closing').status,'blocked')
})
test('period-end validates dates, money and scoped invoice rows rather than trusting truthy flags',async()=>{
  assert.ok(workflow)
  for(const changes of [{periods:[{...period,end_date:'2026-11-31'}]},{vouchers:[{...voucher(1),total_debit:Infinity}]},{invoices:[{id:'x',company_id:'foreign'}]}])await assert.rejects(workflow.readPeriodEndSnapshot(scope,endpoint(changes).invoke,{risk:true}))
})

test('period-end preserves red and zero-net signed voucher totals without inventing balance risks',async()=>{
  const vouchers=[{...voucher(1),total_debit:-0.29,total_credit:-0.29},{...voucher(2),total_debit:0,total_credit:0}]
  const snapshot=await workflow.readPeriodEndSnapshot(scope,endpoint({vouchers}).invoke,{closing:true,risk:true})
  assert.equal(snapshot.vouchers[0].total_debit,-0.29)
  assert.equal(workflow.closingChecklist(snapshot).canClose,true)
  assert.ok(!workflow.periodRiskFindings(snapshot).some(row=>row.blocksClosing))
  const broken=await workflow.readPeriodEndSnapshot(scope,endpoint({vouchers:[{...vouchers[0],total_credit:-0.28}]}).invoke,{risk:true})
  assert.equal(workflow.periodRiskFindings(broken).find(row=>row.id==='voucher-balance-v1').difference,-0.01)
})

test('settlement preview validates actual lines, totals and scope before allowing draft generation',()=>{
  const preview={ruleId:'r',periodId:'p',periodLabel:'2026-11',voucherDate:'2026-11-30',voucherWordId:'word',voucherWordName:'记',targetAccountCode:'3031',summary:'实际预览',entries:[{accountCode:'5001',accountName:'收入',direction:'debit',amount:0.29,summary:'实际预览'},{accountCode:'3031',accountName:'本年利润',direction:'credit',amount:0.29,summary:'实际预览'}],totalDebit:0.29,totalCredit:0.29,totalAmount:0.29}
  assert.equal(workflow.validateEndPreview(preview,rule,period),preview)
  for(const change of [{periodId:'foreign'},{totalCredit:0.28},{totalAmount:NaN},{entries:[preview.entries[0],{...preview.entries[1],amount:0.28}]},{entries:[preview.entries[0],{...preview.entries[1],direction:'invalid'}]}])assert.throws(()=>workflow.validateEndPreview({...preview,...change},rule,period))
  const aux={...preview,entries:preview.entries.map(e=>({...e,auxiliaryItems:[{auxiliary_category_id:'department',auxiliary_item_id:'fin'}],auxiliaryLabel:'部门 / 财务部'}))}
  assert.equal(workflow.validateEndPreview(aux,rule,period),aux)
  for(const values of [[{}],[{auxiliary_category_id:'department',auxiliary_item_id:'fin'},{auxiliary_category_id:'department',auxiliary_item_id:'other'}]])assert.throws(()=>workflow.validateEndPreview({...aux,entries:[{...aux.entries[0],auxiliaryItems:values},aux.entries[1]]},rule,period),/辅助/)
})
