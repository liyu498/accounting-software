import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import AxeBuilder from '@axe-core/playwright'
import { expect } from '@playwright/test'
import { chromium } from 'playwright'
import { p2bReviewData } from '../tests/fixtures/p2b-review-data.mjs'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'
import { buildVoucherSourcePath } from '../src/lib/voucherSourceWorkflow.js'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'

const origin = 'http://127.0.0.1:1594'
const viewport = { width: 1440, height: 900 }
const output = 'output/playwright/p4b-review'
const { company, period, voucher, invoices, storage } = p2bReviewData()
const accounting = accountingLayoutData()
const invoice = invoices[1]
const posted = { ...voucher, id: 'p4b-opening', status: 'approved', total_debit: 12400, total_credit: 12400 }
posted.entries = [
  { ...voucher.entries[0], id: 'p4b-opening-1', voucher_id: posted.id, direction: 'debit', amount: 12400, currency_id: null, original_amount: null, exchange_rate: null },
  { ...voucher.entries[1], id: 'p4b-opening-2', voucher_id: posted.id, direction: 'credit', amount: 12400, currency_id: null, original_amount: null, exchange_rate: null },
]
storage['accounting-preview-vouchers-v1'].push(posted)
storage['accounting-preview-account-code-data-v1'] = posted.entries.map(entry => ({
  company_id: company.id, code: entry.account_code, name: entry.account_name, account_type: entry.direction === 'debit' ? 'asset' : 'liability',
  normal_balance: entry.direction, level: 1, is_detail: 1, is_enabled: 1, has_auxiliary: 0, has_quantity: 0,
}))
storage['accounting-preview-currencies-v1'] = [{ id: 'p4b-cny', company_id: company.id, code: 'CNY', name: '人民币', exchange_rate: 1, is_base: 1 }]
const shots = [], checks = [], errors = [], external = []
const server = spawnNpm(['run', 'preview', '--', '--host', '127.0.0.1', '--port', '1594', '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
let browser
try {
  let ready = false
  for (let i = 0; i < 100 && server.exitCode === null; i++) {
    try { if ((await fetch(origin)).ok) { ready = true; break } } catch {}
    await delay(200)
  }
  assert.ok(ready, 'Production preview did not start')
  await mkdir(output, { recursive: true })
  browser = await chromium.launch({ headless: true })
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport, colorScheme: theme })
    await context.addInitScript(({ seeds, theme, company, period, balance }) => {
      for (const [key, value] of Object.entries(seeds)) localStorage.setItem(key, JSON.stringify(value))
      localStorage.setItem('app-theme-mode', theme)
      window.__p4bRevoked = []
      const revoke = URL.revokeObjectURL.bind(URL)
      URL.revokeObjectURL = url => { window.__p4bRevoked.push(url); revoke(url) }
      window.__p4bUnexpected = []
      if (['/reports/balance-sheet', '/bank/reconciliation'].includes(location.pathname)) {
        const bank = seeds['accounting-preview-agency-data-v1'].bankTransactions[0]
        sessionStorage.setItem('auth_token', crypto.randomUUID())
        window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
          if (command === 'create_export_job') return { ...args.input, id: 'p4b-export', operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at: '2026-11-30T00:00:00Z', expires_at: null }
          const responses = {
            check: { is_authenticated: true, user: { id: 'p4b-review-user', username: 'qa-reviewer', real_name: '隔离验收员', role: 'admin', role_id: null, permissions: [] } },
            get_local_backup_status: { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null },
            get_companies: [company],
            ensure_periods: [period],
            get_accounting_periods: [period],
            get_balance_sheet: balance,
            get_report_snapshots: [],
            get_bank_transactions: [bank],
            get_bank_reconciliation_records: [{ id: 'p4b-reconciliation', company_id: company.id, period: bank.period, reconciliation_no: 'QA-RC-001', reconciliation_date: bank.transaction_date, bank_transaction_id: bank.id, account_name: bank.account_name, transaction_no: bank.serial_no, summary: '服务收款对账（模拟数据）', bank_amount: 1130, book_amount: 1100, difference_amount: 30, voucher_no: null, match_status: '金额不符', owner: '隔离验收员', status: '待处理', note: '待核对差额', created_at: '', updated_at: '' }],
          }
          if (Object.hasOwn(responses, command)) return responses[command]
          window.__p4bUnexpected.push(command)
          throw Error('Unexpected P4-B review IPC: ' + command)
        } }
      }
    }, { seeds: storage, theme, company, period, balance: accounting.balance })
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) { external.push(url.href); return route.abort() }
      return route.continue()
    })
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    const audit = async (name, scope = 'main main') => {
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), theme === 'dark')
      const overflow = await page.evaluate(() => Math.max(document.documentElement.scrollWidth - innerWidth, ...Array.from(document.querySelectorAll('main, .voucher-sheet, #voucher-reference-panel'), node => node.scrollWidth - node.clientWidth)))
      assert.ok(overflow <= 0, name + ': horizontal overflow ' + overflow)
      const { violations } = await new AxeBuilder({ page }).include(scope).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
      assert.deepEqual(violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => ({ target: n.target, summary: n.failureSummary })) })), [], name + ' ' + theme)
      checks.push({ name, theme, width: page.viewportSize().width })
    }
    const shot = async name => {
      assert.deepEqual(page.viewportSize(), viewport)
      await page.evaluate(() => document.fonts.ready)
      const file = join(output, name + '-' + theme + '.png')
      const png = await page.screenshot({ path: file, animations: 'disabled' })
      assert.equal(png.readUInt32BE(16), viewport.width)
      assert.equal(png.readUInt32BE(20), viewport.height)
      shots.push(file)
      console.log(file)
    }
    const chooseAccount = async (index, code, name) => {
      const control = page.getByRole('combobox', { name: '分录 ' + index + ' 会计科目', exact: true })
      await control.fill(code)
      await page.getByRole('option', { name: code + ' ' + name }).click()
    }
    await page.goto(origin + '/vouchers/new')
    const toggle = page.getByRole('button', { name: '单据对照', exact: true })
    const panel = page.getByRole('complementary', { name: '单据对照资料', exact: true })
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(panel).toHaveCount(0)
    const sheet = page.getByRole('table', { name: '凭证分录', exact: true })
    await chooseAccount(1, '1001', '库存现金')
    await expect(sheet.getByText(/余额 .12,400\.00 \(借\)/)).toBeVisible()
    await expect(page.getByRole('list', { name: '录入快捷键' }).locator('kbd')).toHaveCount(7)
    const debit = page.getByRole('textbox', { name: '分录 1 借方金额', exact: true })
    const credit = page.getByRole('textbox', { name: '分录 1 贷方金额', exact: true })
    await credit.fill('13000')
    await expect(sheet.getByText(/预计余额 .600\.00 \(贷\)/)).toBeVisible()
    await expect(sheet.getByText('预计借方余额为负，请核对', { exact: true })).toBeVisible()
    await chooseAccount(2, '1001', '库存现金')
    await page.getByRole('textbox', { name: '分录 2 借方金额', exact: true }).fill('1000')
    await expect(sheet.getByText(/预计余额 .400\.00 \(借\)/)).toHaveCount(2)
    await expect(sheet.getByText('预计借方余额为负，请核对', { exact: true })).toHaveCount(0)
    await credit.fill('')
    await debit.fill('450')
    await debit.press('~')
    await expect(sheet.getByText(/预计余额 .12,950\.00 \(借\)/)).toHaveCount(2)
    await page.getByRole('heading', { name: '新增会计凭证草稿', exact: true }).click()
    const keyBar = await page.getByRole('list', { name: '录入快捷键' }).boundingBox()
    assert.ok(keyBar && keyBar.y >= 0 && keyBar.y + keyBar.height <= viewport.height, 'Shortcut keycaps must fit in the first viewport')
    await audit('voucher-balance', '.voucher-sheet')
    await shot('voucher-entry-balance')

    await page.goto(origin + buildVoucherSourcePath({ kind: 'invoice', id: invoice.id }))
    await expect(page.getByText(/来源：销项发票/)).toBeVisible()
    await toggle.click()
    await expect(panel).toContainText(invoice.invoice_no)
    await expect(panel).toContainText(invoice.seller_tax_id)
    await expect(panel).toContainText(invoice.buyer_tax_id)
    const receipt = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 630; canvas.height = 330
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 630, 330)
      ctx.fillStyle = '#145369'; ctx.font = 'bold 25px sans-serif'; ctx.fillText('原始单据 · 验收样张', 28, 49)
      ctx.fillStyle = '#18202a'; ctx.font = '17px sans-serif'
      for (const [index, line] of ['单据编号    QA-OUT-202611001', '项目名称    界面验收服务', '不含税额    ¥1,000.00', '税额            ¥130.00', '价税合计    ¥1,130.00'].entries()) {
        ctx.fillText(line, 28, 101 + index * 40)
        ctx.fillStyle = '#e2e8f0'; ctx.fillRect(28, 111 + index * 40, 574, 1); ctx.fillStyle = '#18202a'
      }
      return canvas.toDataURL('image/png').split(',')[1]
    })
    const chooser = page.waitForEvent('filechooser')
    await panel.getByRole('button', { name: '添加对照附件', exact: true }).click()
    await (await chooser).setFiles({ name: '原始单据-验收样张.png', mimeType: 'image/png', buffer: Buffer.from(receipt, 'base64') })
    const preview = panel.getByRole('img', { name: '原始单据-验收样张.png预览', exact: true })
    await expect(preview).toBeVisible()
    await expect.poll(() => preview.evaluate(image => image.naturalWidth)).toBe(630)
    for (const width of [1920, 1440, 1024, 390]) {
      await page.setViewportSize({ width, height: viewport.height })
      const left = await panel.boundingBox()
      const right = await page.locator('form').first().boundingBox()
      assert.ok(width >= 1280 ? left.x + left.width <= right.x : left.y + left.height <= right.y, 'split ' + width)
      await audit('voucher-split', '.voucher-sheet')
      if (width === 1440) await shot('voucher-entry-split')
    }
    const blob = await preview.getAttribute('src')
    await toggle.click()
    await expect(panel).toHaveCount(0)
    await expect.poll(() => page.evaluate(url => window.__p4bRevoked.includes(url), blob)).toBe(true)
    await page.setViewportSize(viewport)

    for (const [name, route, heading] of [
      ['period-closing', '/period-closing', '期末结转与结账'],
      ['financial-statement', '/reports/balance-sheet', '资产负债表'],
      ['bank-reconciliation', '/bank/reconciliation', '银行对账'],
    ]) {
      await page.goto(origin + route)
      await expect(page.getByRole('heading', { name: heading, exact: true }).first()).toBeVisible()
      if (name === 'financial-statement') await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeEnabled()
      if (name === 'bank-reconciliation') await expect(page.getByText('QA-RC-001', { exact: true }).filter({ visible: true })).toBeVisible()
      assert.deepEqual(await page.evaluate(() => window.__p4bUnexpected), [])
      const rules = page.getByRole('button', { name: '规则与日志', exact: true })
      await expect(rules).toBeVisible()
      await audit(name)
      await shot(name)
      await rules.click()
      const dialog = page.getByRole('dialog', { name: '规则与日志', exact: true })
      await expect(dialog).toBeVisible()
      await audit(name + '-rules', 'dialog[open]')
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
    }
    await context.close()
  }
  assert.equal(shots.length, 10)
  assert.deepEqual(errors, [])
  assert.deepEqual(external, [])
  await writeFile(join(output, 'report.json'), JSON.stringify({ viewport, shots, checks, errors, external, data: 'production frontend with isolated browser preview and read-only desktop response fixtures', period: period.id, imageUrlReleased: true }, null, 2) + '\n')
} finally {
  await browser?.close()
  await stopProcessTree(server)
}
