import assert from 'node:assert/strict'
import test from 'node:test'

const module = await import('../src/lib/taxWorkflow.js').catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return {}
  throw error
})
const scope = { companyId: 'a', period: '2026-11' }
const task = (extra = {}) => ({ id: 't', companyId: 'a', companyName: '隔离验收', period: '2026-11', taxType: '增值税', formName: '增值税登记', collectStatus: 'collected', validationStatus: 'passed', declarationStatus: 'draft', sourceSnapshot: '人工复核的原始记录', taxableAmount: 0.29, deductionAmount: 0, payableAmount: 0.01, riskCount: 0, adapterCode: null, confirmedBy: null, confirmedAt: null, receiptNo: null, paymentStatus: 'unrecorded', paymentNo: null, receiptReceivedAt: null, snapshotVersion: 2, snapshotFingerprint: 'actual-v2', createdAt: '2026-11-01', updatedAt: '2026-11-30', ...extra })

test('tax task reads reject wrong scope, duplicate identity and damaged numbers instead of showing zero', () => {
  assert.equal(typeof module.validateTaxTasks, 'function')
  assert.equal(module.validateTaxTasks([task({ payableAmount: -0.29 })], scope)[0].payableAmount, -0.29)
  for (const row of [task({ companyId: 'b' }), task({ period: '2026-12' }), task({ payableAmount: NaN }), task({ taxableAmount: 0.001 }), task({ riskCount: 1.5 })]) assert.throws(() => module.validateTaxTasks([row], scope))
  assert.throws(() => module.validateTaxTasks([task(), task({ id: 'other' })], scope), /重复/)
  assert.throws(() => module.validateTaxTasks(undefined, scope))
})

test('tax lifecycle never treats local confirmation, a receipt number or confirmation time as filing, archival or receipt time', () => {
  assert.equal(typeof module.taxStage, 'function')
  assert.equal(module.taxStage(task({ declarationStatus: 'confirmed' })), '本地已确认')
  assert.equal(module.taxStage(task({ declarationStatus: 'submitted' })), '渠道已提交')
  assert.equal(module.taxStage(task({ receiptNo: '原回执号' })), '待本地确认')
  assert.equal(module.taxStage(task({ declarationStatus: 'archived' })), '已归档')
  assert.equal(module.receiptTime(task({ confirmedAt: '2026-11-30' })), '未记录')
  assert.equal(module.canConfirmTaxTask(task({ collectStatus: 'not_collected' })), false)
  assert.equal(module.canConfirmTaxTask(task({ snapshotFingerprint: null })), false)
  assert.equal(module.canConfirmTaxTask(task({ sourceSnapshot: null })), false)
  assert.equal(module.canConfirmTaxTask(task()), true)
  assert.equal(module.canConfirmTaxTask(task({ declarationStatus: 'confirmed' })), false)
})

test('tax views separate personal withholding from enterprise income and retain unclassified tasks', () => {
  assert.equal(typeof module.taxTaskMatchesView, 'function')
  const personal = task({ taxType: '个人所得税', formName: '扣缴申报表' })
  assert.equal(module.taxTaskMatchesView('income', personal), false)
  assert.equal(module.taxTaskMatchesView('withholding', personal), true)
  assert.equal(module.taxTaskMatchesView('income', task({ taxType: '企业所得税' })), true)
  assert.equal(module.taxTaskMatchesView('other', task({ taxType: '未分类登记', formName: '其他事项' })), true)
})

test('tax totals preserve signed cents and do not sum financial-report key figures as tax payable', () => {
  assert.equal(typeof module.taxAmountTotals, 'function')
  assert.equal(module.taxAmountTotals([task({ payableAmount: 0.29 }), task({ id: 'b', payableAmount: 0.01 })]).payable, 0.3)
  assert.equal(module.taxAmountTotals([task({ payableAmount: -0.29 }), task({ id: 'b', payableAmount: 0.01 })]).payable, -0.28)
  assert.equal(module.taxAmountTotals([task({ taxType: '财报报送', formName: '资产负债表', payableAmount: 999 })]).payable, 0)
})

test('tax schedules keep missing rules unknown and reject crossed tasks, dates and configured rules without a source', () => {
  assert.equal(typeof module.validateTaxSchedules, 'function')
  const missing = { taskId: 't', taxType: '增值税', formName: '增值税登记', period: '2026-11', dueDate: null, ruleId: null, filingFrequency: null, calculationBasis: null, sourceName: null, sourceUrl: null, configurationStatus: 'unconfigured' }
  assert.equal(module.validateTaxSchedules([missing], [task()], scope)[0].dueDate, null)
  for (const extra of [{ taskId: 'foreign' }, { period: '2026-12' }, { configurationStatus: 'configured', dueDate: '2026-02-30' }, { configurationStatus: 'configured', dueDate: '2026-12-15', ruleId: 'r' }]) assert.throws(() => module.validateTaxSchedules([{ ...missing, ...extra }], [task()], scope))
  assert.equal(module.safeTaxSourceUrl('javascript:alert(1)'), null)
  assert.equal(module.safeTaxSourceUrl('https://example.test/source'), 'https://example.test/source')
})

