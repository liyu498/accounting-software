import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import AxeBuilder from '@axe-core/playwright'
import { expect } from '@playwright/test'
import { chromium } from 'playwright'
import { p2bReviewData } from '../tests/fixtures/p2b-review-data.mjs'
import { chooseConfirmation } from './confirm-dialog.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'

const origin = 'http://127.0.0.1:1604'
const viewport = { width: 1440, height: 900 }
const output = 'output/playwright/p4c-review'
const { storage, voucher, company, period, previous, invoices } = p2bReviewData()
const shots = [], audits = [], errors = [], external = []
const server = spawnNpm(['run', 'dev', '--', '--host', '127.0.0.1', '--port', '1604', '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
let browser
try {
  let ready = false
  for (let i = 0; i < 100 && server.exitCode === null; i++) {
    try { if ((await fetch(origin)).ok) { ready = true; break } } catch {}
    await delay(200)
  }
  assert.ok(ready, 'Review server did not start')
  await mkdir(output, { recursive: true })
  browser = await chromium.launch({ headless: true })
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport, colorScheme: theme })
    await context.grantPermissions(['local-network-access'], { origin })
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
    const modules = new Map()
    page.on('request', request => {
      const url = new URL(request.url())
      if (url.pathname.endsWith('/react.js')) modules.set('react', url.href)
      if (url.pathname.endsWith('/react-dom_client.js')) modules.set('dom', url.href)
    })
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    const dialog = page.getByRole('alertdialog')
    const cancel = dialog.locator('[data-confirm-action="cancel"]')
    const confirm = dialog.locator('[data-confirm-action="confirm"]')
    const audit = async (name, selector, capture = true) => {
      await expect(page.locator(selector)).toBeVisible()
      const dims = await page.locator(selector).evaluate(node => ({
        theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
        pageOverflow: document.documentElement.scrollWidth - innerWidth,
        overflow: node.scrollWidth - node.clientWidth,
      }))
      assert.equal(dims.theme, theme)
      assert.ok(dims.pageOverflow <= 0 && dims.overflow <= 0, name + ': overflow')
      const { violations } = await new AxeBuilder({ page }).include(selector).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
      assert.deepEqual(violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => ({ target: n.target, summary: n.failureSummary })) })), [], name + ' ' + theme)
      audits.push({ name, theme, width: page.viewportSize().width })
      if (!capture) return
      await page.evaluate(() => document.fonts.ready)
      const path = join(output, name + '-' + theme + '.png')
      const png = await page.screenshot({ path, animations: 'disabled' })
      assert.equal(png.readUInt32BE(16), viewport.width)
      assert.equal(png.readUInt32BE(20), viewport.height)
      shots.push(path)
      console.log(path)
    }
    const alertSelector = 'dialog[open][role="alertdialog"]'
    const saveState = () => page.evaluate(() => localStorage.getItem('accounting-preview-vouchers-v1'))
    await page.goto(origin + '/vouchers')
    const more = page.getByRole('button', { name: voucher.voucher_number + ' 更多操作', exact: true }).first()
    const startDelete = async () => {
      await more.click()
      await page.getByRole('menuitem', { name: '删除', exact: true }).click()
      await expect(cancel).toBeFocused()
    }
    const beforeDelete = await saveState()
    await startDelete()
    await expect(dialog).toHaveAccessibleName('删除确认')
    await expect(dialog).toContainText('删除后可在凭证回收站恢复。桌面端会记录删除操作。')
    await page.keyboard.press('Shift+Tab')
    await expect(confirm).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(cancel).toBeFocused()
    await audit('voucher-delete-confirm', alertSelector)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(more).toBeFocused()
    assert.equal(await saveState(), beforeDelete)
    await startDelete()
    const duplicate = await page.evaluate(async () => {
      const { confirmAction } = await import('/src/components/ui/ConfirmDialog.tsx')
      return await confirmAction('重入测试，不得排队或覆盖当前确认')
    })
    assert.equal(duplicate, false)
    await expect(dialog).toHaveAccessibleName('删除确认')
    await chooseConfirmation(page, 'cancel')
    for (const dimension of ['user', 'company', 'period']) {
      await startDelete()
      await page.evaluate(async ({ dimension, company, previous }) => {
        if (dimension === 'user') {
          const { useAuthStore } = await import('/src/stores/authStore.ts')
          useAuthStore.setState(state => ({ user: { ...state.user, id: 'p4c-other-user' } }))
        } else if (dimension === 'company') {
          const { useCompanyStore } = await import('/src/stores/companyStore.ts')
          useCompanyStore.setState({ selectedCompanyId: company.id + '-other' })
        } else {
          const { usePeriodStore } = await import('/src/stores/periodStore.ts')
          usePeriodStore.getState().setCurrentPeriod(previous.id)
        }
      }, { dimension, company, previous })
      await expect(dialog).toHaveCount(0)
      assert.equal(await saveState(), beforeDelete)
      await page.goto(origin + '/vouchers')
    }

    await page.goto(origin + '/invoices/input')
    const invoiceActions = page.getByRole('group', { name: invoices[0].invoice_no + '操作', exact: true })
    await invoiceActions.getByRole('button', { name: '编辑', exact: true }).click()
    const editor = page.getByRole('dialog', { name: '进项发票编辑', exact: true })
    const name = editor.getByRole('textbox', { name: '销售方名称', exact: true })
    await name.fill('隔离测试未保存的名称')
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveAccessibleName('放弃未保存修改')
    assert.equal(await page.locator('dialog:modal').count(), 2)
    await expect(cancel).toBeFocused()
    assert.equal(await cancel.evaluate(node => {
      const box = node.getBoundingClientRect()
      return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
    }), true, 'Confirm dialog must receive clicks above the existing editor')
    await audit('stacked-discard-confirm', alertSelector)
    await page.setViewportSize({ width: 390, height: 844 })
    await audit('stacked-discard-mobile', alertSelector, false)
    await page.setViewportSize(viewport)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(editor).toBeVisible()
    await expect(name).toHaveValue('隔离测试未保存的名称')
    await expect(name).toBeFocused()
    await editor.getByRole('button', { name: '取消', exact: true }).click()
    await chooseConfirmation(page)
    await expect(editor).toHaveCount(0)

    await page.goto(origin + '/matching')
    await page.getByRole('button', { name: '复核发票 ' + invoices[1].invoice_no, exact: true }).click()
    await page.getByRole('combobox', { name: '目标凭证', exact: true }).selectOption(voucher.id)
    await page.getByRole('button', { name: '确认人工关联', exact: true }).click()
    await expect(dialog).toContainText('金额差异为 830.00 元')
    await audit('matching-confirm', alertSelector)
    await chooseConfirmation(page, 'cancel')
    assert.equal(await saveState(), beforeDelete)

    await page.goto(origin + '/dashboard')
    await expect(page.getByRole('heading', { name: '账套工作台', exact: true })).toBeVisible()
    await page.evaluate(async urls => {
      const dom = await import(urls.dom)
      const react = await import(urls.react)
      const { createRoot } = dom.default ?? dom
      const { createElement, useEffect } = react.default ?? react
      const { ToastProvider, useToast } = await import('/src/components/ui/Toast.tsx')
      function Fixture() {
        const { addToast } = useToast()
        useEffect(() => {
          addToast('资料复核完成，可继续处理本期凭证。', 'info', 0)
          addToast('草稿已保存，尚未审核或过账。', 'success', 0)
          addToast('附件原件未归档，请从本机重新选择。', 'warning', 0)
          addToast('导出未完成，请检查目标位置后重试。', 'error', 0)
        }, [addToast])
        return null
      }
      const root = document.createElement('div')
      root.id = 'p4c-toast-fixture'
      document.body.append(root)
      createRoot(root).render(createElement(ToastProvider, null, createElement(Fixture)))
    }, Object.fromEntries(modules))
    await expect(page.locator('#p4c-toast-fixture').getByRole('button', { name: '关闭提示' })).toHaveCount(4)
    await audit('toast-feedback', '#p4c-toast-fixture > div')
    await context.close()
  }
  assert.equal(shots.length, 8)
  assert.deepEqual(errors, [])
  assert.deepEqual(external, [])
  await writeFile(join(output, 'report.json'), JSON.stringify({
    viewport, shots, audits, errors, external, fixture: 'isolated Playwright browser data and mounted Toast fixture',
    scopeInvalidation: ['user', 'company', 'period'], focusLoop: true, topLayer: true, escapeIsolation: true, reentryRejected: true,
  }, null, 2) + '\n')
} finally {
  await browser?.close()
  await stopProcessTree(server)
}
