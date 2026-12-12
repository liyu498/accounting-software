import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('desktop export jobs are immutable, scoped, and audited in SQLite', () => {
  const db = read('src-tauri/src/db.rs')
  const commands = read('src-tauri/src/commands/export_jobs.rs')
  const lib = read('src-tauri/src/lib.rs')

  assert.match(db, /CREATE TABLE IF NOT EXISTS export_jobs/)
  assert.match(db, /scope_kind TEXT NOT NULL CHECK \(scope_kind IN \('account', 'agency'\)\)/)
  assert.match(commands, /pub async fn get_export_jobs/)
  assert.match(commands, /pub async fn create_export_job/)
  assert.match(commands, /authenticated_actor/)
  assert.match(commands, /operation_audit_logs/)
  assert.match(lib, /commands::export_jobs::get_export_jobs/)
  assert.match(lib, /commands::export_jobs::create_export_job/)
})

test('export producers register successful account and agency jobs', () => {
  const registry = read('src/lib/exportJobs.ts')
  const operational = read('src/components/operations/OperationalExportActions.tsx')
  const accounting = read('src/components/operations/AccountingReportExportActions.tsx')
  const agency = read('src/pages/agency/AgencyModulePage.tsx')
  const fileCenter = read('src/pages/operations/FileCenterWorkspace.tsx')

  assert.match(registry, /invoke<RawExportJob\[]>\('get_export_jobs'/)
  assert.match(registry, /invoke<RawExportJob>\('create_export_job'/)
  assert.match(registry, /export async function recordExportJob/)
  assert.match(registry, /scopeKind:\s*'account'\s*\|\s*'agency'/)
  assert.match(operational, /await recordExportJob/)
  assert.match(accounting, /await recordExportJob/)
  assert.match(agency, /DownloadWorkspace scopeKind="agency"/)
  assert.match(agency, /await recordExportJob/)
  assert.match(fileCenter, /DownloadWorkspace scopeKind="account"/)
  const workspace=read('src/pages/operations/DownloadWorkspace.tsx')
  assert.match(workspace,/listExportJobs\(scopeKind,companyId\)/)
  assert.match(workspace,/downloadExportArtifact\(job\)/)
})

test('operational export captures account identity before asynchronous file generation', () => {
  const registry = read('src/lib/exportJobs.ts')
  const operational = read('src/components/operations/OperationalExportActions.tsx')
  assert.match(registry, /companyId\?: string \| null/)
  assert.match(registry, /input\.companyId === undefined/)
  for (const name of ['exportExcel', 'exportPdf', 'printList']) {
    const method = operational.slice(operational.indexOf(`const ${name} =`)).split('\n  const ')[0]
    assert.match(method, /const companyId = scopeKind === 'agency' \? null : useCompanyStore\.getState\(\)\.selectedCompanyId/)
    assert.match(method, /recordExportJob\(\{ scopeKind, companyId,/)
    assert.ok(method.indexOf('const companyId =') < method.indexOf('await '))
  }
})

test('download registry must not promise a downloadable file from legacy metadata', () => {
  const registry = read('src/lib/exportJobs.ts')
  assert.doesNotMatch(registry, /7天内可下载/)
  assert.match(registry, /未保存原件/)
  for (const command of ['verify_export_artifact', 'download_export_artifact', 'delete_export_artifact']) {
    assert.match(registry, new RegExp(`invoke<[^>]+>\\('${command}'`))
  }
})
