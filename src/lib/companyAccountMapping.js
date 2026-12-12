export function selectableAccountSubjects(subjects, companyId) {
  return subjects.filter(row => row.company_id === companyId && row.is_enabled === 1 && row.is_detail === 1 && !subjects.some(child => child.company_id === companyId && child.parent_code === row.code))
}

export function accountMappingIssue(account, accounts, subjects) {
  if (!account.subject_code || !subjects.some(row => row.company_id === account.company_id && row.code === account.subject_code)) return '待关联明细科目'
  if (!selectableAccountSubjects(subjects, account.company_id).some(row => row.code === account.subject_code)) return '科目已停用或非末级'
  if (account.status === '启用' && accounts.some(row => row.company_id === account.company_id && row.id !== account.id && row.status === '启用' && row.subject_code === account.subject_code)) return '科目重复关联'
  return null
}

export function validateCompanyAccounts(rows, companyId) {
  if (!Array.isArray(rows) || rows.some(row => !row || row.company_id !== companyId)) throw new Error('账户档案不属于当前账套')
  if (rows.some(row => typeof row.id !== 'string' || !row.id || typeof row.account_name !== 'string' || !row.account_name || typeof row.account_number !== 'string' || !row.account_number || typeof row.subject_code !== 'string' || !Number.isFinite(row.opening_balance) || !['启用', '停用'].includes(row.status)) || new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('账户档案无效或标识重复')
  return rows
}

export function validateAccountSubjects(rows, companyId) {
  if (!Array.isArray(rows) || rows.some(row => !row || row.company_id !== companyId || typeof row.code !== 'string' || !row.code || typeof row.name !== 'string' || ![0, 1].includes(row.is_enabled) || ![0, 1].includes(row.is_detail)) || new Set(rows.map(row => row.code)).size !== rows.length) throw new Error('会计科目无效或不属于当前账套')
  return rows
}
