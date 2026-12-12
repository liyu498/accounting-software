import assert from 'node:assert/strict'
import test from 'node:test'

const source = await import('../src/lib/browserPreviewCurrencies.js').catch(() => null)
const rows = [
  { id: 'cny', company_id: 'a', code: 'CNY', name: '人民币', exchange_rate: 1, is_base: 1 },
  { id: 'usd', company_id: 'a', code: 'USD', name: '美元', exchange_rate: 7.125, is_base: 0 },
  { id: 'other', company_id: 'b', code: 'USD', name: '另一账套', exchange_rate: 7, is_base: 0 },
]
test('currency preview consumers read the actual canonical scoped records without changing stored snapshots', () => {
  assert.ok(source, 'shared currency source is missing')
  const raw = JSON.stringify(rows)
  const storage = { getItem: key => { assert.equal(key, 'accounting-preview-currencies-v1'); return raw } }
  assert.deepEqual(source.readPreviewCurrencies(storage, 'a'), rows.slice(0, 2))
  assert.equal(source.readPreviewCurrencies(storage, 'a')[1].exchange_rate, 7.125)
  assert.deepEqual(source.readPreviewCurrencies({ getItem: () => null }, 'a'), [])
})
test('damaged, duplicate, foreign-owned and invalid quote sources fail explicitly, not as empty lists', () => {
  assert.ok(source, 'shared currency source is missing')
  for (const raw of ['{', '{}', JSON.stringify([...rows, rows[0]]), JSON.stringify([{ ...rows[1], exchange_rate: 0 }]), JSON.stringify([{ ...rows[0], exchange_rate: 7 }])]) {
    assert.throws(() => source.readPreviewCurrencies({ getItem: () => raw }, 'a'), /币种|本位币/)
  }
  assert.throws(() => source.validateCurrencyCollection(rows, 'a'), /账套/)
  assert.throws(() => source.readPreviewCurrencies({ getItem: () => { throw new Error('unavailable') } }, 'a'), /币种/)
})
