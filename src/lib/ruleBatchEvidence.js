export const RULE_MATCH_JOB = 'rule_matching'
export const ruleSuggestionKind = number => /^RULE-(AUTO|REVIEW)-/.exec(number || '')?.[1] || null

export async function ruleSuggestionFingerprint(job) {
  const bytes = new TextEncoder().encode(JSON.stringify([
    job.id, job.companyId, job.period, job.sourceModule, job.sourceId, job.suggestionNo,
    job.debitSubject, job.creditSubject, job.suggestionAmount, job.resultSummary, job.riskLevel,
  ]))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
}
