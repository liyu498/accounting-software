import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium } from 'playwright'
import { expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'
import { counterpartyBookData } from '../tests/fixtures/counterparty-book-data.mjs'

const baseUrl = process.env.COUNTERPARTY_TEST_URL || 'http://127.0.0.1:1429'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl)
  server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch { /* Starting. */ }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  if (!ready) { await stopProcessTree(server); throw new Error('Counterparty test server did not start') }
}
const browser = await chromium.launch({ headless: true })
fs.mkdirSync('output/playwright', { recursive: true })
try {
  const data = counterpartyBookData(accountingLayoutData())
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await context.addInitScript(data => {
    sessionStorage.setItem('auth_token', crypto.randomUUID())
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    window.__bookCalls = []
    window.__bookCompleted = []
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__bookCalls.push({ command, args })
      if (command === 'get_companies') return [data.company]
      if (command === 'ensure_periods' || command === 'get_accounting_periods') return [{ ...data.period, id: 'book-october', period_month: 10, start_date: '2026-10-01', end_date: '2026-10-31' }, data.period]
      if (command === 'get_account_codes' || command === 'get_auxiliary_categories') {
        if (window.__bookDirectoryFail) throw new Error('模拟目录读取失败')
        return command === 'get_account_codes' ? data.chart : data.categories
      }
      if (command === 'get_counterparty_book_report') {
        const input = args.input
        if (window.__bookFail) throw new Error('模拟往来账簿读取失败')
        if (input.item_id && !data.entries[input.item_id]) throw new Error('往来项目不存在')
        if (input.item_id === window.__bookDelayItem || input.period_id === 'book-october') {
          await new Promise(resolve => setTimeout(resolve, 350))
          window.__bookCompleted.push(input.item_id || input.period_id)
        }
        const payable = input.category_id === 'suppliers'
        const name = payable ? '应付账款' : '应收账款'
        const rows = structuredClone(payable ? data.payable : data.receivable).map(row => ({ ...row, account_code: input.account_code, account_name: name }))
        const entries = structuredClone(data.entries[input.item_id] || [])
        if (window.__bookIncomplete) {
          for (const row of rows) for (const key of ['beginning_debit', 'beginning_credit', 'ending_debit', 'ending_credit']) row[key] = null
          for (const row of entries) { row.balance = null; row.balance_direction = '待分配' }
        }
        const month = input.period_id === 'book-october' ? '10' : '11'
        return { company_id: window.__bookWrongScope ? 'foreign-company' : input.company_id, period_id: input.period_id, category_id: input.category_id, selected_item_id: input.item_id ?? null, account_code: input.account_code, account_name: name, category_name: payable ? '供应商' : '客户', opening_period_id: 'book-october', start_date: input.start_date || `2026-${month}-01`, end_date: input.end_date || `2026-${month}-${month === '10' ? '31' : '30'}`, ledger_opening: payable ? -200 : 1100, ledger_ending: payable ? -220 : 1200, unassigned_entry_count: payable ? 0 : 1, rows, entries, opening_issues: window.__bookIncomplete ? [{ account_code: 'ALPHA', account_name: '往来甲', category_id: input.category_id, category_name: '客户', ledger_opening: 1000, allocated_opening: 900 }] : [] }
      }
      if (command === 'get_settlement_records') {
        if (window.__bookDocumentFail) throw new Error('模拟核销单据读取失败')
        return [{ id: 'document-a', company_id: args.companyId, period: args.period, settlement_type: args.settlementType, settlement_no: 'HX-001', settlement_date: '2026-11-10', counterparty: '单据口径客户', total_amount: window.__bookBadDocument ? null : 1000, settled_amount: 200, balance_amount: 800, status: '部分核销', owner: '验收员' }]
      }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') return { ...args.input, id: crypto.randomUUID(), operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at: '2026-11-27T12:00:00Z', expires_at: null }
      throw new Error(`Unexpected isolated counterparty IPC: ${command}`)
    } }
  }, data)
  const page = await context.newPage()
  const runtimeErrors = []
  page.on('pageerror', error => { runtimeErrors.push(error.message); console.error(error) })
  await page.route('**/__book-test', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
    import { injectIntoGlobalHook } from '/@react-refresh'; injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type;
    const { useAuthStore } = await import('/src/stores/authStore.ts'); useAuthStore.setState({isAuthenticated:true,user:{id:'book-actor',username:'ui-reviewer',realName:'界面验收员',role:'admin',roleId:null,permissions:[]}});
    history.replaceState(null,'','/reports/receivable-summary'); await import('/src/main.tsx');
  </script></body></html>` }))
  await page.goto(`${baseUrl}/__book-test`)
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' })
  const navigate = async path => page.evaluate(path => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')) }, path)
  const table = name => page.getByRole('table', { name, exact: true })
  const refresh = () => page.getByRole('button', { name: '重新取数', exact: true }).click()
  const exportButton = () => page.getByRole('button', { name: '导出Excel', exact: true })
  await expect(table('应收汇总表')).toBeVisible()
  await expect(table('应收汇总表').getByRole('link', { name: '同名单位', exact: true })).toHaveCount(2)
  await expect(table('应收汇总表').getByText('-50.00', { exact: true })).toBeVisible()
  await expect(page.getByText(/科目账面期末/)).toContainText('1,200.00')
  await page.getByRole('checkbox', { name: '隐藏无发生及零余额', exact: true }).check()
  await expect(table('应收汇总表').getByText('零余额客户', { exact: true })).toHaveCount(0)
  await page.getByRole('checkbox', { name: '显示本年累计', exact: true }).check()
  await expect(table('应收汇总表').getByRole('columnheader', { name: '本年累计发生额', exact: true })).toBeVisible()
  const summaryDownload = page.waitForEvent('download')
  await exportButton().click()
  const summaryFile = await summaryDownload
  await summaryFile.saveAs('output/playwright/counterparty-summary.xlsx')
  const summaryParsed = await readXlsxFile(await summaryFile.path())
  const summaryRows = Array.isArray(summaryParsed[0]?.data) ? summaryParsed[0].data : summaryParsed
  assert.deepEqual(summaryRows.find(row => row[0] === 'A01'), ['A01', '同名单位', 700, 0, -50, 80, 50, 80, 570, 0])
  assert.equal(summaryRows.some(row => row[0] === 'B01'), true, 'same-name entities remain separate in the actual workbook')
  await expect(page.getByRole('status').getByText('已归档 4 行会计报表原件，并发起下载。', { exact: true }).first()).toBeVisible()
  await page.getByRole('searchbox', { name: '搜索往来单位', exact: true }).fill('A01')
  await expect(table('应收汇总表').getByRole('link', { name: '同名单位', exact: true })).toHaveCount(1)
  await table('应收汇总表').getByRole('link', { name: '同名单位', exact: true }).click()
  await expect(table('应收明细表').getByText('往来红字调整', { exact: true })).toBeVisible()
  await expect(table('应收明细表').getByText(/BETA/)).toBeVisible()
  await expect(table('应收明细表').getByRole('link', { name: '记字第red号', exact: true })).toHaveAttribute('href', '/vouchers/detail/voucher-red')
  const detailDownload = page.waitForEvent('download')
  await exportButton().click()
  const detailFile = await detailDownload
  await detailFile.saveAs('output/playwright/counterparty-detail.xlsx')
  const detailParsed = await readXlsxFile(await detailFile.path())
  const detailRows = Array.isArray(detailParsed[0]?.data) ? detailParsed[0].data : detailParsed
  const red = detailRows.find(row => row.includes('往来红字调整'))
  assert.equal(red.includes(-50), true, 'downloaded detail amount is a signed number')
  assert.equal(red.includes(650), true, 'downloaded detail keeps the running balance')
  const before = await page.evaluate(() => window.__bookCompleted.length)
  await page.evaluate(() => { window.__bookDelayItem = 'customer-a' })
  await refresh()
  await page.getByRole('navigation', { name: '往来单位目录', exact: true }).getByRole('link', { name: /B01/ }).click()
  await expect(table('应收明细表').getByText('单位乙赊销', { exact: true })).toBeVisible()
  await page.waitForFunction(before => window.__bookCompleted.length > before, before)
  await expect(table('应收明细表').getByText('往来红字调整', { exact: true })).toHaveCount(0)
  await page.evaluate(() => { window.__bookDelayItem = null })
  await navigate('/reports/receivable-detail?account=1122&category=customers&item=invalid-item')
  await expect(page.getByRole('alert').getByText(/往来项目不存在/)).toBeVisible()
  await expect(exportButton()).toBeDisabled()
  await navigate('/reports/receivable-summary')
  await expect(table('应收汇总表')).toBeVisible()
  await page.getByRole('combobox', { name: '往来科目', exact: true }).fill('应收')
  await page.getByRole('combobox', { name: '往来科目', exact: true }).press('Enter')
  await page.getByRole('button', { name: '查询', exact: true }).click()
  await expect(table('应收汇总表')).toBeVisible()
  await page.getByLabel('往来开始日期', { exact: true }).fill('2026-11-25')
  await page.getByLabel('往来结束日期', { exact: true }).fill('2026-11-01')
  await page.getByRole('button', { name: '查询', exact: true }).click()
  await expect(page.getByRole('alert').getByText('开始日期不能晚于结束日期。', { exact: true })).toBeVisible()
  await expect(exportButton()).toBeDisabled()
  await page.getByRole('button', { name: '重置查询', exact: true }).click()
  await expect(exportButton()).toBeEnabled()
  const earlier = await page.evaluate(() => window.__bookCompleted.length)
  await page.getByRole('combobox', { name: '往来账期', exact: true }).selectOption('book-october')
  await page.getByRole('combobox', { name: '往来账期', exact: true }).selectOption(data.period.id)
  await page.waitForFunction(before => window.__bookCompleted.length > before, earlier)
  await expect(page.getByText('2026-11-01 至 2026-11-30', { exact: true })).toBeVisible()
  for (const [flag, message] of [['__bookFail', '模拟往来账簿读取失败'], ['__bookWrongScope', '当前查询范围不一致']]) {
    await page.evaluate(flag => { window[flag] = true }, flag)
    await refresh()
    await expect(page.getByRole('alert').getByText(new RegExp(message))).toBeVisible()
    await expect(table('应收汇总表')).toHaveCount(0)
    await expect(exportButton()).toBeDisabled()
    await page.evaluate(flag => { window[flag] = false }, flag)
    await refresh()
    await expect(table('应收汇总表')).toBeVisible()
  }
  await page.evaluate(() => { window.__bookDirectoryFail = true })
  await navigate('/reports/payable-summary')
  await expect(page.getByRole('alert').getByText(/模拟目录读取失败/)).toBeVisible()
  await page.evaluate(() => { window.__bookDirectoryFail = false })
  await refresh()
  await expect(table('应付汇总表').getByRole('row').filter({ hasText: '供应商甲' }).getByText('220.00', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '核销单据', exact: true }).click()
  await expect(table('核销单据汇总').getByText('800.00', { exact: false })).toBeVisible()
  await expect(page.getByText('本期核销单据口径，不包含前期未清单据或会计账面余额。', { exact: true })).toBeVisible()
  for (const [flag, message] of [['__bookDocumentFail', '模拟核销单据读取失败'], ['__bookBadDocument', '金额无效']]) {
    await page.evaluate(flag => { window[flag] = true }, flag)
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await expect(page.getByRole('alert').getByText(new RegExp(message))).toBeVisible()
    await expect(table('核销单据汇总')).toHaveCount(0)
    await expect(exportButton()).toBeDisabled()
    await page.evaluate(flag => { window[flag] = false }, flag)
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await expect(table('核销单据汇总')).toBeVisible()
  }
  let scenes = 0
  for (const [path, title] of [['receivable-summary', '应收汇总表'], ['receivable-detail?account=1122&category=customers&item=customer-a', '应收明细表'], ['payable-summary', '应付汇总表'], ['payable-detail?account=2202&category=suppliers&item=supplier-a', '应付明细表'], ['receivable-summary?source=documents', '应收汇总表（核销单据）'], ['payable-detail?source=documents', '应付明细表（核销单据）'], ['receivable-summary?incomplete=1', '应收汇总表']]) {
    await page.evaluate(value => { window.__bookIncomplete = value }, path.includes('incomplete'))
    await navigate(`/reports/${path}`)
    await expect(page.getByRole('heading', { name: title, exact: true }).first()).toBeVisible()
    if (path.includes('incomplete')) {
      await expect(page.getByRole('alert').getByText(/余额待分配/)).toBeVisible()
      await expect(exportButton()).toBeDisabled()
    } else await expect(exportButton()).toBeEnabled()
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
      for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: 1000 })
        if (width === 1024 && path.includes('-detail?account=')) await expect(table(title)).toBeHidden()
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${path}/${theme}/${width}: page overflow`)
        const audit = await new AxeBuilder({ page }).include('main main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
        assert.deepEqual(audit.violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target) })), [], `${path}/${theme}/${width}: accessibility`)
        await page.screenshot({ path: `output/playwright/counterparty-${path.replace(/[^a-z0-9-]+/gi, '-')}-${theme}-${width}.png`, fullPage: true })
        scenes += 1
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
  }
  assert.deepEqual(runtimeErrors, [])
  const writes = (await page.evaluate(() => window.__bookCalls)).filter(call => !call.command.startsWith('get_') && call.command !== 'ensure_periods')
  assert.deepEqual(writes.map(call => call.command), ['create_export_job', 'create_export_job'], 'only isolated export registration may write; reports must not invoke financial writes')
  console.log(JSON.stringify({ result: 'passed', scenes, runtimeErrors, downloadedXlsx: 2, sourceModes: ['journal-backed book', 'current-period settlement documents'] }, null, 2))
} finally { await browser.close(); await stopProcessTree(server) }
