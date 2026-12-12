import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'

const baseUrl = process.env.CURRENCY_SOURCE_TEST_URL || 'http://127.0.0.1:1496'
let server, browser, deadline
try {
  try { if (!(await fetch(baseUrl)).ok) throw new Error('not ready') }
  catch {
    const url = new URL(baseUrl)
    server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
    let ready = false
    for (let index = 0; index < 100; index++) {
      try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch {}
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    assert.ok(ready, 'currency source test server did not start')
  }
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage(), runtimeErrors = []
  page.on('pageerror', error => runtimeErrors.push(error.message))
  await page.route('**/__currency-source-test', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"></head><body></body></html>' }))
  await page.goto(baseUrl + '/__currency-source-test')
  const result = await Promise.race([page.evaluate(async () => {
    const pending = []
    window.__TAURI_INTERNALS__ = { invoke: (command, args) => new Promise((resolve, reject) => pending.push({ command, args, resolve, reject })) }
    const { useCurrencyStore: store } = await import('/src/stores/currencyStore.ts')
    const ready = async count => {
      for (let i = 0; pending.length < count && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 10))
      if (pending.length < count) throw new Error('currency request did not reach the native fixture')
    }
    const row = (company, id) => ({ id, company_id: company, code: 'USD', name: '美元', exchange_rate: 7.125, is_base: 0 })
    const snapshot = () => { const state = store.getState(); return { owner: state.ownerCompanyId, ids: state.currencies.map(row => row.id), error: state.error, loading: state.isLoading } }
    const warmup = store.getState().fetchCurrencies('warmup'); await ready(1)
    pending.shift().resolve([]); await warmup
    const oldA = store.getState().fetchCurrencies('a'), oldB = store.getState().fetchCurrencies('b'), currentA = store.getState().fetchCurrencies('a')
    await ready(3)
    const [a, b, latest] = pending.splice(0)
    const order = [a, b, latest].map(call => call.args.companyId)
    if (order.join(',') !== 'a,b,a') throw new Error('unexpected fixture arrival order: ' + order.join(','))
    latest.resolve([row('a', 'current-a')]); await currentA
    b.resolve([row('b', 'late-b')]); await oldB
    a.resolve([row('a', 'late-a')]); await oldA
    const lateRead = snapshot()
    const failure = store.getState().fetchCurrencies('a'); await ready(1)
    pending.shift().reject(new Error('fixture read failure')); await failure
    const failedRead = snapshot()
    const foreign = store.getState().fetchCurrencies('a'); await ready(1)
    pending.shift().resolve([row('b', 'foreign-row')]); await foreign
    const foreignRead = snapshot()
    const load = store.getState().fetchCurrencies('a'); await ready(1)
    pending.shift().resolve([row('a', 'source-a')]); await load
    const write = store.getState().createCurrency({ company_id: 'a', code: 'EUR', name: '欧元', exchange_rate: 8, is_base: 0 })
    await ready(1); const delayedWrite = pending.shift()
    const next = store.getState().fetchCurrencies('b'); await ready(1)
    pending.shift().resolve([row('b', 'current-b')]); await next
    delayedWrite.resolve({ id: 'late-created-a', company_id: 'a', code: 'EUR', name: '欧元', exchange_rate: 8, is_base: 0 }); await write
    return { order, lateRead, failedRead, foreignRead, lateWrite: snapshot(), pending: pending.length }
  }), new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('currency source scope verification timed out')), 15000) })])
  clearTimeout(deadline)
  assert.deepEqual(result.order, ['a', 'b', 'a'])
  assert.deepEqual(result.lateRead, { owner: 'a', ids: ['current-a'], error: null, loading: false })
  assert.deepEqual(result.failedRead.ids, []); assert.match(result.failedRead.error, /fixture read failure/)
  assert.deepEqual(result.foreignRead.ids, []); assert.match(result.foreignRead.error, /账套/)
  assert.deepEqual(result.lateWrite, { owner: 'b', ids: ['current-b'], error: null, loading: false })
  assert.equal(result.pending, 0); assert.deepEqual(runtimeErrors, [])
  console.log(JSON.stringify({ result: 'passed', nativeIpcFixture: true, actualCurrencyStore: true, sameOwnerLateRead: true, failedSourceClearsData: true, foreignSourceRejected: true, lateWriteIsolated: true, runtimeErrors, realDatabaseWrites: false }))
} finally { clearTimeout(deadline); if (browser) await browser.close(); if (server) await stopProcessTree(server) }
