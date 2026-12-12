import assert from 'node:assert/strict'
import test from 'node:test'
import { ensureBrowserPreviewPeriods } from '../src/lib/browserPreviewPeriods.js'

const workflow=await import('../src/lib/periodSettingsWorkflow.js').catch(()=>null)
const period=(id,month,status='open')=>({id,company_id:'c',period_year:2026,period_month:month,start_date:`2026-${String(month).padStart(2,'0')}-01`,end_date:`2026-${String(month).padStart(2,'0')}-${month===11?30:31}`,status,closed_at:status==='closed'?'2026-11-01':null,closed_by:status==='closed'?'实际操作者':null})

test('period selection retains an explicitly selected closed month and has a historical fallback',()=>{
  assert.ok(workflow,'period settings workflow missing')
  const rows=[period('oct',10,'closed'),period('nov',11,'closed'),period('dec',12)]
  assert.equal(workflow.choosePeriodId(rows,'c','oct'),'oct')
  assert.equal(workflow.choosePeriodId(rows,'c',null),'dec')
  assert.equal(workflow.choosePeriodId(rows.slice(0,2),'c',null),'nov')
  assert.equal(workflow.choosePeriodId([],'c',null),null)
})

test('period management validates every date, company, identifier and calendar month',()=>{
  assert.ok(workflow)
  const row=period('nov',11)
  for(const rows of [[{...row,company_id:'other'}],[row,{...row,id:'duplicate'}],[{...row,end_date:'2026-11-31'}],[{...row,status:'pending'}]])assert.throws(()=>workflow.validatePeriodCollection(rows,'c'))
  assert.equal(workflow.validatePeriodCollection([row],'c')[0].id,'nov')
  for(const [year,month] of [[2026,0],[NaN,11],[2026.5,11],[10000,1]])assert.throws(()=>workflow.validatePeriodCreation({year,month},[],'c'))
  assert.throws(()=>workflow.validatePeriodCreation({year:2026,month:11},[row],'c'),/已存在/)
})

test('reopening uses reverse closed-period order without inventing an approval request',()=>{
  assert.ok(workflow)
  const rows=[period('oct',10,'closed'),period('nov',11,'closed'),period('dec',12)]
  assert.equal(workflow.canReopenPeriod(rows[0],rows),false)
  assert.equal(workflow.canReopenPeriod(rows[1],rows),true)
  assert.equal(workflow.canReopenPeriod(rows[2],rows),false)
})

test('automatic period initialization cannot write an invalid company startup year',()=>{
  assert.throws(()=>ensureBrowserPreviewPeriods({company:{id:'c',enable_year:10000,enable_month:1},periods:[]}),/年份|年度|期间/)
})
