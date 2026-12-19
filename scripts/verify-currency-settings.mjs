import { chooseConfirmation } from './confirm-dialog.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'

const url = process.env.CURRENCY_SETTINGS_TEST_URL || 'http://127.0.0.1:1490'
let server, browser, scenes = 0, downloads = 0
try {
  try { await fetch(url) } catch {
    const target = new URL(url)
    server = spawnNpm(['run', 'dev', '--', '--host', target.hostname, '--port', target.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
    let ready = false
    for (let i = 0; i < 100; i++) { try { if ((await fetch(url)).ok) { ready = true; break } } catch {} await new Promise(resolve => setTimeout(resolve, 200)) }
    assert.ok(ready, 'currency settings test server did not start')
  }
  browser = await chromium.launch({ headless: true })
  fs.mkdirSync('output/playwright', { recursive: true })
  const data = accountingLayoutData()
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true })
  await context.addInitScript(({ company, period }) => {
    sessionStorage.setItem('auth_token', crypto.randomUUID())
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: company.id, periodId: period.id }))
    const currencies = [
      { id: 'cny', company_id: company.id, code: 'CNY', name: '人民币', exchange_rate: 1, is_base: 1 },
      { id: 'usd', company_id: company.id, code: 'USD', name: '美元', exchange_rate: 7.125, is_base: 0 },
      { id: 'long', company_id: company.id, code: 'ABCDEFGHIJKL', name: '币种名称'.repeat(50), exchange_rate: 7.12345678, is_base: 0 },
    ]
    window.__fxCurrencies = currencies; window.__fxRates = []; window.__fxCalls = []; window.__fxUnexpected = []; window.__fxLogs = []; window.__fxCompleted = []
    const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__fxCalls.push({ command, args })
      if (command === 'get_companies') return [company, { ...company, id: 'b', name: '隔离账套乙' }]
      if (['get_accounting_periods', 'ensure_periods'].includes(command)) return [{ ...period, company_id: args.companyId, id: args.companyId === 'b' ? 'b-period' : period.id, status: window.__fxClosed ? 'closed' : 'open' }]
      if (command === 'get_currency_settings') {
        if (window.__fxReadFail) throw new Error('模拟币种读取失败')
        const rows = structuredClone(window.__fxCurrencies.filter(row => row.company_id === args.companyId))
        if (window.__fxDelayRead) { window.__fxDelayRead = false; if (rows[1]) rows[1].name = '迟到旧币种'; await new Promise(resolve => window.__fxReleaseRead = resolve); window.__fxCompleted.push('read') }
        return { currencies: window.__fxForeign ? rows.map(row => ({ ...row, company_id: 'wrong' })) : rows, usage: rows.map(row => ({ currency_id: row.id, references: window.__fxUnknown ? null : { voucher_entries: 0, template_entries: 0, closing_rates: window.__fxRates.filter(rate => rate.currency_id === row.id).length, opening_allocations: 0, external_rows: 0 }, error: window.__fxUnknown ? '模板引用资料损坏' : null })) }
      }
      if (command === 'get_currency_closing_rates') return structuredClone(window.__fxRates.filter(row => row.company_id === args.companyId && row.period_id === args.periodId))
      if (command === 'get_operation_audit_logs') return structuredClone(window.__fxLogs.filter(row => row.company_id === args.companyId))
      if (command === 'calculate_exchange_adjustment') throw new Error('外币期初登记不等于调汇核算完成；尚未接通货币性项目、累计余额及受管凭证，不能试算')
      if (['create_currency', 'update_currency', 'delete_currency', 'save_currency_closing_rate', 'delete_currency_closing_rate'].includes(command)) {
        if (window.__fxWriteFail) throw new Error('模拟保存失败，原资料未改写')
        if (window.__fxDelayWrite) { window.__fxDelayWrite = false; await new Promise(resolve => window.__fxReleaseWrite = resolve); window.__fxCompleted.push('write') }
        let saved
        if (command === 'create_currency' || command === 'update_currency') {
          const { expected_currency, ...input } = args.input
          if (command === 'update_currency' && !equal(expected_currency, window.__fxCurrencies.find(row => row.id === input.id))) throw new Error('原定义已变化，请刷新核对')
          saved = { ...input, id: input.id || crypto.randomUUID() }
          window.__fxCurrencies = window.__fxCurrencies.filter(row => row.id !== saved.id).concat(saved)
        } else if (command === 'delete_currency') {
          if (!equal(args.expectedCurrency, window.__fxCurrencies.find(row => row.id === args.id))) throw new Error('原定义已变化')
          window.__fxCurrencies = window.__fxCurrencies.filter(row => row.id !== args.id)
        } else {
          const input = command === 'save_currency_closing_rate' ? args.input : args.expectedRate
          const currency = command === 'save_currency_closing_rate' ? input.expected_currency : args.expectedCurrency
          const base = command === 'save_currency_closing_rate' ? input.expected_base_currency : args.expectedBaseCurrency
          assertContext(currency, base)
          const current = window.__fxRates.find(row => row.company_id === input.company_id && row.period_id === input.period_id && row.currency_id === input.currency_id)
          const expected = command === 'save_currency_closing_rate' ? input.expected_rate : input
          if (current ? !equal(expected, current) : expected) throw new Error('汇率原定义已变化')
          if (window.__fxClosed) throw new Error('账期已结账')
          if (command === 'save_currency_closing_rate') {
            const { expected_rate, expected_currency, expected_base_currency, ...fields } = input
            saved = { ...fields, id: current?.id || crypto.randomUUID(), version: (current?.version || 0) + 1, created_at: current?.created_at || '2026-12-03T01:00:00Z', updated_at: '2026-12-03T02:00:00Z', updated_by: '隔离验收员 (fx-reviewer)' }
          }
          window.__fxRates = window.__fxRates.filter(row => row.id !== current?.id).concat(saved ? [saved] : [])
        }
        window.__fxLogs.push({ id: crypto.randomUUID(), company_id: args.companyId || args.input.company_id, module_name: '币种汇率', action: command, operator: '隔离验收员 (fx-reviewer)', object_ref: saved?.id || args.id || args.expectedRate?.id, created_at: '2026-12-03T02:00:00Z', detail: JSON.stringify({ before: args.expectedRate || args.input?.expected_rate || args.input?.expected_currency, after: saved }) })
        return saved && window.__fxMismatch ? { ...saved, exchange_rate: 999 } : saved || null
      }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') return { ...args.input, id: 'export', operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:'2026-11-30T00:00:00Z', expires_at: null }
      window.__fxUnexpected.push(command); throw new Error('Unexpected currency IPC: ' + command)
      function assertContext(currency, base) { if (!equal(currency, window.__fxCurrencies.find(row => row.id === currency?.id)) || !equal(base, window.__fxCurrencies.find(row => row.id === base?.id)) || base?.is_base !== 1) throw new Error('币种或本位币原定义已变化') }
    } }
  }, data)
  const page = await context.newPage(); page.setDefaultTimeout(8000)
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  await page.route('**/__currency-test', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">import {injectIntoGlobalHook} from "/@react-refresh";injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;const {useAuthStore}=await import("/src/stores/authStore.ts");useAuthStore.setState({isAuthenticated:true,user:{id:"fx-actor",username:"fx-reviewer",realName:"隔离验收员",role:"admin",roleId:null,permissions:[]}});history.replaceState(null,"","/settings/currencies");await import("/src/main.tsx");</script></body></html>' }))
  await page.goto(url + '/__currency-test')
  const root = page.locator('main').last(), dialog = page.getByRole('dialog')
  const flag = (key, value) => page.evaluate(([key, value]) => window[key] = value, [key, value])
  const selectCompany = id => page.evaluate(async id => { const { useCompanyStore } = await import('/src/stores/companyStore.ts'); useCompanyStore.getState().selectCompany(id) }, id)
  const audit = async (label, modal = false) => {
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
      for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: 1000 })
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, label + ': page overflow')
        assert.equal(await (modal ? dialog : root).evaluate(node => node.scrollWidth > node.clientWidth + 1), false, label + ': content overflow')
        const result = await new AxeBuilder({ page }).include(modal ? 'dialog[open]' : 'main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
        assert.deepEqual(result.violations.map(row => ({ id: row.id, nodes: row.nodes.map(node => node.target) })), [], label + ': accessibility')
        if (theme === 'dark' && width === 390 && ['readonly sourced quote', 'currency save failure'].includes(label)) await page.screenshot({ path: 'output/playwright/currency-' + label.replaceAll(' ', '-') + '-mobile-dark.png', fullPage: true })
        scenes++
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
  }
  const refresh = () => root.getByRole('button', { name: '刷新币种与汇率', exact: true }).click()
  const close = () => dialog.getByRole('button', { name: '关闭窗口' }).click()
  const visibleButton = name => root.getByRole('button', { name, exact: true }).filter({ visible: true })
  await expect(visibleButton('查看币种 USD')).toBeVisible()
  await audit('currency catalog with 200-character name')
  await page.screenshot({ path: 'output/playwright/currency-catalog-dark.png', fullPage: true })
  await visibleButton('查看币种 ABCDEFGHIJKL').click(); await expect(dialog.locator('input,select,textarea')).toHaveCount(0)
  await audit('readonly currency definition', true); await close()
  await expect(visibleButton('删除币种 CNY')).toBeDisabled()
  await visibleButton('编辑币种 CNY').click(); await expect(dialog.getByRole('textbox', { name: '币种编码' })).toBeDisabled(); await expect(dialog.getByRole('spinbutton', { name: '默认交易汇率' })).toBeDisabled(); await close()
  await visibleButton('编辑币种 USD').click(); await dialog.getByRole('textbox', { name: '币种名称' }).fill('美元新名称')
  await flag('__fxWriteFail', true); await dialog.getByRole('button', { name: '保存定义' }).click()
  await expect(dialog.getByRole('alert')).toContainText('模拟保存失败'); await expect(dialog.getByRole('textbox', { name: '币种名称' })).toHaveValue('美元新名称')
  await audit('currency save failure', true)
  await flag('__fxWriteFail', false); await dialog.getByRole('button', { name: '保存定义' }).click(); await expect(dialog).toHaveCount(0)
  assert.equal(await page.evaluate(() => window.__fxCurrencies.find(row => row.id === 'usd').exchange_rate), 7.125)
  await flag('__fxUnknown', true); await refresh(); await expect(root.getByText('待核对', { exact: true }).first()).toBeVisible()
  await expect(visibleButton('删除币种 USD')).toBeDisabled()
  await visibleButton('编辑币种 USD').click(); await expect(dialog.getByRole('textbox', { name: '币种编码' })).toBeDisabled(); await expect(dialog.getByRole('textbox', { name: '币种名称' })).toBeEnabled(); await close()
  await flag('__fxUnknown', false); await refresh()

  await root.getByRole('button', { name: '期末汇率', exact: true }).click()
  await expect(visibleButton('登记期末汇率 USD')).toBeVisible(); await expect(root.getByRole('cell', { name: '未登记', exact: true }).first()).toBeVisible()
  await visibleButton('登记期末汇率 USD').click(); await expect(dialog.getByRole('spinbutton', { name: '期末汇率', exact: true })).toHaveValue('')
  await dialog.getByRole('spinbutton', { name: '期末汇率', exact: true }).fill('7.12345678')
  await dialog.getByRole('textbox', { name: '汇率来源', exact: true }).fill('汇率来源'.repeat(50))
  await audit('closing quote editor', true)
  await dialog.getByRole('button', { name: '保存定义' }).click(); await expect(dialog).toHaveCount(0)
  await expect(visibleButton('修改期末汇率 USD')).toBeVisible()
  const firstQuote = await page.evaluate(() => window.__fxRates[0]); assert.equal(firstQuote.version, 1); assert.equal(firstQuote.rate_date, data.period.end_date)
  await audit('independent closing quote register')
  await page.screenshot({ path: 'output/playwright/currency-closing-dark.png', fullPage: true })
  await visibleButton('查看期末汇率 USD').click(); await expect(dialog.locator('input,select,textarea')).toHaveCount(0)
  await expect(dialog.getByText('隔离验收员 (fx-reviewer)', { exact: true })).toBeVisible(); await audit('readonly sourced quote', true); await close()
  const downloadEvent = page.waitForEvent('download'); await root.getByRole('button', { name: '导出Excel', exact: true }).click()
  const file = 'output/playwright/currency-closing.xlsx'; await (await downloadEvent).saveAs(file); downloads++
  const sheet = (await readXlsxFile(file))[0].data, head = sheet.findIndex(row => row[0] === '币种编码'), rows = sheet.slice(head + 1)
  assert.ok(head >= 0); const exported = rows.find(row => row[0] === 'USD'); assert.equal(exported[3], 7.12345678); assert.equal(exported[6], 1)
  assert.equal(rows.find(row => row[0] === 'ABCDEFGHIJKL')[3], null, 'missing quotes must not be exported as zero or default rate')
  await visibleButton('修改期末汇率 USD').click(); await dialog.getByRole('spinbutton', { name: '期末汇率', exact: true }).fill('7.4')
  await page.evaluate(() => window.__fxRates[0].version++)
  await dialog.getByRole('button', { name: '保存定义' }).click(); await expect(dialog.getByRole('alert')).toContainText('原定义已变化')
   await close(); await chooseConfirmation(page); await refresh()
  await visibleButton('修改期末汇率 USD').click(); await dialog.getByRole('spinbutton', { name: '期末汇率', exact: true }).fill('7.5')
  await flag('__fxMismatch', true); await dialog.getByRole('button', { name: '保存定义' }).click()
  await expect(dialog.getByRole('alert')).toContainText('回读不一致'); await expect(dialog.getByRole('button', { name: '保存定义' })).toBeDisabled()
  assert.equal(await page.evaluate(() => window.__fxRates[0].exchange_rate), 7.5)
  await flag('__fxMismatch', false); await dialog.getByRole('button', { name: '核对实际资料' }).click(); await expect(dialog).toHaveCount(0)
  await expect(visibleButton('修改期末汇率 USD')).toBeVisible()
  await visibleButton('删除期末汇率 USD').click(); await expect(dialog.getByRole('button', { name: '确认删除', exact: true })).toBeDisabled()
  await dialog.getByRole('checkbox').check(); await audit('acknowledged quote deletion', true)
  await dialog.getByRole('button', { name: '确认删除', exact: true }).click(); await expect(dialog).toHaveCount(0); await expect(visibleButton('登记期末汇率 USD')).toBeVisible()
  assert.equal(await page.evaluate(() => window.__fxRates.length), 0)
  assert.equal(await page.evaluate(() => window.__fxCurrencies.find(row => row.id === 'usd').exchange_rate), 7.125)
  await root.getByRole('button', { name: '调汇核对', exact: true }).click(); await expect(root.getByRole('status').filter({ hasText: '尚未接通货币性项目' })).toBeVisible()
  await root.getByRole('button', { name: '规则与日志', exact: true }).click(); await expect(dialog.getByText('隔离验收员 (fx-reviewer)', { exact: false }).first()).toBeVisible(); await audit('actual operation logs', true); await close()
  await root.getByRole('button', { name: '币种目录', exact: true }).click(); await expect(visibleButton('编辑币种 USD')).toBeVisible()
  await flag('__fxReadFail', true); await refresh(); await expect(root.getByRole('alert')).toContainText('模拟币种读取失败'); await expect(root.getByRole('button', { name: '新增币种', exact: true })).toBeDisabled()
  await flag('__fxReadFail', false); await flag('__fxForeign', true); await refresh(); await expect(root.getByRole('alert')).toContainText('不属于当前账套')
  await flag('__fxForeign', false); await refresh(); await expect(visibleButton('编辑币种 USD')).toBeVisible()
  await flag('__fxDelayRead', true); await refresh(); await expect.poll(() => page.evaluate(() => Boolean(window.__fxReleaseRead))).toBe(true)
  await selectCompany('b'); await expect(root.getByText('暂无币种定义。', { exact: true })).toBeVisible()
  await selectCompany(data.company.id); await expect(visibleButton('编辑币种 USD')).toBeVisible()
  await page.evaluate(() => window.__fxReleaseRead()); await expect.poll(() => page.evaluate(() => window.__fxCompleted.includes('read'))).toBe(true)
  await expect(root.getByText('迟到旧币种', { exact: true })).toHaveCount(0)
  await visibleButton('编辑币种 USD').click(); await dialog.getByRole('textbox', { name: '币种名称' }).fill('迟到写入已完成')
  await flag('__fxDelayWrite', true); await dialog.getByRole('button', { name: '保存定义' }).click(); await expect.poll(() => page.evaluate(() => Boolean(window.__fxReleaseWrite))).toBe(true)
  await selectCompany('b'); await expect(dialog).toHaveCount(0); await selectCompany(data.company.id); await expect(visibleButton('编辑币种 USD')).toBeVisible()
  await visibleButton('编辑币种 USD').click(); await dialog.getByRole('textbox', { name: '币种名称' }).fill('新窗口未保存内容')
  await page.evaluate(() => window.__fxReleaseWrite()); await expect.poll(() => page.evaluate(() => window.__fxCompleted.includes('write'))).toBe(true)
  await expect(dialog.getByRole('textbox', { name: '币种名称' })).toHaveValue('新窗口未保存内容')
   await close(); await chooseConfirmation(page);
  await flag('__fxClosed', true)
  await page.evaluate(async () => { const { usePeriodStore } = await import('/src/stores/periodStore.ts'); await usePeriodStore.getState().fetchPeriods('layout-company') })
  await root.getByRole('button', { name: '期末汇率', exact: true }).click(); await expect(visibleButton('登记期末汇率 USD')).toBeDisabled()
  assert.deepEqual(await page.evaluate(() => window.__fxUnexpected), []); assert.deepEqual(errors, [])
  await context.close()

  const preview = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await preview.addInitScript(({ company, period }) => {
    if (localStorage.getItem('__fxSeeded')) return
    localStorage.setItem('__fxSeeded', 'yes')
    localStorage.setItem('accounting-preview-companies-v1', JSON.stringify([company]))
    localStorage.setItem('accounting-preview-periods-v1', JSON.stringify([period]))
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: company.id, periodId: period.id }))
    localStorage.setItem('accounting-preview-currencies-v1', JSON.stringify([{ id: 'cny', company_id: company.id, code: 'CNY', name: '人民币', exchange_rate: 1, is_base: 1 }, { id: 'usd', company_id: company.id, code: 'USD', name: '美元', exchange_rate: 7.125, is_base: 0 }]))
  }, data)
  const view = await preview.newPage(); await view.goto(url + '/settings/currencies')
  const main = view.locator('main').last(), modal = view.getByRole('dialog')
  await main.getByRole('button', { name: '新增币种', exact: true }).click()
  await modal.getByRole('textbox', { name: '币种编码' }).fill('EUR'); await modal.getByRole('textbox', { name: '币种名称' }).fill('欧元')
  await modal.getByRole('spinbutton', { name: '默认交易汇率' }).fill('8.25'); await modal.getByRole('button', { name: '保存定义' }).click(); await expect(modal).toHaveCount(0)
  await view.reload(); await expect(main.getByRole('button', { name: '编辑币种 EUR', exact: true }).filter({ visible: true })).toBeVisible()
  await main.getByRole('button', { name: '期末汇率', exact: true }).click()
  await main.getByRole('button', { name: '登记期末汇率 EUR', exact: true }).filter({ visible: true }).click()
  await modal.getByRole('spinbutton', { name: '期末汇率', exact: true }).fill('8.3'); await modal.getByRole('textbox', { name: '汇率来源', exact: true }).fill('隔离预览登记')
  await modal.getByRole('button', { name: '保存定义' }).click(); await expect(modal).toHaveCount(0); await view.reload()
  await expect(main.getByRole('button', { name: '修改期末汇率 EUR', exact: true }).filter({ visible: true })).toBeVisible()
  assert.equal(await view.evaluate(() => JSON.parse(localStorage.getItem('accounting-preview-currency-closing-rates-v1'))[0].version), 1)
  await view.evaluate(() => localStorage.setItem('accounting-preview-currency-closing-rates-v1', '{broken'))
  await main.getByRole('button', { name: '刷新币种与汇率', exact: true }).click(); await expect(main.getByRole('alert')).toContainText('期末汇率')
  await preview.close()
  console.log(JSON.stringify({ result: 'passed', scenes, xlsxDownloads: downloads, previewPersistence: true, staleScopeSuppression: true, nativeIpcFixture: true, realDatabaseWrites: false }))
} finally { if (browser) await browser.close(); if (server) await stopProcessTree(server) }
