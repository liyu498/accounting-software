import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { p2bReviewData } from '../tests/fixtures/p2b-review-data.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'

const base = process.env.P2B_REVIEW_URL || 'http://127.0.0.1:1570'
const output = 'output/playwright/p2b-review'
const data = p2bReviewData()
const screenshots = [], audits = [], errors = [], external = []
let browser, server
try {
  try { assert.ok((await fetch(base)).ok) } catch {
    const url = new URL(base)
    server = spawnNpm(['run', 'preview', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
    let ready = false
    for (let attempt = 0; attempt < 100; attempt++) { try { if ((await fetch(base)).ok) { ready = true; break } } catch {} await new Promise(resolve => setTimeout(resolve, 200)) }
    assert.ok(ready, 'Production preview did not start')
  }
  fs.mkdirSync(output, { recursive: true })
  browser = await chromium.launch({ headless: true })
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme })
    await context.addInitScript(({ storage, theme }) => { for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, JSON.stringify(value)); localStorage.setItem('app-theme-mode', theme) }, { storage: data.storage, theme })
    await context.route('**/*', route => { const url = new URL(route.request().url()); if (['http:', 'https:'].includes(url.protocol) && url.origin !== new URL(base).origin) { external.push(url.href); return route.abort() } return route.continue() })
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    const audit = async (name, target, screenshot = false) => {
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), theme === 'dark', name + ': wrong theme')
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, name + ': page overflow')
      await expect(target).toBeVisible()
      if (await target.evaluate(node => node.scrollWidth > node.clientWidth + 1)) {
        console.error(await target.evaluate(node => ({ width: node.clientWidth, scroll: node.scrollWidth, children: [...node.querySelectorAll('*')].filter(child => child.scrollWidth > child.clientWidth + 1).slice(0, 12).map(child => ({ tag: child.tagName, class: child.className, width: child.clientWidth, scroll: child.scrollWidth, transform: getComputedStyle(child).transform, text: child.textContent.slice(0, 80) })) })))
        await page.screenshot({ path: 'output/playwright/p2b-review-failure.png' })
      }
      assert.equal(await target.evaluate(node => node.scrollWidth > node.clientWidth + 1), false, name + ': local overflow')
      const bounds = await target.boundingBox()
      const viewport = page.viewportSize()
      assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport.width + 1 && bounds.y + bounds.height <= viewport.height + 1, name + ': target outside viewport')
      const result = await new AxeBuilder({ page }).include(await target.getAttribute('role') === 'menu' ? '[role="menu"]' : '[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
      assert.deepEqual(result.violations.map(v => ({ id: v.id, nodes: v.nodes.map(node => node.target) })), [], name + ': AA')
      const background = await target.evaluate(node => getComputedStyle(node.getAttribute('role') === 'menu' ? node : node.querySelector('[tabindex="-1"]')).backgroundColor)
      assert.equal(background, theme === 'light' ? 'rgb(255, 255, 255)' : await target.getAttribute('role') === 'menu' ? 'rgb(26, 35, 46)' : 'rgb(20, 27, 35)', name + ': wrong surface token')
      audits.push({ name, theme })
      if (screenshot) { await page.evaluate(() => document.fonts.ready); const file = path.join(output, name + '-' + theme + '.png'); await page.screenshot({ path: file, animations: 'disabled' }); screenshots.push(file) }
    }
    await page.goto(base + '/vouchers')
    const trigger = page.getByRole('button', { name: '预览凭证 记字第001号', exact: true }).first()
    await expect(trigger).toBeVisible()
    await page.getByRole('button', { name: '显示原币', exact: true }).click()
    await trigger.click()
    const voucher = page.getByRole('dialog', { name: '凭证快速预览', exact: true })
    await expect(voucher).toContainText('界面验收逐行摘要 6')
    await expect(voucher).toContainText('QA-P2B-202611')
    await expect(voucher).toContainText('资料复核')
    await expect(voucher).toContainText('USD')
    await expect(voucher.locator('input,select,textarea')).toHaveCount(0)
    await voucher.getByRole('button', { name: '编辑草稿', exact: true }).focus()
    await page.keyboard.press('Tab')
    await expect(voucher.getByRole('button', { name: '关闭窗口', exact: true })).toBeFocused()
    await audit('vouchers-drawer', voucher, true)
    for (const width of [1024, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await audit('vouchers-drawer-' + width, voucher)
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.keyboard.press('Escape')
    await expect(voucher).toHaveCount(0)
    await expect(trigger).toBeFocused()
    const more = page.getByRole('button', { name: '记字第001号 更多操作', exact: true }).first()
    await more.click()
    const menu = page.getByRole('menu', { name: '记字第001号 更多操作', exact: true })
    await expect(menu.getByRole('menuitem', { name: '复制', exact: true })).toBeFocused()
    await page.keyboard.press('End')
    await expect(menu.getByRole('menuitem', { name: '删除', exact: true })).toBeFocused()
    await audit('vouchers-menu', menu, true)
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(more).toBeFocused()
    await more.click()
    await page.mouse.click(5, 895)
    await expect(menu).toHaveCount(0)
    await expect(more).not.toBeFocused()
    await more.click()
    await page.keyboard.press('ControlOrMeta+k')
    const palette = page.getByRole('dialog', { name: '全局快捷跳转', exact: true })
    await expect(palette).toBeVisible()
    await expect(menu).toHaveCount(0)
    await expect(palette.getByRole('textbox')).toBeFocused()
    await page.keyboard.press('End')
    await expect(palette.getByRole('textbox')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(palette).toHaveCount(0)
    await page.setViewportSize({ width: 390, height: 480 })
    await page.getByRole('button', { name: '记字第001号 更多操作', exact: true }).first().click()
    await audit('vouchers-menu-small-viewport', menu)
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.getByRole('combobox', { name: '凭证账期', exact: true }).selectOption(data.previous.id)
    await expect(page.getByRole('button', { name: '记字第002号 更多操作', exact: true }).first()).toBeDisabled()
    await page.getByRole('button', { name: '预览凭证 记字第002号', exact: true }).first().click()
    await expect(voucher.getByRole('button', { name: '编辑草稿', exact: true })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.getByRole('combobox', { name: '凭证账期', exact: true }).selectOption(data.period.id)
    for (const item of [
      { route: '/invoices/input', button: '查看发票 QA-IN-202611001', label: '进项发票详情', shot: 'input-invoice-drawer', text: '服务器租赁服务（模拟数据）' },
      { route: '/bank', button: '查看流水 QA-BANK-202611001', label: '银行流水详情', shot: 'bank-drawer', text: '服务收款（模拟数据）' },
      { route: '/tax/workspace', button: '查看申报事项 增值税本地登记（模拟数据）', label: '申报事项详情', shot: 'tax-drawer', text: '尚未提交税局或扣款' },
      { route: '/agency/clients', button: '查看', label: '客户账套明细', shot: 'agency-drawer', text: data.company.name },
    ]) {
      await page.goto(base + item.route)
      const button = page.getByRole('button', { name: item.button, exact: true }).first()
      await button.click()
      const detail = page.getByRole('dialog', { name: item.label, exact: true })
      await expect(detail).toContainText(item.text)
      await expect(detail.locator('input,select,textarea')).toHaveCount(0)
      await audit(item.shot, detail, true)
      await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
      await expect(button).toBeFocused()
    }
    await page.goto(base + '/invoices/output')
    await expect(page.getByRole('button', { name: '查看发票 QA-OUT-202611001', exact: true }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: '发票 QA-OUT-202611001 更多操作', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: '查看发票 QA-OUT-202611001', exact: true }).first().click()
    await audit('output-invoice-drawer', page.getByRole('dialog', { name: '销项发票详情', exact: true }))
    await page.keyboard.press('Escape')
    // The existing memo owns its dialog role outside DetailDrawer; keep that contract intact.
    await page.goto(base + '/')
    const memoTrigger = page.getByRole('button', { name: '账套 ' + data.company.name + ' 操作', exact: true }).first()
    await memoTrigger.click()
    await page.getByRole('menuitem', { name: '客户备忘录', exact: true }).click()
    const memo = page.getByRole('dialog', { name: '客户备忘录', exact: true })
    const textarea = memo.getByRole('textbox', { name: '备忘内容', exact: true })
    await textarea.fill('共享抽屉焦点兼容验证，不保存')
    await expect(textarea).toBeFocused()
    await expect(textarea).toHaveValue('共享抽屉焦点兼容验证，不保存')
    await page.keyboard.press('Escape')
    await expect(memo).toHaveCount(0)
    await expect(memoTrigger).toBeFocused()
    await context.close()
  }
  assert.equal(screenshots.length, 12)
  assert.deepEqual(errors, [])
  assert.deepEqual(external, [])
  const imageMetadata = screenshots.map(file => { const bytes = fs.readFileSync(file); const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20); assert.equal(width, 1440); assert.equal(height, 900); return { file, width, height } })
  const report = { screenshots, imageMetadata, audits, viewport: { width: 1440, height: 900 }, productionBuild: true, sourceModuleInjection: false, keyboardAndDisabledStatesVerified: true, commandPaletteCompatible: true, existingMemoCompatible: true, dataSource: 'disposable persisted browser-preview fixtures, not a live accounting database', errors, external }
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
} finally { await browser?.close(); await stopProcessTree(server) }
