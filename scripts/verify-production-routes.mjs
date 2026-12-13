import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { chromium } from 'playwright'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'

const baseUrl = process.env.PRODUCTION_ROUTE_URL || 'http://127.0.0.1:1480'
const reportPath = process.env.PRODUCTION_ROUTE_REPORT || 'tmp/production-route-audit.json'
const filter = process.env.PRODUCTION_ROUTE_FILTER
const routes = [...new Set([...fs.readFileSync('src/App.tsx', 'utf8').matchAll(/<Route\s+path="([^"]+)"/g)].map(match => match[1]))]
  .filter(route => route !== '*' && (!filter || route === filter)).map(route => route.replace(/:id/g, 'sample-id'))
assert.ok(routes.length, 'No actual application routes selected')
assert.ok(fs.existsSync('dist/index.html'), 'Build the actual application before checking production routes')
const buildHash = createHash('sha256').update(fs.readFileSync('dist/index.html')).digest('hex').slice(0, 16)
let server, browser
const failures = [], external = [], results = [], eagerPdfRequests = []
try {
  try { await fetch(baseUrl) } catch {
    const url = new URL(baseUrl)
    server = spawnNpm(['run', 'preview', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
    let ready = false
    for (let i = 0; i < 100; i++) { try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch {} await new Promise(resolve => setTimeout(resolve, 200)) }
    assert.ok(ready, 'Production preview did not start')
  }
  browser = await chromium.launch({ headless: true })
  for (const theme of ['light', 'dark']) for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme })
    await context.addInitScript(theme => localStorage.setItem('app-theme-mode', theme), theme)
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (['http:', 'https:'].includes(url.protocol) && url.origin !== new URL(baseUrl).origin) {
        external.push(url.origin); return route.abort()
      }
      return route.continue()
    })
    const page = await context.newPage()
    page.on('request', request => {
      if (/\/(?:pdfjs-vendor-[^/]+\.js|pdf\.worker[^/]*)$/.test(new URL(request.url()).pathname)) eagerPdfRequests.push(request.url())
    })
    let errors = [], assetFailures = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    page.on('response', response => {
      const kind = response.request().resourceType()
      if (!['script', 'stylesheet', 'font'].includes(kind)) return
      const type = response.headers()['content-type'] || ''
      if (!response.ok() || kind === 'script' && !/javascript/.test(type) || kind === 'stylesheet' && !/text\/css/.test(type)) assetFailures.push({ path: new URL(response.url()).pathname, status: response.status(), type })
    })
    for (const route of routes) {
      errors = []; assetFailures = []
      let phase = 'direct'
      try {
        await page.goto(baseUrl + route, { waitUntil: 'domcontentloaded' })
        for (phase of ['direct', 'reload']) {
          const landed = new URL(page.url()).pathname
          if (phase === 'reload') { await page.reload({ waitUntil: 'domcontentloaded' }); assert.equal(new URL(page.url()).pathname, landed, 'Refresh changed the actual route') }
          await page.waitForFunction(() => Boolean(document.querySelector('main')?.innerText.trim()), null, { timeout: 8000 })
          if (route === '/settings/company-info') assert.equal(await page.locator('main').last().locator('h1').innerText(), '企业资料')
          assert.deepEqual(assetFailures, [], 'Production assets did not load')
          assert.deepEqual(eagerPdfRequests, [], 'PDF engine loaded without an attachment preview')
          assert.deepEqual(errors, [], 'Production runtime or console error')
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2), false, 'Production page overflow')
          results.push({ route, theme, width, phase })
        }
      } catch (error) {
        const documentState = await page.evaluate(() => ({
          path: location.pathname,
          readyState: document.readyState,
          mainCount: document.querySelectorAll('main').length,
          mainCharacters: document.querySelector('main')?.innerText.trim().length || 0,
          bodyCharacters: document.body.innerText.trim().length,
          pendingAssets: [...document.querySelectorAll('script[src],link[rel="stylesheet"]')].map(node => node.getAttribute('src') || node.getAttribute('href')),
        })).catch(reason => ({ diagnosticError: String(reason.message || reason) }))
        const screenshot = `output/playwright/production-route-${theme}-${width}-${route.replace(/[^a-z0-9]+/gi, '-')}-${phase}.png`
        fs.mkdirSync(path.dirname(screenshot), { recursive: true })
        await page.screenshot({ path: screenshot, fullPage: true }).catch(() => {})
        failures.push({ route, theme, width, phase, error: String(error.message || error), errors, assetFailures, documentState, screenshot })
        if (filter) throw error
      }
    }
    await context.close()
  }
  assert.deepEqual(external, [], 'Production route audit attempted external requests')
} finally {
  await browser?.close()
  await stopProcessTree(server)
  fs.mkdirSync(path.dirname(reportPath), { recursive: true })
  const report = { buildHash, routes: routes.length, scenes: results.length, failures, externalRequests: external.length, eagerPdfRequests, sourceModuleInjection: false, realDatabaseWrites: false }
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify({ ...report, failures: failures.length, reportPath }))
}
assert.deepEqual(failures, [], 'Production routes did not pass; inspect the report')
