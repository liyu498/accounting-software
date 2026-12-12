import Decimal from 'decimal.js'
import { moneyDifference } from './financialSourceValidation.js'
import { readAllVoucherPages } from './voucherListData.js'

const text=value=>typeof value==='string'&&Boolean(value.trim())
const finite=value=>typeof value==='number'&&Number.isFinite(value)&&Math.abs(value)<=1e15
const cleanError=error=>String(error).replace(/^Error:\s*/,'')
function date(value){const parsed=new Date(value+'T00:00:00Z');if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==value||value.startsWith('0000'))throw new Error('期末检查日期无效')}
export function validateEndPeriod(row,companyId){
  if(!row||!text(row.id)||row.company_id!==companyId)throw new Error('会计期间不属于当前账套')
  if(!Number.isInteger(row.period_year)||row.period_year<1||row.period_year>9999||!Number.isInteger(row.period_month)||row.period_month<1||row.period_month>12||!['open','closed'].includes(row.status))throw new Error('会计期间年月或状态无效')
  const label=String(row.period_year).padStart(4,'0')+'-'+String(row.period_month).padStart(2,'0');date(row.start_date);date(row.end_date)
  if(row.start_date!==label+'-01'||row.end_date.slice(0,7)!==label||new Date(row.end_date+'T00:00:00Z').getUTCDate()!==new Date(Date.UTC(row.period_year,row.period_month,0)).getUTCDate())throw new Error('会计期间起止日期无效')
  return label
}
function validateVouchers(rows,scope){
  for(const row of rows){if(row.company_id!==scope.companyId||row.period_id!==scope.periodId||!text(row.voucher_number)||!['draft','approved','reversed','error'].includes(row.status)||![row.total_debit,row.total_credit].every(finite))throw new Error('凭证金额、状态或所属范围无效');date(row.voucher_date);if(row.voucher_date.slice(0,7)!==scope.period)throw new Error('凭证日期不属于当前账期')}
  return rows.filter(row=>row.is_deleted!==1)
}
function validateInvoices(rows,scope){
  if(!Array.isArray(rows)||new Set(rows.map(row=>row?.id)).size!==rows.length)throw new Error('发票标识无效或重复')
  for(const row of rows){if(!text(row.id)||row.company_id!==scope.companyId||row.period_id!==scope.periodId||!text(row.invoice_no)||!['input','output'].includes(row.invoice_type)||!['pending','verified','matched','rejected'].includes(row.status)||![row.amount,row.tax_amount,row.total_amount].every(finite)||row.amount<=0||row.tax_amount<0||moneyDifference(new Decimal(row.amount).plus(row.tax_amount).toNumber(),row.total_amount)!==0)throw new Error('发票金额、状态或所属范围无效');date(row.invoice_date)}return rows
}
export function validateEndReconciliation(row,scope){
  if(!row||row.company_id!==scope.companyId||row.period_id!==scope.periodId||!Array.isArray(row.checks)||!row.checks.length||new Set(row.checks.map(check=>check.code)).size!==row.checks.length)throw new Error('账表勾稽结果缺失或不属于当前账套/账期')
  for(const check of row.checks){if(![check.code,check.name,check.source,check.target,check.detail].every(text)||!['passed','blocked'].includes(check.status)||![check.source_amount,check.target_amount,check.difference].every(finite)||(check.available!==undefined&&typeof check.available!=='boolean')||(check.available===false&&check.status==='passed')||(check.status==='passed'&&(moneyDifference(check.source_amount,check.target_amount)!==0||moneyDifference(check.difference,0)!==0)))throw new Error('账表控制检查字段或状态无效')}
  const passed=row.checks.filter(check=>check.status==='passed').length;const blocked=row.checks.length-passed
  if(row.passed_count!==passed||row.blocked_count!==blocked||row.is_reconciled!==(blocked===0))throw new Error('账表勾稽汇总与检查结果不一致');return row
}
function validateTrial(row){
  if(!row||!Array.isArray(row.items)||typeof row.is_balanced!=='boolean'||!['opening','period','cumulative','closing'].every(group=>['debit','credit'].every(side=>finite(row['total_'+group+'_'+side]))))throw new Error('试算结果金额或字段无效');return row
}
function validateBalance(row,scope){if(!row||row.period_id!==scope.periodId||typeof row.is_balanced!=='boolean'||!Array.isArray(row.items)||![row.total_assets,row.total_liabilities,row.total_equity].every(finite))throw new Error('资产负债表取数无效或不属于当前账期');return row}
function validateRules(rows,scope){
  if(!Array.isArray(rows)||new Set(rows.map(row=>row?.id)).size!==rows.length)throw new Error('结转规则标识无效或重复')
  for(const row of rows){if(!text(row.id)||!text(row.name)||row.company_id!==scope.companyId||![0,1].includes(row.is_enabled)||!Number.isInteger(row.priority)||!['profit_loss','depreciation','tax_accrual','custom'].includes(row.rule_type))throw new Error('结转规则无效或不属于当前账套')}return rows
}
export function validateEndPreview(row,rule,period){
  if(!row||row.ruleId!==rule.id||row.periodId!==period.id||row.periodLabel!==validateEndPeriod(period,rule.company_id)||row.voucherDate!==period.end_date||![row.voucherWordId,row.voucherWordName,row.targetAccountCode,row.summary].every(text)||!Array.isArray(row.entries)||row.entries.length<2||![row.totalDebit,row.totalCredit,row.totalAmount].every(finite)||row.totalAmount<=0)throw new Error('结转预览归属、日期或金额无效')
  let debit=new Decimal(0),credit=new Decimal(0)
  for(const entry of row.entries){
    if(![entry.accountCode,entry.accountName,entry.summary].every(text)||!['debit','credit'].includes(entry.direction)||!finite(entry.amount)||entry.amount<=0)throw new Error('结转分录字段或金额无效')
    if(entry.auxiliaryItems!==undefined){
      if(!Array.isArray(entry.auxiliaryItems)||!text(entry.auxiliaryLabel)||new Set(entry.auxiliaryItems.map(a=>a?.auxiliary_category_id)).size!==entry.auxiliaryItems.length||entry.auxiliaryItems.some(a=>!text(a?.auxiliary_category_id)||!text(a?.auxiliary_item_id)))throw new Error('结转分录辅助组合或名称无效')
    }else if(entry.auxiliaryLabel!==undefined)throw new Error('结转分录辅助组合缺失')
    if(entry.direction==='debit')debit=debit.plus(entry.amount);else credit=credit.plus(entry.amount)
  }
  if(moneyDifference(debit.toNumber(),credit.toNumber())!==0||moneyDifference(debit.toNumber(),row.totalDebit)!==0||moneyDifference(credit.toNumber(),row.totalCredit)!==0||moneyDifference(row.totalAmount,row.totalDebit)!==0)throw new Error('结转分录与预览借贷合计不一致');return row
}
export async function readPeriodEndSnapshot(scope,call,{closing=false,risk=false}={}){
  const periods=await call('get_accounting_periods',{companyId:scope.companyId});if(!Array.isArray(periods)||new Set(periods.map(row=>row?.id)).size!==periods.length)throw new Error('会计期间资料无效或重复')
  for(const row of periods)validateEndPeriod(row,scope.companyId)
  if(new Set(periods.map(row=>validateEndPeriod(row,scope.companyId))).size!==periods.length)throw new Error('会计年月重复')
  const period=periods.find(row=>row.id===scope.periodId);if(validateEndPeriod(period,scope.companyId)!==scope.period)throw new Error('会计期间与当前检查范围不一致')
  const vouchers=validateVouchers(await readAllVoucherPages({company_id:scope.companyId,period_id:scope.periodId},input=>call('query_vouchers',{input})),scope)
  const reconciliation=validateEndReconciliation(await call('get_accounting_reconciliation',{periodId:scope.periodId}),scope)
  const invoices=risk?validateInvoices(await call('get_invoices',{companyId:scope.companyId,periodId:scope.periodId}),scope):[]
  let trialBalance=null,balanceSheet=null,rules=[];const settlements=[]
  if(closing){
    trialBalance=validateTrial(await call('get_trial_balance',{periodId:scope.periodId}));balanceSheet=validateBalance(await call('get_balance_sheet',{periodId:scope.periodId}),scope)
    rules=validateRules(await call('get_settlement_rules',{companyId:scope.companyId}),scope)
    for(const rule of rules.filter(row=>row.is_enabled===1).sort((a,b)=>a.priority-b.priority||a.name.localeCompare(b.name))){
      const matches=vouchers.filter(row=>row.settlement_rule_id===rule.id&&row.status!=='reversed')
      if(matches.length>1||matches.some(row=>row.is_settlement!==1)){settlements.push({rule,status:'invalid',detail:'存在重复或非结转类型的关联凭证，须核对原凭证',preview:null,voucher:null});continue}
      if(matches.length){const voucher=matches[0];settlements.push({rule,status:voucher.status==='approved'?'approved':'draft',detail:voucher.voucher_number+(voucher.status==='approved'?' 已审核':' 待处理'),voucher,preview:null});continue}
      if(period.status==='closed'){settlements.push({rule,status:'closed',detail:'历史账期只读，未登记关联结转凭证；不重算历史快照',preview:null,voucher:null});continue}
      try{const preview=validateEndPreview(await call('preview_settlement_rule',{ruleId:rule.id,companyId:scope.companyId,periodId:scope.periodId}),rule,period);settlements.push({rule,status:'ready',detail:preview.entries.length+' 条实际分录，待生成草稿',preview,voucher:null})}
      catch(error){const message=cleanError(error);const none=message==='当前账期没有可结转的来源科目发生额';settlements.push({rule,status:none?'no_activity':'invalid',detail:none?'当前来源无发生额，无需生成凭证':message,preview:null,voucher:null})}
    }
  }
  return{period,periods,vouchers,invoices,reconciliation,trialBalance,balanceSheet,rules,settlements,checkedAt:new Date().toISOString()}
}
export function closingChecklist(snapshot){
  if(!snapshot)return{checks:[],canClose:false}
  const{period,periods,vouchers,trialBalance:trial,balanceSheet:balance,reconciliation,settlements}=snapshot
  const drafts=vouchers.filter(row=>row.status==='draft');const broken=vouchers.filter(row=>row.status==='error'||moneyDifference(row.total_debit,row.total_credit)!==0)
  const unsettled=settlements.filter(row=>!['approved','no_activity'].includes(row.status))
  const trialPassed=trial?.is_balanced&&['opening','period','cumulative','closing'].every(group=>moneyDifference(trial['total_'+group+'_debit'],trial['total_'+group+'_credit'])===0)
  const balancePassed=balance?.is_balanced&&moneyDifference(balance.total_assets,new Decimal(balance.total_liabilities).plus(balance.total_equity).toNumber())===0
  const prior=periods.filter(row=>row.status==='open'&&row.start_date<period.start_date)
  const foreign=reconciliation.checks.find(row=>row.code==='foreign_currency_closing')
  const checks=[
    {id:'vouchers',title:'凭证审核与平衡',status:drafts.length||broken.length?'blocked':'passed',value:vouchers.length+' 张',detail:broken.length?broken.length+' 张凭证异常或借贷不平':drafts.length?drafts.length+' 张草稿凭证待审核':'本期完整凭证清单无草稿且借贷平衡',path:'/vouchers'},
    {id:'settlement',title:'期末结转',status:!settlements.length||unsettled.length?'blocked':'passed',value:settlements.length+' 条启用规则',detail:!settlements.length?'未配置启用的结转规则':unsettled.length?unsettled.length+' 条规则尚未完成':'启用规则已审核完成或确无发生额',path:'/settings/settlement-rules'},
    {id:'trial',title:'科目余额试算',status:trialPassed?'passed':'blocked',value:trial?.total_closing_debit??null,detail:trialPassed?'期初、本期、累计与期末借贷均已核对':'试算标志或实际借贷金额未通过',path:'/reports/trial-balance'},
    {id:'reconciliation',title:'账簿与报表勾稽',status:reconciliation.is_reconciled?'passed':'blocked',value:reconciliation.passed_count+' / '+reconciliation.checks.length+' 项',detail:reconciliation.is_reconciled?'适用控制检查全部通过':reconciliation.checks.filter(row=>row.status==='blocked').map(row=>row.name).join('、'),path:'/reports/financial-statements'},
    {id:'balance',title:'资产负债表恒等式',status:balancePassed?'passed':'blocked',value:balance?.total_assets??null,detail:balancePassed?'资产等于负债与权益之和':'报表标志或实际恒等式未通过',path:'/reports/balance-sheet'},
    {id:'sequence',title:'会计期间顺序',status:prior.length?'blocked':'passed',value:prior.length+' 个前序开放期间',detail:prior.length?'须先结账 '+prior.map(row=>validateEndPeriod(row,period.company_id)).join('、'):'前序账期顺序符合要求',path:'/settings/period-management'},
    {id:'foreign-currency',title:'外币期末完整性',status:foreign?.status==='passed'?'passed':'blocked',value:!foreign||foreign.available===false?null:foreign.difference,detail:foreign?.detail||'外币完整性检查未取数，不能视为无差额',path:'/settings/currencies?view=revaluation'}
  ]
  return{checks,canClose:period.status==='open'&&checks.length===7&&checks.every(row=>row.status==='passed')}
}
export function periodRiskFindings(snapshot){
  if(!snapshot)return[];const{vouchers,invoices,reconciliation}=snapshot;const rows=[]
  const add=(data)=>rows.push({id:'',category:'',status:'empty',title:'',detail:'',blocksClosing:false,amount:null,targetAmount:null,difference:null,path:null,sourceId:null,sourceLabel:null,owner:null,updatedAt:null,...data})
  const broken=vouchers.filter(row=>row.status==='error'||moneyDifference(row.total_debit,row.total_credit)!==0);const drafts=vouchers.filter(row=>row.status==='draft')
  for(const row of broken)add({id:'voucher-balance-'+row.id,category:'凭证',status:'blocked',title:'凭证借贷平衡异常',detail:row.voucher_number+' 借贷不平或处于错误状态',blocksClosing:true,amount:row.total_debit,targetAmount:row.total_credit,difference:moneyDifference(row.total_debit,row.total_credit),path:'/vouchers/detail/'+row.id,sourceId:row.id,sourceLabel:row.voucher_number,owner:row.modified_by||row.created_by||null,updatedAt:row.modified_at||row.created_at||null})
  if(!broken.length)add({id:'voucher-balance',category:'凭证',status:vouchers.length?'passed':'empty',title:'凭证借贷平衡',detail:vouchers.length?vouchers.length+' 张凭证未发现借贷差异':'本期没有可检查凭证，不记为通过'})
  for(const row of drafts)add({id:'voucher-draft-'+row.id,category:'凭证',status:'pending',title:'草稿凭证待审核',detail:'须在凭证流程人工复核后审核',blocksClosing:true,amount:row.total_debit,path:'/vouchers/detail/'+row.id,sourceId:row.id,sourceLabel:row.voucher_number,owner:row.created_by||null,updatedAt:row.modified_at||row.created_at||null})
  if(!drafts.length)add({id:'voucher-review',category:'凭证',status:vouchers.length?'passed':'empty',title:'凭证草稿检查',detail:vouchers.length?'本期完整清单无待审核草稿':'本期没有可检查凭证，不记为通过'})
  const invoiceIssues=invoices.filter(row=>['pending','rejected'].includes(row.status))
  for(const row of invoiceIssues)add({id:'invoice-'+row.id,category:'发票',status:row.status==='rejected'?'blocked':'pending',title:row.status==='rejected'?'发票资料状态异常':'发票资料待复核',detail:row.invoice_type==='input'?'进项资料需在发票台账复核，非税务资格认定':'销项资料需在发票台账复核，非税局开票确认',amount:row.total_amount,path:row.invoice_type==='input'?'/invoices/input':'/invoices/output',sourceId:row.id,sourceLabel:row.invoice_no,updatedAt:row.updated_at||null})
  if(!invoiceIssues.length)add({id:'invoice-state',category:'发票',status:invoices.length?'passed':'empty',title:'发票资料状态',detail:invoices.length?invoices.length+' 张登记资料无待处理或异常状态；不代表税务合规验收':'本期没有发票资料，不记为通过'})
  for(const check of reconciliation.checks)add({id:'control-'+check.code,category:'账表控制',status:check.status,title:check.name,detail:check.detail,blocksClosing:check.status==='blocked',amount:check.available===false?null:check.source_amount,targetAmount:check.available===false?null:check.target_amount,difference:check.available===false?null:check.difference,path:check.code==='foreign_currency_closing'?'/settings/currencies?view=revaluation':'/period-closing',sourceId:check.code,sourceLabel:check.source+' → '+check.target})
  if(!reconciliation.checks.some(row=>row.code==='foreign_currency_closing'))add({id:'control-foreign_currency_closing',category:'账表控制',status:'blocked',title:'外币期末完整性',detail:'外币完整性检查未取数，不能视为无差额',blocksClosing:true,path:'/settings/currencies?view=revaluation'})
  return rows
}
