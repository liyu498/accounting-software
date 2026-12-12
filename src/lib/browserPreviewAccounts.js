export const accountStorageKey = 'accounting-preview-account-code-data-v1'
export function validateAccountSettings(rows,companyId){
  if(!Array.isArray(rows))throw new Error('科目资料不是列表')
  if(new Set(rows.map(row=>row?.code)).size!==rows.length)throw new Error('科目编码重复')
  for(const row of rows){
    if(!row||row.company_id!==companyId)throw new Error('科目资料不属于当前账套')
    if(['code','name','account_type'].some(key=>typeof row[key]!=='string'||!row[key].trim())||!['debit','credit'].includes(row.normal_balance)||!Number.isInteger(row.level)||row.level<1||row.level>9||['is_detail','is_enabled','has_quantity','has_auxiliary'].some(key=>![0,1].includes(row[key]))||['parent_code','default_unit'].some(key=>row[key]!=null&&typeof row[key]!=='string'))throw new Error('科目字段无效')
  }
  return rows
}
export function readAccountStorage(storage=localStorage){
  const rows=JSON.parse(storage.getItem(accountStorageKey)||'[]')
  if(!Array.isArray(rows))throw new Error('浏览器科目资料不是列表')
  const companies=new Set(rows.map(row=>row?.company_id))
  for(const company of companies){if(typeof company!=='string'||!company)throw new Error('浏览器科目资料缺少账套');validateAccountSettings(rows.filter(row=>row.company_id===company),company)}
  if(rows.some(row=>row.is_deleted!=null&&![0,1].includes(row.is_deleted)))throw new Error('浏览器科目删除登记无效')
  return rows
}
