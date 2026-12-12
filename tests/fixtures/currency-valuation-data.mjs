export function currencyValuationData(){
  const company_id='a',period=(id,month,status='open')=>({id,company_id,period_year:2026,period_month:month,start_date:`2026-${String(month).padStart(2,'0')}-01`,end_date:month===11?'2026-11-30':'2026-12-31',status,closed_at:null,closed_by:null,initial_balances_finalized_at:'confirmed',initial_balances_finalized_by:'期初复核员',created_at:'original',updated_at:'original'})
  const periods=[period('opening',11,'closed'),period('current',12)],account={company_id,code:'1002',name:'银行存款',account_type:'asset',normal_balance:'debit',level:1,parent_code:null,is_detail:1,is_enabled:1,has_quantity:0,has_auxiliary:0,default_unit:null}
  const currencies=[{id:'cny',company_id,code:'CNY',name:'人民币',exchange_rate:1,is_base:1},{id:'usd',company_id,code:'USD',name:'美元',exchange_rate:99,is_base:0}]
  const policy={id:'policy',company_id,period_id:'opening',account_code:'1002',classification:'monetary',treatment:'profit_loss',opening_mode:'registered',balance_start_period_id:'opening',source:'资金合同复核',version:1,created_at:'original',updated_at:'original',updated_by:'政策复核员'}
  const line=(id,period_id,amount,original_amount,direction='debit',status='approved')=>({id,voucher_id:'v-'+id,voucher_number:'记-'+id,period_id,voucher_date:period_id==='opening'?'2026-11-10':'2026-12-10',voucher_version:1,status,is_deleted:0,account_code:'1002',currency_id:'usd',direction,amount,original_amount,exchange_rate:7,auxiliary_items:[]})
  const source={company_id,period:periods[1],opening_period:periods[0],periods,accounts:[account],currencies,policies:[policy],opening_finalized:true,opening_accounts:[{account_code:'1002',start_period_id:'opening',source_id:'fx',issue:null}],
    openings:[{account_code:'1002',currency_id:'usd',original_balance:10,base_balance:71.25,auxiliary_items:[],source_id:'fx-usd',issue:null}],
    entries:[line('prior','opening',14,2),line('current','current',7,1,'credit'),line('red','current',-3.5,-0.5),line('draft','current',700,100,'debit','draft'),{...line('deleted','current',700,100),is_deleted:1}],
    closing_rates:[{id:'quote',company_id,period_id:'current',currency_id:'usd',exchange_rate:7.2,rate_date:'2026-12-31',source:'期末报价',version:1}],
    balances:[{account_code:'1002',opening_debit:85.25,opening_credit:0,period_debit:-3.5,period_credit:7,closing_debit:74.75,closing_credit:0}],links:[],items:[],categories:[],issues:[]}
  return {source,policy,account,periods,currencies}
}