test('tax domain loading fails closed on either required source and never writes during refresh', async () => {
  assert.equal(typeof module.readTaxSnapshot, 'function')
  const calls = []
  const api = { getTaxDeclarationTasks: async args => { calls.push(['tasks', args]); return { success: true, data: [task()] } }, getTaxDeclarationSchedules: async args => { calls.push(['schedules', args]); return { success: false, error: '期限读取失败' } } }
  await assert.rejects(module.readTaxSnapshot(scope, api, { calendar: true }), /期限读取失败/)
  assert.deepEqual(calls.map(([name]) => name), ['tasks', 'schedules'])
  api.getTaxDeclarationTasks = async () => ({ success: true })
  await assert.rejects(module.readTaxSnapshot(scope, api))
})

test('calendar dates are real consecutive ISO days including leap years and low-numbered years', () => {
  assert.equal(typeof module.taxMonthDays, 'function')
  const feb = module.taxMonthDays('2028-02')
  assert.equal(feb.filter(value => value.startsWith('2028-02')).length, 29)
  assert.equal(feb.length % 7, 0)
  assert.ok(module.taxMonthDays('0001-01').includes('0001-01-01'))
  assert.throws(() => module.taxMonthDays('2026-13'))
})

test('tax editing preserves the actual channel, all risk items and receipt metadata and refuses final tasks', () => {
  assert.equal(typeof module.taxDraftInput, 'function')
  const original = task({ riskCount: 7, adapterCode: 'actual-channel', paymentNo: '原缴款记录', receiptNo: '原回执记录' })
  const draft = { taxType: original.taxType, formName: original.formName, sourceSnapshot: '新取数依据', collectStatus: 'collected', validationStatus: 'review_required', taxableAmount: '0.29', deductionAmount: '0', payableAmount: '-0.01', riskCount: '7' }
  const input = module.taxDraftInput(draft, original, scope)
  assert.equal(input.riskCount, 7)
  assert.equal(input.adapterCode, 'actual-channel')
  assert.equal(input.paymentNo, '原缴款记录')
  assert.equal(input.receiptNo, '原回执记录')
  assert.equal(input.payableAmount, -0.01)
  assert.throws(() => module.taxDraftInput({ ...draft, payableAmount: '' }, original, scope))
  assert.throws(() => module.taxDraftInput(draft, task({ declarationStatus: 'confirmed' }), scope))
})

test('tax refresh comparison catches changed economic data even if a malformed source reuses its fingerprint', () => {
  assert.equal(typeof module.assertTaxSnapshotCurrent, 'function')
  module.assertTaxSnapshotCurrent(task(), task(), scope)
  assert.throws(() => module.assertTaxSnapshotCurrent(task(), task({ payableAmount: 0.02 }), scope), /变化/)
  assert.throws(() => module.assertTaxSnapshotCurrent(task(), task({ snapshotVersion: 3 }), scope), /变化/)
})

test('tax initialization uses structured rows, real zero values and explicit period identity without guessing empty money', () => {
  assert.equal(typeof module.parseTaxImportRows, 'function')
  const headers = ['税种','申报表','所属期','取数状态','校验状态','计税依据(元)','抵扣/减免(元)','应缴金额(元)','风险项','取数依据/人工复核说明','授权适配器代码']
  const values = ['增值税','增值税登记','2026-11','已取数','待确认',0.29,0,0.01,7,'人工原记录','actual-channel']
  const rows = [['导入模板'], headers, values]
  assert.equal(module.parseTaxImportRows(rows, scope, [])[0].riskCount, 7)
  assert.equal(module.parseTaxImportRows(rows, scope, [])[0].deductionAmount, 0)
  for (const [index,value] of [[2,'2026-12'],[5,''],[8,1.5]]) { const row=[...values];row[index]=value;assert.throws(() => module.parseTaxImportRows([headers,row],scope,[])) }
  assert.throws(() => module.parseTaxImportRows([headers,values,values],scope,[]), /重复/)
  assert.throws(() => module.parseTaxImportRows(rows,scope,[task({declarationStatus:'confirmed'})]))
})

test('tax preview rejects corrupt storage and failed writes without losing foreign tasks or unknown metadata', () => {
  assert.equal(typeof module.readTaxPreviewDocument, 'function')
  const record={id:'t',company_id:'a',period:'2026-11',tax_type:'增值税',form_name:'增值税登记',collect_status:'collected',validation_status:'passed',declaration_status:'draft',taxable_amount:0.29,deduction_amount:0,payable_amount:0.01,risk_count:7,payment_status:'unrecorded',snapshot_version:2,snapshot_fingerprint:'actual-v2'}
  let raw=JSON.stringify({taxDeclarationTasks:[record,{...record,id:'foreign',company_id:'b'}],unknown:{keep:true}});let fail=false
  const storage={getItem:()=>raw,setItem:(_,value)=>{if(fail)throw new Error('write unavailable');raw=value}}
  const document=module.readTaxPreviewDocument(storage,'key')
  fail=true;assert.throws(()=>module.saveTaxPreviewDocument(storage,'key',document,[{...record,payable_amount:0.02}]),/write unavailable/)
  assert.equal(JSON.parse(raw).taxDeclarationTasks.length,2)
  fail=false;module.saveTaxPreviewDocument(storage,'key',document,document.taxDeclarationTasks)
  assert.deepEqual(JSON.parse(raw).unknown,{keep:true})
  raw='{broken';assert.throws(()=>module.readTaxPreviewDocument(storage,'key'), /申报存储损坏/)
  raw=JSON.stringify({taxDeclarationTasks:[{...record,payable_amount:'invalid'}]});assert.throws(()=>module.readTaxPreviewDocument(storage,'key'))
})
