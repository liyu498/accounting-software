import assert from 'node:assert/strict'
import test from 'node:test'

const load = async () => (await import('../src/lib/voucherListData.js')).readAllVoucherPages
const rows = Array.from({ length: 205 }, (_, index) => ({ id: `v${index}`, company_id: 'c1', period_id: 'p1', entries: [] }))

test('voucher collection reads past the first hundred and checks scope on every page', async () => {
  const read = await load()
  const calls = []
  const result = await read({ company_id: 'c1', period_id: 'p1' }, async input => {
    calls.push(input)
    return { total: rows.length, vouchers: rows.slice((input.page - 1) * input.page_size, input.page * input.page_size) }
  })
  assert.equal(result.length, 205)
  assert.equal(result.at(-1).id, 'v204')
  assert.equal(calls.length, 3)
  assert.ok(calls.every(input => input.company_id === 'c1' && input.period_id === 'p1'))
})

test('incomplete, changing, cross-company and failed voucher pages never become valid partial lists', async () => {
  const read = await load()
  const input = { company_id: 'c1', period_id: 'p1' }
  await assert.rejects(read(input, async () => { throw new Error('读取失败') }), /读取失败/)
  await assert.rejects(read(input, async page => ({ total: page.page === 1 ? 205 : 206, vouchers: rows.slice(0, 100) })), /变化/)
  await assert.rejects(read(input, async page => ({ total: 205, vouchers: page.page === 1 ? rows.slice(0, 100) : [] })), /不完整/)
  await assert.rejects(read(input, async () => ({ total: 205, vouchers: rows.slice(0, 100) })), /重复/)
  await assert.rejects(read(input, async () => ({ total: 1, vouchers: [{ ...rows[0], company_id: 'c2' }] })), /账套/)
  await assert.rejects(read(input, async () => ({ total: 1, vouchers: [{ ...rows[0], period_id: 'p2' }] })), /账期/)
  await assert.rejects(read(input, async () => ({ total: Number.NaN, vouchers: [] })), /总数/)
  await assert.rejects(read(input, async () => ({ total: 0, vouchers: [] }), () => false), { name: 'AbortError' })
})
