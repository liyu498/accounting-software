import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
import {attachExportArchiveGateway,startNativeExportGateway} from './export-native-gateway.mjs'

const baseUrl = process.env.ACCOUNTING_LAYOUT_URL || 'http://127.0.0.1:1423'
const url = new URL(baseUrl)
let server
try { await fetch(baseUrl) } catch {
  server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let attempt = 0; attempt < 100; attempt++) {
    try { ready = (await fetch(baseUrl)).ok } catch { /* Server is still starting. */ }
    if (ready) break
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  if (!ready) { await stopProcessTree(server); throw new Error('Accounting layout server did not start') }
}
const browser = await chromium.launch({ headless: true })
fs.mkdirSync('output/playwright', { recursive: true })
const results = []
let gateway
try {
  gateway=await startNativeExportGateway()
  for (const system of ['small_enterprise', 'enterprise', 'non_profit', 'cooperative']) {
    const data = accountingLayoutData(system)
    data.periods = [{ ...data.period, id: 'layout-october', period_month: 10, start_date: '2026-10-01', end_date: '2026-10-31' }, data.period]
    data.earlierTrial = structuredClone(data.trial)
    data.earlierTrial.items[0] = { ...data.earlierTrial.items[0], opening_debit: 950, period_debit: 50, closing_debit: 1000, cumulative_debit: 50 }
    data.multiGeneral = structuredClone(data.general)
    data.multiGeneral[0].entries = [
      { ...data.general[0].entries[0], source_account_code: '100101', source_account_name: '账户甲', amount: 100 },
      { ...data.general[0].entries[0], source_account_code: '100102', source_account_name: '账户乙', amount: -25 },
      { ...data.general[0].entries[0], source_account_code: '100101', source_account_name: '账户甲', direction: 'credit', amount: 30 },
    ]
    data.snapshots = [['balance_sheet', data.balance], ['income_statement', data.income], ['cash_flow', data.cash], ['equity_change', data.equity]].map(([type, report]) => ({ id: `snapshot-${type}`, company_id: data.company.id, period_id: data.period.id, report_type: type, version: 1, template_id: null, template_name: report.template_name, snapshot_json: JSON.stringify({ schemaVersion: 1, companyId: data.company.id, periodId: data.period.id, reportType: type, report }), source_fingerprint: `original-${type}`, template_fingerprint: 'original-template', generated_by: '历史制表人', generated_at: '2026-11-25 12:00:00', published_at: '2026-11-25 12:00:00' }))
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
    await attachExportArchiveGateway(context,gateway)
    await context.addInitScript(data => {
      sessionStorage.setItem('auth_token', crypto.randomUUID())
      localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
      window.__layoutCommands = []
      window.__layoutScopes = []
      window.__layoutCompleted = []
      window.__layoutInitialInputs = []
      window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
        if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
        window.__layoutCommands.push(command)
        window.__layoutScopes.push({ command, accountCode: args?.accountCode, periodId: args?.periodId, auxiliaryItemId: args?.auxiliaryItemId, startDate: args?.startDate, endDate: args?.endDate })
        const responses = {
          get_companies: [data.company], ensure_periods: data.periods, get_accounting_periods: data.periods,
          get_report_snapshots: data.snapshots.filter(item => item.period_id === args?.periodId && item.report_type === args?.reportType), get_report_snapshot: null, publish_report_snapshot: null,
          get_balance_sheet: data.balance, get_income_statement: data.income,
          get_cash_flow_statement: data.cash, get_equity_change_statement: data.equity,
          get_trial_balance: data.trial, get_general_ledger: data.general, get_subsidiary_ledger: data.subsidiary,
          get_auxiliary_categories: data.categories, get_all_auxiliary_items: data.auxiliaryItems,
          get_auxiliary_balance: data.auxiliaryBalance, get_auxiliary_ledger: data.auxiliaryLedger,
          get_auxiliary_opening_balances: data.auxiliaryOpenings, save_auxiliary_opening_balances: null,
          get_initial_balances: data.initial, save_initial_balance: null, delete_initial_balance: null,
          validate_initial_balances: null, finalize_initial_balances: null,
          get_account_codes: window.__layoutScenario === 'tree' ? data.treeChart : data.chart, get_local_files: [],
        }
        if (!(command in responses)) throw new Error(`Unexpected layout IPC command: ${command}`)
        if (command === 'get_report_snapshots' && window.__layoutFailHistory) throw new Error('模拟历史列表读取失败')
        if (command === 'get_report_snapshot') {
          if (window.__layoutFailSnapshot) throw new Error('模拟快照读取失败')
          const found = data.snapshots.find(item => item.id === args.id && item.company_id === args.companyId)
          if (window.__layoutDelaySnapshot) await new Promise(resolve => setTimeout(resolve, 250))
          window.__layoutCompleted.push({ command, id: args.id })
          return window.__layoutCorruptSnapshot ? { ...found, snapshot_json: '{}' } : found
        }
        if (command === 'publish_report_snapshot') {
          if (window.__layoutFailPublish) throw new Error('模拟快照发布失败')
          const snapshot = { ...data.snapshots.find(item => item.report_type === args.reportType), id: 'published-layout-snapshot', version: 2 }
          data.snapshots.unshift(snapshot)
          return snapshot
        }
        if (['get_balance_sheet', 'get_income_statement', 'get_cash_flow_statement'].includes(command)) {
          if (window.__layoutFailReport) throw new Error('模拟报表读取失败')
          const result = structuredClone(responses[command])
          result.period_id = args.periodId
          if (args.periodId === 'layout-october') {
            if (window.__layoutDelayReport) await new Promise(resolve => setTimeout(resolve, 250))
            for (const row of result.items) if ('current_amount' in row) row.current_amount *= 0.5
            if (command === 'get_balance_sheet') result.items[0].ending_balance = 555.55
            window.__layoutCompleted.push({ command, periodId: args.periodId })
          }
          if (command === 'get_balance_sheet' && window.__layoutLiveUpdated) result.items[0].ending_balance = 2345.67
          return result
        }
        if (command === 'get_initial_balances') {
          if (window.__layoutFailInitialRead) throw new Error('模拟期初读取失败')
          if (args.periodId === 'layout-october') {
            if (window.__layoutDelayInitial) await new Promise(resolve => setTimeout(resolve, 220))
            window.__layoutCompleted.push({ command, periodId: args.periodId })
            return { ...data.initial, rows: [], finalized_at: null }
          }
          return structuredClone(data.initial)
        }
        if (command === 'save_initial_balance') {
          window.__layoutInitialInputs.push({ companyId: args.companyId, ...args.input })
          if (window.__layoutFailInitialSave) throw new Error('模拟期初保存失败')
          const account = data.chart.find(item => item.code === args.input.account_code)
          data.initial.rows = [...data.initial.rows.filter(row => row.account_code !== account.code), { account_code: account.code, account_name: account.name, account_type: account.account_type, account_level: 1, is_detail: true, is_enabled: true, opening_debit: args.input.opening_debit, opening_credit: args.input.opening_credit, updated_at: '' }].sort((a, b) => a.account_code.localeCompare(b.account_code))
          return null
        }
        if (command === 'delete_initial_balance') { data.initial.rows = data.initial.rows.filter(row => row.account_code !== args.accountCode); return null }
        if (command === 'validate_initial_balances') {
          const difference = data.initial.rows.reduce((sum, row) => sum + row.opening_debit - row.opening_credit, 0)
          const account = data.initial.rows.find(row => row.account_code === '1001')
          const allocation = data.auxiliaryOpenings.rows.reduce((sum, row) => sum + row.opening_debit - row.opening_credit, 0)
          const complete = Math.abs(allocation - (account?.opening_debit || 0) + (account?.opening_credit || 0)) < 0.005
          return { is_balanced: Math.abs(difference) < 0.005 && complete, message: !complete ? '辅助期初分配未一致' : Math.abs(difference) < 0.005 ? '期初试算平衡' : '期初试算不平衡' }
        }
        if (command === 'finalize_initial_balances') {
          data.initial.finalized_at = '2026-11-26 12:00:00'; data.initial.finalized_by = '界面验收员'
          data.period.initial_balances_finalized_at = data.initial.finalized_at
          return null
        }
        if (command === 'get_auxiliary_opening_balances') {
          const financial = data.initial.rows.find(row => row.account_code === '1001')
          return { ...data.auxiliaryOpenings, accounts: data.auxiliaryOpenings.accounts.map(row => ({ ...row, opening_debit: financial?.opening_debit || 0, opening_credit: financial?.opening_credit || 0, locked: Boolean(data.initial.finalized_at) })) }
        }
        if (command === 'get_general_ledger' && window.__layoutFailGeneral) throw new Error('模拟总账读取失败')
        if (command === 'get_auxiliary_balance' && window.__layoutFailAuxiliary) throw new Error('模拟辅助账读取失败')
        if (command === 'get_auxiliary_balance' && window.__layoutMissingOpening) return { ...data.auxiliaryBalance, rows: data.auxiliaryBalance.rows.map(row => ({ ...row, beginning_debit: null, beginning_credit: null, ending_debit: null, ending_credit: null })), opening_issues: [{ account_code: '1001', account_name: '库存现金', category_id: 'customers', category_name: '客户', ledger_opening: 1000, allocated_opening: 600 }] }
        if (command === 'save_auxiliary_opening_balances') {
          window.__layoutSavedOpenings = args.input
          data.auxiliaryOpenings.rows = args.input.allocations.map(row => ({ ...row, item_code: data.auxiliaryItems.find(item => item.id === row.item_id).code, item_name: data.auxiliaryItems.find(item => item.id === row.item_id).name, account_code: args.input.account_code, account_name: '库存现金', category_id: args.input.category_id }))
          return null
        }
        if (command === 'get_auxiliary_ledger' && args.auxiliaryItemId === 'item-b') {
          await new Promise(resolve => setTimeout(resolve, 220))
          window.__layoutCompleted.push({ command, item: 'item-b' })
          return { ...data.auxiliaryLedger, rows: data.auxiliaryLedger.rows.map(row => ({ ...row, balance_direction: '贷', summary: row.row_kind === 'entry' ? '项目乙流水' : row.summary })) }
        }
        if (command === 'get_trial_balance' && args.periodId === 'layout-october') return data.earlierTrial
        if (command === 'get_general_ledger' && window.__layoutScenario === 'multi') return data.multiGeneral
        if (command === 'get_subsidiary_ledger' && window.__layoutScenario === 'tree' && args.accountCode === '1001') return data.treeSubsidiary
        if (command === 'get_subsidiary_ledger' && args.accountCode !== '1001') {
          await new Promise(resolve => setTimeout(resolve, 250))
          window.__layoutCompleted.push({ command, accountCode: args.accountCode })
          return data.subsidiary.map(row => ({ ...row, debit: 0, credit: row.voucher_id ? 200 : 0, balance_direction: '贷' }))
        }
        return responses[command]
      } }
    }, data)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (/Encountered two children with the same key/.test(message.text())) errors.push(message.text()) })
    await page.route('**/__layout-test', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
      import { injectIntoGlobalHook } from '/@react-refresh';
      injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type;
      const { useAuthStore } = await import('/src/stores/authStore.ts');
      useAuthStore.setState({isAuthenticated:true,user:{id:'ui-actor',username:'ui-reviewer',realName:'界面验收员',role:'admin',roleId:null,permissions:[]}});
      history.replaceState(null,'','/reports/balance-sheet');
      await import('/src/main.tsx');
    </script></body></html>` }))
    await page.goto(`${baseUrl}/__layout-test`)
    await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' })
    const reportTable = page.getByRole('table', { name: '资产负债表', exact: true })
    await expect(reportTable).toBeVisible().catch(async error => {
      console.error(JSON.stringify({ errors, body: (await page.locator('body').innerText()).slice(0, 1600) }))
      throw error
    })
    assert.equal(await reportTable.getByRole('columnheader').count(), 8)
    assert.deepEqual(await reportTable.getByRole('columnheader').allTextContents(), ['资产', '行次', '期末余额', '年初余额', system === 'non_profit' ? '负债和净资产' : system === 'cooperative' ? '负债和成员权益' : '负债和所有者权益', '行次', '期末余额', '年初余额'])
    await expect(reportTable.getByRole('cell', { name: '-12.34', exact: true }).first()).toHaveClass(/text-red-600/)
    await expect(reportTable.getByRole('cell', { name: '货币资金', exact: true })).toBeVisible()
    await expect(page.getByRole('navigation', { name: '财务报表', exact: true })).toBeVisible()
    assert.equal(await page.getByRole('button', { name: '下一页', exact: true }).count(), 0)
    if (system === 'small_enterprise') {
      await page.evaluate(() => { window.__layoutLiveUpdated = true })
      await page.getByRole('button', { name: '重新取数', exact: true }).click()
      await expect(reportTable.getByRole('cell', { name: '2,345.67', exact: true })).toBeVisible()
      await page.getByRole('button', { name: /^历史版本/ }).click()
      await page.getByRole('button', { name: /第 1 版.*历史制表人/ }).click()
      await expect(reportTable.getByRole('cell', { name: '1,234.56', exact: true }).first()).toBeVisible()
      await expect(reportTable.getByRole('cell', { name: '2,345.67', exact: true })).toHaveCount(0)
      await expect(page.getByRole('button', { name: '返回实时取数', exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '发布快照', exact: true })).toBeDisabled()
      await page.getByRole('button', { name: '返回实时取数', exact: true }).click()
      await expect(reportTable.getByRole('cell', { name: '2,345.67', exact: true })).toBeVisible()
      await page.evaluate(() => { window.__layoutLiveUpdated = false })
      await page.getByRole('button', { name: '重新取数', exact: true }).click()
      await expect(reportTable.getByRole('cell', { name: '2,345.67', exact: true })).toHaveCount(0)
      await page.evaluate(() => { window.__layoutFailReport = true })
      await page.getByRole('button', { name: '重新取数', exact: true }).click()
      await expect(page.getByRole('alert').getByText(/读取财务报表失败.*模拟报表读取失败/)).toBeVisible()
      await expect(reportTable).toHaveCount(0)
      await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
      await expect(page.getByRole('button', { name: '发布快照', exact: true })).toBeDisabled()
      await page.evaluate(() => { window.__layoutFailReport = false; window.__layoutDelayReport = true })
      await page.getByRole('combobox', { name: '报表账期', exact: true }).selectOption('layout-october')
      await page.getByRole('combobox', { name: '报表账期', exact: true }).selectOption(data.period.id)
      await page.waitForFunction(() => window.__layoutCompleted.some(item => item.command === 'get_balance_sheet' && item.periodId === 'layout-october'))
      await expect(reportTable).toBeVisible()
      await expect(reportTable.getByRole('cell', { name: '555.55', exact: true })).toHaveCount(0)
      await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeEnabled()
      await page.evaluate(() => { window.__layoutFailHistory = true })
      await page.getByRole('button', { name: /^历史版本/ }).click()
      await expect(page.getByRole('alert').getByText(/读取报表历史版本失败.*模拟历史列表读取失败/)).toBeVisible()
      await expect(page.getByText('当前范围尚未发布快照。', { exact: true })).toHaveCount(0)
      await page.evaluate(() => { window.__layoutFailHistory = false })
      await page.getByRole('button', { name: '重试历史版本', exact: true }).click()
      const firstVersion = page.getByRole('button', { name: /第 1 版.*历史制表人/ })
      await expect(firstVersion).toBeVisible()
      await page.evaluate(() => { window.__layoutFailSnapshot = true })
      await firstVersion.click()
      await expect(page.getByText(/打开报表历史版本失败.*模拟快照读取失败/)).toBeVisible()
      await expect(reportTable).toHaveCount(0)
      await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
      await page.evaluate(() => { window.__layoutFailSnapshot = false; window.__layoutCorruptSnapshot = true })
      await firstVersion.click()
      await expect(page.getByText(/打开报表历史版本失败.*数据版本/)).toBeVisible()
      await expect(reportTable).toHaveCount(0)
      await page.evaluate(() => { window.__layoutCorruptSnapshot = false; window.__layoutDelaySnapshot = true })
      const snapshotCount = await page.evaluate(() => window.__layoutCompleted.filter(item => item.command === 'get_report_snapshot').length)
      await firstVersion.click()
      await page.getByRole('button', { name: '返回实时取数', exact: true }).click()
      await page.waitForFunction(before => window.__layoutCompleted.filter(item => item.command === 'get_report_snapshot').length > before, snapshotCount)
      await expect(reportTable).toBeVisible()
      await expect(page.getByRole('button', { name: '返回实时取数', exact: true })).toHaveCount(0)
      await page.evaluate(() => { window.__layoutDelaySnapshot = false })
      page.once('dialog', dialog => dialog.dismiss())
      await page.getByRole('button', { name: '发布快照', exact: true }).click()
      assert.equal((await page.evaluate(() => window.__layoutCommands)).filter(command => command === 'publish_report_snapshot').length, 0)
      await page.evaluate(() => { window.__layoutFailPublish = true })
      page.once('dialog', dialog => dialog.accept())
      await page.getByRole('button', { name: '发布快照', exact: true }).click()
      await expect(page.getByText(/发布报表快照失败.*模拟快照发布失败/)).toBeVisible()
      await expect(reportTable).toBeVisible()
      await page.evaluate(() => { window.__layoutFailPublish = false })
      page.once('dialog', dialog => dialog.accept())
      await page.getByRole('button', { name: '发布快照', exact: true }).click()
      await expect(page.getByText('只读快照 · 第 2 版 · 发布人 历史制表人', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: '返回实时取数', exact: true }).click()
    }
    if (system === 'small_enterprise') {
      await page.locator('a[href="/reports/trial-balance"]').first().click()
      const trial = page.getByRole('table', { name: '科目余额表', exact: true })
      await expect(trial).toBeVisible()
      for (const group of ['期初余额', '本期发生额', '本年累计发生额', '期末余额']) await expect(trial.getByRole('columnheader', { name: group, exact: true })).toBeVisible()
      await page.getByRole('checkbox', { name: '显示本年累计', exact: true }).uncheck()
      await expect(trial.getByRole('columnheader', { name: '本年累计发生额', exact: true })).toHaveCount(0)
      await page.getByRole('checkbox', { name: '显示本年累计', exact: true }).check()
      await page.getByRole('button', { name: '显示查询条件', exact: true }).click()
      const queryForm = page.getByRole('form', { name: '账簿查询条件', exact: true })
      await queryForm.getByRole('combobox', { name: '起始科目', exact: true }).fill('库存')
      await queryForm.getByRole('combobox', { name: '起始科目', exact: true }).press('Enter')
      await queryForm.getByRole('combobox', { name: '截止科目', exact: true }).fill('1001')
      await queryForm.getByRole('combobox', { name: '截止科目', exact: true }).press('Enter')
      await queryForm.getByRole('button', { name: '查询', exact: true }).click()
      await expect(trial.locator('tbody tr')).toHaveCount(1)
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 1000 })
          const audit = await new AxeBuilder({ page }).include('form[aria-label="账簿查询条件"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
          assert.deepEqual(audit.violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => ({ target: node.target, reason: node.failureSummary })) })), [], `ledger query/${theme}/${width}: accessibility`)
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false)
          await page.screenshot({ path: `output/playwright/accounting-ledger-query-${theme}-${width}.png`, fullPage: true })
        }
      }
      await page.setViewportSize({ width: 1440, height: 1000 })
      await page.getByRole('button', { name: '重置', exact: true }).click()
      await page.getByRole('checkbox', { name: '无发生额不显示', exact: true }).check()
      await page.getByRole('button', { name: '查询', exact: true }).click()
      await expect(trial.locator('tbody tr')).toHaveCount(2)
      await page.getByRole('button', { name: '重置', exact: true }).click()
      await page.getByRole('combobox', { name: '起始账期', exact: true }).selectOption('layout-october')
      await page.getByRole('button', { name: '查询', exact: true }).click()
      await expect(trial.locator('tbody tr').first().getByRole('cell').nth(2)).toHaveText('950.00')
      await expect(trial.locator('tbody tr').first().getByRole('cell').nth(4)).toHaveText('250.00')
      await expect(trial.locator('tbody tr').first().getByRole('cell').nth(6)).toHaveText('250.00')
      await expect(page.getByRole('button', { name: '2026-11', exact: true })).toBeVisible()
      await page.locator('a[href="/reports/account-summary"]').first().click()
      const summary = page.getByRole('table', { name: '科目汇总表', exact: true })
      await expect(summary).toBeVisible()
      assert.deepEqual(await summary.getByRole('columnheader').allTextContents(), ['科目编码', '科目名称', '借方金额', '贷方金额'])
      await page.evaluate(() => { window.__layoutFailGeneral = true })
      await page.getByRole('button', { name: '重新取数', exact: true }).click()
      await expect(page.getByText(/读取账簿失败.*模拟总账读取失败/)).toBeVisible()
      await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
      await expect(summary).toHaveCount(0)
      await page.evaluate(() => { window.__layoutFailGeneral = false })
      await page.getByRole('button', { name: '重新取数', exact: true }).click()
      await expect(summary).toBeVisible()
      await page.locator('a[href="/reports/general-ledger"]').first().click()
      const ledger = page.getByRole('table', { name: '总账', exact: true })
      await expect(ledger).toBeVisible()
      assert.deepEqual(await ledger.getByRole('columnheader').allTextContents(), ['科目编码', '科目名称', '期间', '摘要', '借方', '贷方', '方向', '余额'])
      assert.equal(await ledger.locator('tbody tr').count(), 9)
      await expect(ledger.getByRole('cell', { name: '250.00', exact: true }).first()).toBeVisible()
      await page.getByRole('button', { name: '显示查询条件', exact: true }).click()
      await page.getByRole('combobox', { name: '起始账期', exact: true }).selectOption('layout-october')
      await page.getByRole('button', { name: '查询', exact: true }).click()
      await expect(ledger.locator('tbody tr')).toHaveCount(18)
      await page.getByRole('button', { name: '重置', exact: true }).click()
      await expect(ledger.locator('tbody tr')).toHaveCount(9)
      await ledger.getByRole('link', { name: '预收账款', exact: true }).click()
      const directory = page.getByRole('navigation', { name: '科目目录', exact: true })
      await expect(directory).toBeVisible()
      await expect(page.getByRole('heading', { name: '2203 预收账款', exact: true })).toBeVisible()
      const detail = page.getByRole('table', { name: '明细账', exact: true })
      await expect(detail.getByRole('cell', { name: '贷', exact: true })).toHaveCount(2)
      await page.getByRole('searchbox', { name: '搜索账簿科目', exact: true }).fill('库存')
      await expect(directory.getByRole('button')).toHaveCount(1)
      await directory.getByRole('button', { name: '1001 库存现金', exact: true }).click()
      await expect(detail.getByRole('cell', { name: '借', exact: true })).toHaveCount(2)
      assert.equal(await detail.getByRole('cell', { name: '1,200.00', exact: true }).count(), 1)
      assert.ok((await page.evaluate(() => window.__layoutScopes)).some(scope => scope.command === 'get_subsidiary_ledger' && scope.accountCode === '1001' && scope.periodId === 'layout-period'))
      await page.getByRole('searchbox', { name: '搜索账簿科目', exact: true }).fill('不存在的科目')
      await expect(directory.getByText('无匹配科目', { exact: true })).toBeVisible()
      await page.getByRole('searchbox', { name: '搜索账簿科目', exact: true }).clear()
      const beforeSwitch = await page.evaluate(() => window.__layoutCompleted.filter(item => item.accountCode === '2203').length)
      await directory.getByRole('button', { name: '2203 预收账款', exact: true }).click()
      await directory.getByRole('button', { name: '1001 库存现金', exact: true }).click()
      await page.waitForFunction(before => window.__layoutCompleted.filter(item => item.accountCode === '2203').length > before, beforeSwitch)
      await expect(detail.getByRole('cell', { name: '借', exact: true })).toHaveCount(2)
      await page.evaluate(() => { window.__layoutScenario = 'tree' })
      await page.locator('a[href="/reports/general-ledger"]').first().click()
      await page.getByRole('table', { name: '总账', exact: true }).getByRole('link', { name: '库存现金', exact: true }).click()
      await expect(page.getByRole('heading', { name: '1001 库存现金', exact: true })).toBeVisible()
      await expect(detail.getByRole('columnheader', { name: '本方科目', exact: true })).toBeVisible()
      await expect(detail.getByRole('cell', { name: 'ALPHA 账户甲', exact: true })).toBeVisible()
      await expect(detail.getByRole('cell', { name: 'BETA 账户乙', exact: true })).toHaveCount(2)
      await expect(detail.locator('tbody tr')).toHaveCount(4)
      await expect(directory.getByRole('button', { name: 'BETA 账户乙', exact: true })).toContainText('停用')
      await page.evaluate(() => { history.pushState(null, '', '/reports/subsidiary-ledger?account=missing'); dispatchEvent(new PopStateEvent('popstate')) })
      await expect(page.getByText('请求的科目不存在或不属于当前账套，请重新选择。', { exact: true })).toBeVisible()
      await expect(detail).toHaveCount(0)
      await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
      await directory.getByRole('button', { name: '1001 库存现金', exact: true }).click()
      await expect(detail).toBeVisible()
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
        for (const width of [1440, 1024, 390]) {
          await page.setViewportSize({ width, height: 1000 })
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false)
          const audit = await new AxeBuilder({ page }).include('[aria-label="明细账正文"]').include('[aria-label="科目目录"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
          assert.deepEqual(audit.violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target) })), [])
          await page.screenshot({ path: `output/playwright/accounting-summary-detail-${theme}-${width}.png`, fullPage: true })
        }
      }
      await page.setViewportSize({ width: 1440, height: 1000 })
      await page.evaluate(() => { window.__layoutScenario = 'multi' })
      await page.locator('a[href="/reports/multi-column-ledger"]').first().click()
      const multi = page.getByRole('table', { name: '多栏账', exact: true })
      await expect(multi).toBeVisible()
      await expect(multi.getByRole('columnheader', { name: '100102 账户乙', exact: true })).toBeVisible()
      await expect(multi.getByRole('cell', { name: '-25.00', exact: true }).first()).toHaveClass(/text-right/)
      await page.getByRole('button', { name: '贷方分析', exact: true }).click()
      await expect(multi.locator('tbody tr').last().getByRole('cell').nth(3)).toHaveText('30.00')
      await page.locator('a[href="/reports/auxiliary-balance"]').first().click()
      const auxiliaryBalance = page.getByRole('table', { name: '辅助余额表', exact: true })
      await expect(auxiliaryBalance).toBeVisible()
      for (const group of ['期初余额', '本期发生额', '本年累计发生额', '期末余额']) await expect(auxiliaryBalance.getByRole('columnheader', { name: group, exact: true })).toBeVisible()
      await expect(auxiliaryBalance.getByRole('cell', { name: '-5.00', exact: true }).first()).toHaveClass(/text-right/)
      await page.evaluate(() => { window.__layoutMissingOpening = true })
      await page.getByRole('button', { name: '重新取数', exact: true }).click()
      await expect(page.getByRole('heading', { name: '辅助期初尚未分配完整', exact: true })).toBeVisible()
      await expect(auxiliaryBalance.getByText('待分配', { exact: true }).first()).toBeVisible()
      await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 1000 })
          const audit = await new AxeBuilder({ page }).include('[aria-label="辅助期初核对"]').include('[aria-label="辅助余额表正文"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
          assert.deepEqual(audit.violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target) })), [], `unallocated auxiliary/${theme}/${width}: accessibility`)
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false)
          await page.screenshot({ path: `output/playwright/accounting-auxiliary-unallocated-${theme}-${width}.png`, fullPage: true })
        }
      }
      await page.setViewportSize({ width: 1440, height: 1000 })
      await page.evaluate(() => { window.__layoutMissingOpening = false; window.__layoutFailAuxiliary = true })
      await page.getByRole('button', { name: '重新取数', exact: true }).click()
      await expect(page.getByText(/读取辅助余额表失败.*模拟辅助账读取失败/)).toBeVisible()
      await expect(auxiliaryBalance).toHaveCount(0)
      await page.evaluate(() => { window.__layoutFailAuxiliary = false })
      await page.getByRole('button', { name: '重新取数', exact: true }).click()
      await expect(auxiliaryBalance).toBeVisible()
      await auxiliaryBalance.getByRole('link', { name: '1001 库存现金', exact: true }).click()
      const auxiliaryDetail = page.getByRole('table', { name: '辅助核算账', exact: true })
      await expect(auxiliaryDetail).toBeVisible()
      assert.deepEqual(await auxiliaryDetail.getByRole('columnheader').allTextContents(), ['日期', '凭证字号', '摘要', '会计科目', '借方', '贷方', '方向', '余额'])
      await expect(auxiliaryDetail.getByRole('cell', { name: '315.00', exact: true })).toBeVisible()
      assert.equal(await auxiliaryDetail.getByRole('link', { name: '记字第001号', exact: true }).getAttribute('href'), '/vouchers/detail/ui-voucher')
      await page.getByRole('button', { name: '显示查询条件', exact: true }).click()
      await expect(page.getByRole('combobox', { name: '辅助账会计科目', exact: true })).toHaveValue('1001 · 库存现金')
      await page.getByRole('textbox', { name: '辅助账起始日期', exact: true }).fill('2026-11-10')
      await page.getByRole('form', { name: '辅助账查询条件', exact: true }).getByRole('button', { name: '查询', exact: true }).click()
      await expect(auxiliaryDetail).toBeVisible()
      assert.ok((await page.evaluate(() => window.__layoutScopes)).some(scope => scope.command === 'get_auxiliary_ledger' && scope.auxiliaryItemId === 'item-a' && scope.accountCode === '1001' && scope.startDate === '2026-11-10'))
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 1000 })
          const audit = await new AxeBuilder({ page }).include('form[aria-label="辅助账查询条件"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
          assert.deepEqual(audit.violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target) })), [], `auxiliary query/${theme}/${width}: accessibility`)
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false)
        }
      }
      await page.setViewportSize({ width: 1440, height: 1000 })
      await page.getByRole('button', { name: '收起查询条件', exact: true }).click()
      const auxiliaryDirectory = page.getByRole('navigation', { name: '辅助项目目录', exact: true })
      await page.getByRole('searchbox', { name: '搜索辅助项目', exact: true }).fill('不存在')
      await expect(auxiliaryDirectory.getByText('无匹配项目', { exact: true })).toBeVisible()
      await page.getByRole('searchbox', { name: '搜索辅助项目', exact: true }).clear()
      const beforeAuxiliarySwitch = await page.evaluate(() => window.__layoutCompleted.filter(item => item.item === 'item-b').length)
      await auxiliaryDirectory.getByRole('button', { name: 'A02 项目乙', exact: true }).click()
      await auxiliaryDirectory.getByRole('button', { name: 'A01 项目甲', exact: true }).click()
      await page.waitForFunction(before => window.__layoutCompleted.filter(item => item.item === 'item-b').length > before, beforeAuxiliarySwitch)
      await expect(auxiliaryDetail.getByRole('cell', { name: '辅助账红字调整', exact: true })).toBeVisible()
      await expect(auxiliaryDetail.getByRole('cell', { name: '项目乙流水', exact: true })).toHaveCount(0)
      await page.locator('a[href="/settings/initial-balances"]').first().click()
      await page.getByText('辅助项目期初 · 2026-11', { exact: true }).click()
      const openingForm = page.getByRole('form', { name: '辅助期初分配', exact: true })
      await expect(openingForm).toBeVisible()
      await openingForm.getByRole('spinbutton', { name: '项目甲借方期初', exact: true }).fill('601')
      await expect(openingForm.getByRole('button', { name: '保存辅助期初', exact: true })).toBeDisabled()
      await openingForm.getByRole('spinbutton', { name: '项目甲借方期初', exact: true }).fill('600')
      await openingForm.getByRole('button', { name: '保存辅助期初', exact: true }).click()
      await page.waitForFunction(() => Boolean(window.__layoutSavedOpenings))
      const saved = await page.evaluate(() => window.__layoutSavedOpenings)
      assert.equal(saved.company_id, data.company.id)
      assert.equal(saved.period_id, data.period.id)
      assert.equal(saved.account_code, '1001')
      assert.deepEqual(saved.allocations.map(item => item.opening_debit), [600, 400])
      await expect(openingForm).toBeVisible()
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 1000 })
          const audit = await new AxeBuilder({ page }).include('form[aria-label="辅助期初分配"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
          assert.deepEqual(audit.violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target) })), [], `auxiliary opening/${theme}/${width}: accessibility`)
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false)
          await openingForm.scrollIntoViewIfNeeded()
          await page.screenshot({ path: `output/playwright/accounting-auxiliary-opening-${theme}-${width}.png`, fullPage: true })
        }
      }
      await page.setViewportSize({ width: 1440, height: 1000 })
      const initialTable = page.getByRole('table', { name: '财务期初余额', exact: true })
      const initialCash = () => initialTable.locator('tbody tr').filter({ has: page.getByRole('cell', { name: '1001', exact: true }) })
      await expect(initialCash().getByRole('cell').nth(2)).toHaveText('1,000.00')
      await page.getByRole('button', { name: '编辑期初 1001', exact: true }).first().click()
      const financialForm = page.getByRole('form', { name: '财务期初录入', exact: true })
      await expect(financialForm.getByRole('spinbutton', { name: '财务借方期初', exact: true })).toHaveValue('1000')
      await financialForm.getByRole('spinbutton', { name: '财务借方期初', exact: true }).fill('1234.56')
      await page.evaluate(() => { window.__layoutFailInitialSave = true })
      await financialForm.getByRole('button', { name: '保存期初', exact: true }).click()
      await expect(page.getByRole('status').filter({ hasText: '模拟期初保存失败' })).toBeVisible()
      await expect(financialForm.getByRole('spinbutton', { name: '财务借方期初', exact: true })).toHaveValue('1234.56')
      await expect(initialCash().getByRole('cell').nth(2)).toHaveText('1,000.00')
      await page.evaluate(() => { window.__layoutFailInitialSave = false })
      await financialForm.getByRole('button', { name: '保存期初', exact: true }).click()
      await expect(initialCash().getByRole('cell').nth(2)).toHaveText('1,234.56')
      await expect(page.getByRole('status').filter({ hasText: '期初草稿已保存' })).toBeVisible()
      await expect(page.getByRole('button', { name: '确认期初', exact: true })).toBeDisabled()
      await page.getByRole('button', { name: '编辑期初 2203', exact: true }).first().click()
      await financialForm.getByRole('spinbutton', { name: '财务贷方期初', exact: true }).fill('1234.56')
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
        for (const width of [1440, 1024, 390]) {
          await page.setViewportSize({ width, height: 1000 })
          await financialForm.scrollIntoViewIfNeeded()
          const audit = await new AxeBuilder({ page }).include('form[aria-label="财务期初录入"]').include('[aria-label="财务期初正文"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
          assert.deepEqual(audit.violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target) })), [], `initial form/${theme}/${width}`)
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false)
          await page.screenshot({ path: `output/playwright/accounting-initial-editor-${theme}-${width}.png`, fullPage: true })
        }
      }
      await page.setViewportSize({ width: 1440, height: 1000 })
      await financialForm.getByRole('button', { name: '保存期初', exact: true }).click()
      await expect(financialForm).toHaveCount(0)
      let dismissNext = false
      const handleInitialDialog = async dialog => { if (dismissNext) { dismissNext = false; await dialog.dismiss() } else await dialog.accept() }
      page.on('dialog', handleInitialDialog)
      await page.getByRole('button', { name: '删除期初 5001', exact: true }).first().click()
      await expect(initialTable.locator('tbody tr')).toHaveCount(2)
      await page.evaluate(() => { window.__layoutFailInitialRead = true })
      await page.getByRole('button', { name: '刷新', exact: true }).click()
      await expect(page.getByText(/读取期初资料失败.*模拟期初读取失败/)).toBeVisible()
      await expect(initialTable).toHaveCount(0)
      await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
      await page.evaluate(() => { window.__layoutFailInitialRead = false })
      await page.getByRole('button', { name: '刷新', exact: true }).click()
      await expect(initialCash().getByRole('cell').nth(2)).toHaveText('1,234.56')
      await page.evaluate(async () => { const { usePeriodStore } = await import('/src/stores/periodStore.ts'); usePeriodStore.getState().setCurrentPeriod('layout-october') })
      await expect(page.getByText('当前不是启用期间，请切换至 2026-11 维护期初。', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '登记期初', exact: true })).toBeDisabled()
      await page.evaluate(async () => { const { usePeriodStore } = await import('/src/stores/periodStore.ts'); usePeriodStore.getState().setCurrentPeriod('layout-period') })
      await expect(initialTable).toBeVisible()
      const completedOctober = await page.evaluate(() => window.__layoutCompleted.filter(item => item.command === 'get_initial_balances').length)
      const scopedOctober = await page.evaluate(() => window.__layoutScopes.filter(item => item.command === 'get_initial_balances' && item.periodId === 'layout-october').length)
      await page.evaluate(async () => { window.__layoutDelayInitial = true; const { usePeriodStore } = await import('/src/stores/periodStore.ts'); usePeriodStore.getState().setCurrentPeriod('layout-october') })
      await page.waitForFunction(before => window.__layoutScopes.filter(item => item.command === 'get_initial_balances' && item.periodId === 'layout-october').length > before, scopedOctober)
      await page.evaluate(async () => { const { usePeriodStore } = await import('/src/stores/periodStore.ts'); usePeriodStore.getState().setCurrentPeriod('layout-period') })
      await page.waitForFunction(before => window.__layoutCompleted.filter(item => item.command === 'get_initial_balances').length > before, completedOctober)
      await expect(initialCash().getByRole('cell').nth(2)).toHaveText('1,234.56')
      await page.getByRole('button', { name: '确认期初', exact: true }).click()
      await expect(page.getByRole('status').filter({ hasText: '辅助期初分配未一致' })).toBeVisible()
      assert.equal((await page.evaluate(() => window.__layoutCommands)).filter(command => command === 'finalize_initial_balances').length, 0)
      const auxiliaryDetails = page.locator('details').filter({ has: page.getByText('辅助项目期初 · 2026-11', { exact: true }) })
      if (!(await auxiliaryDetails.evaluate(element => element.open))) await page.getByText('辅助项目期初 · 2026-11', { exact: true }).click()
      await expect(openingForm).toBeVisible()
      await openingForm.getByRole('spinbutton', { name: '项目甲借方期初', exact: true }).fill('834.56')
      await openingForm.getByRole('button', { name: '保存辅助期初', exact: true }).click()
      await expect(initialTable).toBeVisible()
      dismissNext = true
      await page.getByRole('button', { name: '确认期初', exact: true }).click()
      await expect(page.getByRole('status').filter({ hasText: '已取消确认。' })).toBeVisible()
      await page.getByRole('button', { name: '确认期初', exact: true }).click()
      await expect(page.getByRole('button', { name: '期初已确认', exact: true })).toBeDisabled()
      await expect(page.getByRole('button', { name: '登记期初', exact: true })).toBeDisabled()
      await expect(page.getByRole('button', { name: '编辑期初 1001', exact: true }).first()).toBeDisabled()
      await expect(page.getByRole('button', { name: '删除期初 1001', exact: true }).first()).toBeDisabled()
      const initialInputs = await page.evaluate(() => window.__layoutInitialInputs)
      assert.ok(initialInputs.every(input => input.companyId === data.company.id && input.period_id === data.period.id))
      page.off('dialog', handleInitialDialog)
      await page.locator('a[href="/reports/trial-balance"]').first().click()
      for (const path of ['general-ledger', 'subsidiary-ledger', 'trial-balance', 'account-summary', 'multi-column-ledger', 'auxiliary-balance', 'auxiliary-ledger']) {
        await page.evaluate(path => { window.__layoutScenario = path === 'multi-column-ledger' ? 'multi' : '' }, path)
        await page.locator(`a[href="/reports/${path}"]`).first().click()
        const name = { 'general-ledger': '总账', 'subsidiary-ledger': '明细账', 'trial-balance': '科目余额表', 'account-summary': '科目汇总表', 'multi-column-ledger': '多栏账', 'auxiliary-balance': '辅助余额表', 'auxiliary-ledger': '辅助核算账' }[path]
        await expect(page.getByRole('table', { name, exact: true })).toBeVisible()
        for (const theme of ['light', 'dark']) {
          await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
          for (const width of [1440, 1024, 390]) {
            await page.setViewportSize({ width, height: 1000 })
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${path}/${theme}/${width}: overflow`)
            if (width !== 1024) {
              const audit = await new AxeBuilder({ page }).include(`[aria-label="${name}正文"]`).include('[aria-label="科目目录"]').include('[aria-label="辅助项目目录"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
              assert.deepEqual(audit.violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target) })), [], `${path}/${theme}/${width}: accessibility`)
            }
            await page.screenshot({ path: `output/playwright/accounting-${path}-${theme}-${width}.png`, fullPage: true })
          }
          await page.setViewportSize({ width: 1440, height: 1000 })
        }
      }
    }
    await page.locator('a[href="/reports/balance-sheet"]').first().click()
    for (const [path, name] of [['income-statement', data.income.template_name], ['cash-flow', '现金流量表'], ['equity-change', system === 'non_profit' ? '净资产变动分析' : system === 'small_enterprise' ? '所有者权益变动分析' : '所有者权益变动表']]) {
      await page.locator(`a[href="/reports/${path}"]`).first().click()
      const table = page.getByRole('table', { name, exact: true })
      await expect(table).toBeVisible()
      if (path === 'income-statement') assert.equal(await table.locator('tbody tr').count(), 24, 'statutory statements must not paginate away rows')
      if (path === 'equity-change' && system === 'enterprise') {
        await expect(table.getByRole('cell', { name: '1,022.22', exact: true })).toBeVisible()
        await page.getByRole('button', { name: '上年金额', exact: true }).click()
        await expect(table.getByRole('columnheader', { name: '上年金额', exact: true })).toBeVisible()
        assert.deepEqual(await table.locator('tbody tr').first().getByRole('cell').allTextContents(), ['本年年初余额', '1', '600.00', '200.00', '0.00', '800.00'])
      }
      if (path !== 'equity-change' || ['enterprise', 'cooperative'].includes(system)) {
        const originalHeaders = await table.getByRole('columnheader').allTextContents()
        const originalRows = await table.locator('tbody tr').allTextContents()
        await page.getByRole('button', { name: /^历史版本/ }).click()
        await page.getByRole('button', { name: /第 1 版.*历史制表人/ }).click()
        await expect(page.getByRole('button', { name: '返回实时取数', exact: true })).toBeVisible()
        assert.deepEqual(await table.getByRole('columnheader').allTextContents(), originalHeaders)
        assert.deepEqual(await table.locator('tbody tr').allTextContents(), originalRows)
        for (const theme of ['light', 'dark']) {
          await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
          for (const width of [1440, 1024, 390]) {
            await page.setViewportSize({ width, height: 1000 })
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${system}/${path}/${theme}/${width}: snapshot overflow`)
            const audit = await new AxeBuilder({ page }).include('main main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
            assert.deepEqual(audit.violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target) })), [], `${system}/${path}/${theme}/${width}: snapshot accessibility`)
            await page.screenshot({ path: `output/playwright/accounting-snapshot-${system}-${path}-${theme}-${width}.png`, fullPage: true })
          }
        }
        await page.setViewportSize({ width: 1440, height: 1000 })
        await page.getByRole('button', { name: '返回实时取数', exact: true }).click()
      }
    }
    for (const [path, name] of [['income-quarter', `${data.income.template_name}季报`], ['cash-flow-quarter', '现金流量表季报']]) {
      await page.locator(`a[href="/reports/${path}"]`).first().click()
      const table = page.getByRole('table', { name, exact: true })
      await expect(table).toBeVisible()
      await expect(table.getByRole('columnheader', { name: '本季度金额', exact: true })).toBeVisible()
      await expect(table.locator('tbody tr').first().getByRole('cell').nth(2)).toHaveText('450.00')
      await expect(table.locator('tbody tr').first().getByRole('cell').nth(3)).toHaveText('300.00')
      await expect(page.getByRole('button', { name: '发布快照', exact: true })).toBeDisabled()
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
        for (const width of [1440, 1024, 390]) {
          await page.setViewportSize({ width, height: 1000 })
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${system}/${path}/${theme}/${width}: quarterly overflow`)
          const audit = await new AxeBuilder({ page }).include('main main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
          assert.deepEqual(audit.violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target) })), [], `${system}/${path}/${theme}/${width}: quarterly accessibility`)
          await page.screenshot({ path: `output/playwright/accounting-${system}-${path}-${theme}-${width}.png`, fullPage: true })
        }
      }
      await page.setViewportSize({ width: 1440, height: 1000 })
      if (system === 'small_enterprise') {
        await page.evaluate(async () => { const { usePeriodStore } = await import('/src/stores/periodStore.ts'); window.__layoutAllPeriods = usePeriodStore.getState().periods; usePeriodStore.setState({ periods: window.__layoutAllPeriods.filter(item => item.id !== 'layout-october') }) })
        await expect(page.getByRole('alert').getByText(/季度范围缺少 2026-10/)).toBeVisible()
        await expect(table).toHaveCount(0)
        await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
        await page.evaluate(async () => { const { usePeriodStore } = await import('/src/stores/periodStore.ts'); usePeriodStore.setState({ periods: window.__layoutAllPeriods }) })
        await expect(table).toBeVisible()
      }
    }
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.classList.toggle('dark', theme === 'dark') }, theme)
      for (const [path, name] of [['balance-sheet', '资产负债表'], ['income-statement', data.income.template_name]]) {
        await page.locator(`a[href="/reports/${path}"]`).first().click()
        await expect(page.getByRole('table', { name, exact: true })).toBeVisible()
        for (const width of [1440, 1024, 390]) {
          await page.setViewportSize({ width, height: 1000 })
          await expect(page.getByRole('region', { name: `${name}正文`, exact: true })).toBeVisible()
          if (width === 1024) assert.ok((await page.getByRole('banner').boundingBox()).height <= 50, 'top-bar controls must not wrap over each other')
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${system}/${path}/${theme}/${width}: overflow`)
          if (width !== 1024) {
            const audit = await new AxeBuilder({ page }).include(`[aria-label="${name}正文"]`).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
            assert.deepEqual(audit.violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target) })), [], `${system}/${path}/${theme}/${width}: accessibility`)
          }
          await page.screenshot({ path: `output/playwright/accounting-${system}-${path}-${theme}-${width}.png`, fullPage: true })
        }
        await page.setViewportSize({ width: 1440, height: 1000 })
      }
    }
    assert.deepEqual(errors, [])
    const simulatedWrites = (await page.evaluate(() => window.__layoutCommands)).filter(command => !command.startsWith('get_') && !command.startsWith('validate_') && command !== 'ensure_periods')
    assert.deepEqual(simulatedWrites, system === 'small_enterprise' ? ['publish_report_snapshot', 'publish_report_snapshot', 'save_auxiliary_opening_balances', 'save_initial_balance', 'save_initial_balance', 'save_initial_balance', 'delete_initial_balance', 'save_auxiliary_opening_balances', 'finalize_initial_balances'] : [], 'only isolated opening and snapshot tests may simulate writes; no native database is connected')
    results.push({ system, result: 'passed' })
    await context.close()
  }
  console.log(JSON.stringify({ results }, null, 2))
} finally { await browser.close(); try { await gateway?.stop() } finally { await stopProcessTree(server) } }
