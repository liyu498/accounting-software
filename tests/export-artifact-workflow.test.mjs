import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {prepareExportArtifact,validateExportJob,checkOriginal,originalStateLabel,exportScopeKey} from '../src/lib/exportArtifactWorkflow.js'

const bytes=new TextEncoder().encode('%PDF-1.7\noriginal\n%%EOF')
const sha=createHash('sha256').update(bytes).digest('hex')
const job=()=>({id:'job-a',scopeKind:'account',companyId:'a',fileName:'原件.pdf',moduleName:'报表',format:'PDF',scope:'2026-12',hash:'h12345678',operator:'验收员',createdAt:'2026-12-10T00:00:00Z',expireAt:'保留至手动删除',status:'已完成',templateKind:'accounting',rowCount:1,sourceResource:'reports',artifactSha256:sha,artifactSize:bytes.length,artifactState:'stored',artifactDeletedAt:null})
test('generated original bytes have an independent SHA-256 digest',async()=>{
  const result=await prepareExportArtifact(new Blob([bytes]),'原件.pdf','PDF')
  assert.deepEqual(result.bytes,bytes);assert.equal(result.sha256,sha)
  await assert.rejects(prepareExportArtifact(new Blob([bytes]),'wrong.xlsx','Excel'),/格式/)
  await assert.rejects(prepareExportArtifact(new Blob([]),'empty.pdf','PDF'),/不能为空/)
  await assert.rejects(prepareExportArtifact(new Blob([new Uint8Array(26214401)]),'huge.pdf','PDF'),/25MiB/)
})
test('scope and metadata validation never guess a company or artifact',()=>{
  assert.equal(exportScopeKey('agency',null),'agency');assert.equal(exportScopeKey('account','a'),'account:a')
  for(const values of [['agency','a'],['account',null],['other','a']])assert.throws(()=>exportScopeKey(...values),/范围/)
  validateExportJob(job())
  for(const extra of [{artifactSha256:'h12345678'},{artifactSize:0},{sourceResource:null},{rowCount:-1},{artifactState:'unknown'}])assert.throws(()=>validateExportJob({...job(),...extra}))
  assert.equal(originalStateLabel({...job(),artifactState:'missing'}),'未保存原件');assert.equal(originalStateLabel({...job(),artifactState:'deleted'}),'原件已删除')
})
test('original checking rejects changed bytes, stale definitions and missing originals',async()=>{
  await checkOriginal(job(),job(),bytes)
  await assert.rejects(checkOriginal(job(),job(),new Uint8Array(bytes.length)),/内容校验/)
  await assert.rejects(checkOriginal(job(),job(),bytes.slice(1)),/长度/)
  await assert.rejects(checkOriginal(job(),{...job(),companyId:'b'},bytes),/原定义/)
  await assert.rejects(checkOriginal(job(),{...job(),artifactState:'deleted'},null),/原定义|删除/)
  await assert.rejects(checkOriginal({...job(),artifactState:'missing',artifactSha256:null,artifactSize:null},{...job(),artifactState:'missing',artifactSha256:null,artifactSize:null},null),/没有保存原件/)
})
