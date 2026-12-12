export function currencyDimensionData(){
  const account={company_id:'a',code:'1002',name:'外币银行存款',account_type:'asset',normal_balance:'debit',level:1,parent_code:null,is_detail:1,is_enabled:1,has_quantity:0,has_auxiliary:1,default_unit:null}
  const cny={id:'cny',company_id:'a',code:'CNY',name:'人民币',exchange_rate:1,is_base:1},usd={id:'usd',company_id:'a',code:'USD',name:'美元',exchange_rate:7.9,is_base:0}
  const parent={id:'fx',company_id:'a',period_id:'p',account_code:'1002',base_currency_id:'cny',base_currency_balance:28.75,source:'原外币余额表',version:1,created_at:'original',updated_at:'original',updated_by:'原登记人',allocations:[{id:'fx-usd',set_id:'fx',company_id:'a',currency_id:'usd',original_balance:10.123456,base_balance:71.25}]}
  const categories=[{id:'customer',company_id:'a',code:'CUS',name:'客户',is_system:0,sort_order:0},{id:'project',company_id:'a',code:'PRJ',name:'项目',is_system:0,sort_order:1}]
  const links=categories.map((category,i)=>({id:'link-'+i,company_id:'a',account_code:'1002',auxiliary_category_id:category.id,is_required:i?0:1}))
  const items=[['ca','customer','C1','客户甲'],['cb','customer','C2','客户乙'],['pa','project','P1','项目甲'],['pb','project','P2','项目乙']].map(([id,category_id,code,name])=>({id,company_id:'a',category_id,code,name,is_enabled:1}))
  const financial_auxiliary=categories.map(category=>({category_id:category.id,set:{id:'aux-'+category.id,company_id:'a',period_id:'p',account_code:'1002',category_id:category.id,updated_at:'original',updated_by:'原登记人'},allocations:items.filter(item=>item.category_id===category.id).map((item,i)=>({id:'aux-'+item.id,set_id:'aux-'+category.id,company_id:'a',item_id:item.id,opening_debit:i?31.25:68.75,opening_credit:0}))}))
  const source={company_id:'a',period_id:'p',account_code:'1002',parent,control:{account,initial_id:'initial',opening_debit:100,opening_credit:0,updated_at:'original',financial_source:'draft'},base_currency:cny,currencies:[cny,usd],links,categories,financial_auxiliary}
  const context={source,items,definition:null,period_status:'open',finalized_at:null,opening_period_id:'p'}
  const cell=(currencyId,originalBalance,baseBalance,customer,project)=>({currencyId,originalBalance,baseBalance,auxiliaryItems:[{categoryId:'customer',itemId:customer},...(project?[{categoryId:'project',itemId:project}]:[])]})
  const draft={sourceNote:'按原辅助币种余额表分配',zeroCurrencies:[],cells:[cell('cny','28.75','28.75','ca','pa'),cell('usd','6','40','ca','pa'),cell('usd','4.123456','31.25','cb','pb')]}
  return {source,context,draft}
}
