import assert from 'node:assert/strict'
import test from 'node:test'
import { accountingLayoutData } from './fixtures/accounting-layout-data.mjs'

const readSnapshot = async () => (await import('../src/lib/reportSnapshotPresentation.ts')).readReportSnapshot

test('historical report payloads preserve complete original layouts and numeric values', async () => {
  const read = await readSnapshot()
  for (const system of ['small_enterprise', 'enterprise', 'non_profit', 'cooperative']) {
    const data = accountingLayoutData(system)
    for (const [type, source] of [['balance_sheet', data.balance], ['income_statement', data.income], ['income_quarter', data.income], ['cash_flow', data.cash], ['cash_flow_quarter', data.cash], ['equity_change', data.equity]]) {
      const snapshot = { companyId: data.company.id, periodId: data.period.id, reportType: type, snapshotJson: JSON.stringify({ schemaVersion: 1, companyId: data.company.id, periodId: data.period.id, reportType: type, report: source }) }
      assert.deepEqual(read(snapshot, data.company.id, data.period.id, type), { type, report: source })
      assert.throws(() => read(snapshot, 'another', data.period.id, type), /账套/)
      assert.throws(() => read(snapshot, data.company.id, 'another', type), /账期/)
      assert.throws(() => read(snapshot, data.company.id, data.period.id, 'another'), /类型/)
      const malformed = JSON.parse(snapshot.snapshotJson)
      assert.throws(() => read({ ...snapshot, snapshotJson: '{' }, data.company.id, data.period.id, type), SyntaxError)
      assert.throws(() => read({ ...snapshot, snapshotJson: JSON.stringify({ ...malformed, companyId: 'another' }) }, data.company.id, data.period.id, type), /账套/)
      assert.throws(() => read({ ...snapshot, snapshotJson: JSON.stringify({ ...malformed, report: { ...source, period_id: 'another' } }) }, data.company.id, data.period.id, type), /账期/)
      if (type === 'equity_change' && system === 'enterprise') {
        const truncated = structuredClone(malformed)
        truncated.report.items[0].values.pop()
        assert.throws(() => read({ ...snapshot, snapshotJson: JSON.stringify(truncated) }, data.company.id, data.period.id, type), /金额列数/)
        truncated.report.items[0].values = [null, 200, 22.22, 1022.22]
        assert.throws(() => read({ ...snapshot, snapshotJson: JSON.stringify(truncated) }, data.company.id, data.period.id, type), /矩阵金额/)
      }
      malformed.report.items[0][type === 'balance_sheet' ? 'ending_balance' : type === 'equity_change' ? 'ending_balance' : 'current_amount'] = null
      assert.throws(() => read({ ...snapshot, snapshotJson: JSON.stringify(malformed) }, data.company.id, data.period.id, type), /金额/)
      malformed.schemaVersion = 9
      assert.throws(() => read({ ...snapshot, snapshotJson: JSON.stringify(malformed) }, data.company.id, data.period.id, type), /版本/)
    }
  }
})
