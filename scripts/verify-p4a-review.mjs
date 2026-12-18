import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { p2bReviewData } from '../tests/fixtures/p2b-review-data.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'

const origin = 'http://127.0.0.1:1574'
const output = 'output/playwright/p4a-review'
const viewport = { width: 1440, height: 900 }
const routes = [
  { route: '/dashboard', shot: 'dashboard', ready: page => page.getByRole('button', { name: '刷新进度' }) },
  { route: '/agency/clients', shot: 'agency-clients', ready: page => page.getByRole('button', { name: '查看', exact: true }).first() },
  { route: '/vouchers', shot: 'vouchers', table: '会计凭证清单' },
  { route: '/invoices/input', shot: 'input-invoices', table: '进项发票台账' },
  { route: '/tax/workspace', shot: 'tax-workspace', table: '本期申报清单' },
]
const wcag = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']
const results = [], errors = [], external = [], agencyDialogs = []
const { storage } = p2bReviewData()
const server = spawnNpm(['run', 'preview', '--', '--host', '127.0.0.1', '--port', '1574', '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
let browser
try {
  let ready = false
  for (let attempt = 0; attempt < 80 && server.exitCode === null; attempt++) {
    try { if ((await fetch(origin)).ok) { ready = true; break } } catch {}
    await delay(200)
  }
  assert.ok(ready, 'Production preview did not start')
  await mkdir(output, { recursive: true })
  browser = await chromium.launch({ headless: true })
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport, colorScheme: theme })
    await context.addInitScript(({ storage, theme }) => {
      for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, JSON.stringify(value))
      localStorage.setItem('app-theme-mode', theme)
    }, { storage, theme })
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) {
        external.push(url.href)
        return route.abort()
      }
      return route.continue()
    })
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    for (const spec of routes) {
      await page.goto(origin + spec.route)
      const table = spec.table && page.getByRole('table', { name: spec.table, exact: true })
      await expect(table || spec.ready(page)).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      const layout = await page.evaluate(() => ({
        dark: document.documentElement.classList.contains('dark'),
        overflow: Math.max(document.documentElement.scrollWidth - innerWidth, ...Array.from(document.querySelectorAll('main'), node => node.scrollWidth - node.clientWidth)),
      }))
      assert.equal(layout.dark, theme === 'dark')
      assert.ok(layout.overflow <= 0, spec.route + ': horizontal overflow')
      const tableTop = table ? await table.evaluate(node => node.getBoundingClientRect().top) : null
      if (table) assert.ok(tableTop >= 0 && tableTop <= 265, spec.route + ' table top: ' + tableTop)
      const file = join(output, spec.shot + '-' + theme + '.png')
      const png = await page.screenshot({ path: file, animations: 'disabled' })
      assert.equal(png.readUInt32BE(16), viewport.width)
      assert.equal(png.readUInt32BE(20), viewport.height)
      results.push({ route: spec.route, theme, file, tableTop, overflow: layout.overflow })
      console.log(JSON.stringify(results.at(-1)))
      if (spec.shot === 'vouchers') {
        const more = page.getByRole('button', { name: '更多导出与打印', exact: true })
        const menu = page.getByRole('menu', { name: '更多导出与打印', exact: true })
        await more.focus()
        await page.keyboard.press('ArrowDown')
        await expect(menu.getByRole('menuitem', { name: '导出PDF', exact: true })).toBeFocused()
        await page.keyboard.press('End')
        await expect(menu.getByRole('menuitem', { name: '打印', exact: true })).toBeFocused()
        const { violations } = await new AxeBuilder({ page }).include('[role="menu"]').withTags(wcag).analyze()
        assert.deepEqual(violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), [])
        await page.keyboard.press('Escape')
        await expect(more).toBeFocused()
        await expect(menu).toHaveCount(0)
        await more.click()
        await page.getByRole('heading', { name: '会计凭证', exact: true }).click()
        await expect(menu).toHaveCount(0)
      }
    }
    await page.goto(origin + '/agency/data-stats')
    for (const [scope, trigger, name] of [[page.getByRole('table'), '统计口径', '统计口径与范围'], [page, '筛选', '机构筛选条件']]) {
      await scope.getByRole('button', { name: trigger, exact: true }).click()
      const dialog = page.getByRole('dialog', { name, exact: true })
      const close = dialog.getByRole('button', { name: '关闭', exact: true })
      await close.hover()
      assert.equal(await dialog.evaluate(node => getComputedStyle(node.firstElementChild).backgroundColor),
        theme === 'dark' ? 'rgb(20, 27, 35)' : 'rgb(255, 255, 255)')
      const { violations } = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(wcag).analyze()
      assert.deepEqual(violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), [], name)
      await close.click()
      await expect(dialog).toHaveCount(0)
      agencyDialogs.push({ name, theme })
    }
    await context.close()
  }
  assert.equal(results.length, 10)
  assert.deepEqual(errors, [])
  assert.deepEqual(external, [])
  await writeFile(join(output, 'report.json'), JSON.stringify({ viewport, results, errors, external, data: 'isolated browser-preview fixture', exportMenuKeyboardAndAxe: 'passed', agencyDialogs }, null, 2) + '\n')
} finally {
  await browser?.close()
  await stopProcessTree(server)
}
