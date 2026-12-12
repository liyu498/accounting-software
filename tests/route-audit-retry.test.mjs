import assert from 'node:assert/strict'
import test from 'node:test'

const module = await import('../scripts/route-audit-retry.mjs').catch(() => null)

test('context retry prepares a fresh route and reruns the entire analysis once', async () => {
  assert.ok(module)
  let prepares = 0; let calls = 0
  const result = await module.auditWithContextRetry({
    prepare: async () => { prepares++ },
    analyze: async () => { if (++calls === 1) throw new Error('page.evaluate: Execution context was destroyed, most likely because of a navigation'); return { violations: [] } },
  })
  assert.equal(prepares, 2); assert.equal(calls, 2)
  assert.deepEqual(result.result, { violations: [] })
  assert.match(result.retryReason, /Execution context was destroyed/)
})

test('context retry never discards actual accessibility violations', async () => {
  assert.ok(module)
  const violations = [{ id: 'color-contrast' }]
  const result = await module.auditWithContextRetry({ prepare: async () => {}, analyze: async () => ({ violations }) })
  assert.deepEqual(result.result.violations, violations); assert.equal(result.retryReason, null)
})

test('repeated context failure remains an audit error rather than a passing result', async () => {
  assert.ok(module)
  let calls = 0
  await assert.rejects(module.auditWithContextRetry({ prepare: async () => {}, analyze: async () => { calls++; throw new Error('Execution context was destroyed') } }), /Execution context was destroyed/)
  assert.equal(calls, 2)
})

test('context retry propagates preparation failures and unrelated analysis errors without retry', async () => {
  assert.ok(module)
  let calls = 0
  await assert.rejects(module.auditWithContextRetry({ prepare: async () => { throw new Error('route failed') }, analyze: async () => { calls++ } }), /route failed/)
  assert.equal(calls, 0)
  await assert.rejects(module.auditWithContextRetry({ prepare: async () => {}, analyze: async () => { calls++; throw new Error('unrelated failure') } }), /unrelated failure/)
  assert.equal(calls, 1)
})
