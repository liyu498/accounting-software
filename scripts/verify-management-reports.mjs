import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium } from 'playwright'
import { expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'

const baseUrl = process.env.MANAGEMENT_TEST_URL || 'http://127.0.0.1:1430'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl)
  server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch { /* Starting. */ }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  if (!ready) { await stopProcessTree(server); throw new Error('Management report test server did not start') }
}
const browser = await chromium.launch({ headless: true })
fs.mkdirSync('output/playwright', { recursive: true })
try {
  const data = accountingLayoutData()
  data.balance.items.push({ item_code: 'CUSTOM', item_name: '自定义权益项目', section: 'equity', line_number: '99', item_level: 2, is_total: 0, opening_balance: -20, ending_balance: -10, children: [] })
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await context.addInitScript(data => {
    sessionStorage.setItem('auth_token', crypto.randomUUID())
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    window.__managementCalls = []; window.__managementCompleted = []
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__managementCalls.push({ command, args, path: location.pathname })
      if (command === 'get_companies') return [data.company]
      if (command === 'ensure_periods' || command === 'get_accounting_periods') return [{ ...data.period, id: 'management-october', period_month: 10, start_date: '2026-10-01', end_date: '2026-10-31' }, data.period]
      if (command === 'get_settlement_records') {
        if (window.__managementAgingFail && args.settlementType === 'payable') throw new Error('模拟应付读取失败')
        const raw = (id, date, balance) => ({ id, company_id: args.companyId, period: date.slice(0, 7), settlement_type: args.settlementType, settlement_no: id, settlement_date: date, counterparty: args.settlementType === 'receivable' ? '账龄客户甲' : '账龄供应商甲', total_amount: balance + 20, settled_amount: 20, balance_amount: balance, settlement_method: '银行', owner: '验收员', invoice_no: null, transaction_no: null, source_document: null, status: '部分核销', created_at: '2026-11-01', updated_at: '2026-11-01' })
        let records = [raw(`${args.settlementType}-old`, '2026-08-01', 100), raw(`${args.settlementType}-current`, '2026-11-15', 200), raw(`${args.settlementType}-future`, '2026-12-15', 30)]
        if (args.period) records = records.filter(row => row.period === args.period)
        if (window.__managementBadAging) records[0].balance_amount = null
        return records
      }
      if (command === 'get_balance_sheet' || command === 'get_income_statement') {
        if (window.__managementReportFail) throw new Error('模拟经营取数失败')
        if (args.periodId === 'management-october') { await new Promise(resolve => setTimeout(resolve, 350)); window.__managementCompleted.push('october') }
        const report = structuredClone(command === 'get_balance_sheet' ? data.balance : data.income)
        report.accounting_system = window.__managementSystem || data.company.accounting_system
        if (command === 'get_income_statement' && ['non_profit', 'cooperative'].includes(report.accounting_system)) {
          const nonprofit = report.accounting_system === 'non_profit'
          report.current_period_total = nonprofit ? -20 : 90; report.year_to_date_total = nonprofit ? 50 : 420
          report.items = (nonprofit ? [['N1', '一、收入合计', 100, 500], ['N2', '二、费用合计', 120, 450], ['N3', '公益专项支出', -5, 5], ['N4', '六、净资产变动额', -20, 50]] : [['C1', '一、经营收入', 500, 2400], ['C2', '减：经营支出', 300, 1400], ['C3', '二、经营收益', 120, 560], ['C4', '四、本年盈余', 90, 420]]).map(([code, name, current, ytd], index) => ({ ...data.income.items[0], item_code: code, item_name: name, current_amount: current, year_to_date: ytd, is_total: index === 3 ? 1 : 0 }))
        }
        if (command === 'get_income_statement' && window.__managementIncomplete) report.classification_complete = false
        report.period_id = window.__managementWrongScope ? 'foreign-period' : args.periodId
        if (window.__managementBadReport) report.items[0][command === 'get_balance_sheet' ? 'ending_balance' : 'current_amount'] = null
        if (window.__managementZeroAssets && command === 'get_balance_sheet') { report.total_assets = 0; report.opening_total_assets = 0 }
        return report
      }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') return { ...args.input, id: crypto.randomUUID(), operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at: '2026-11-27', expires_at: null }
      throw new Error(`Unexpected isolated management IPC: ${command}`)
    } }
  }, data)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/__management-test', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
    import { injectIntoGlobalHook } from '/@react-refresh'; injectIntoGlobalHook(window); window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type;
    const {useAuthStore}=await import('/src/stores/authStore.ts'); useAuthStore.setState({isAuthenticated:true,user:{id:'management-reviewer',username:'ui-reviewer',realName:'界面验收员',role:'admin',roleId:null,permissions:[]}});
    history.replaceState(null,'','/aging'); await import('/src/main.tsx');
  </script></body></html>` }))
  await page.goto(`${baseUrl}/__management-test`)
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' })
  const navigate = path => page.evaluate(path => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')) }, path)
  const content = page.locator('main main')
  const exportButton = () => page.getByRole('button', { name: '导出Excel', exact: true })
  await expect(page.getByRole('table', { name: '账龄分布汇总', exact: true })).toBeVisible()
  await page.getByLabel('账龄计算日', { exact: true }).fill('2026-11-30')
  await page.getByRole('button', { name: '应用条件', exact: true }).click()
  await expect(content.getByText(/未到登记日/).first()).toBeVisible()
  await page.getByRole('button', { name: '查看账龄明细 应收 账龄客户甲', exact: true }).click()
  await expect(page.getByRole('table', { name: '未清单据明细', exact: true }).getByText('receivable-old', { exact: true })).toBeVisible()
  await expect(page.getByRole('table', { name: '未清单据明细', exact: true }).getByText('121', { exact: true })).toBeVisible()
  await page.getByRole('table', { name: '未清单据明细', exact: true }).getByRole('row').filter({ hasText: 'receivable-current' }).getByRole('button', { name: '核对台账', exact: true }).click()
  const sourceDetail = page.getByRole('dialog', { name: '应收核销详情', exact: true })
  await expect(sourceDetail).toBeVisible(); await expect(sourceDetail).toContainText('receivable-current')
  assert.equal(new URL(page.url()).searchParams.get('recordId'), 'receivable-current')
  await expect(sourceDetail.getByRole('button', { name: /保存/ })).toHaveCount(0)
  await sourceDetail.getByRole('button', { name: '关闭窗口', exact: true }).click()
  await navigate('/aging')
  await page.getByLabel('账龄计算日', { exact: true }).fill('2026-11-30')
  await page.getByRole('button', { name: '应用条件', exact: true }).click()
  await page.getByRole('button', { name: '分布汇总', exact: true }).click()
  const downloadEvent = page.waitForEvent('download')
  await exportButton().click()
  const download = await downloadEvent
  await download.saveAs('output/playwright/aging-summary.xlsx')
  const parsed = await readXlsxFile(await download.path())
  const rows = Array.isArray(parsed[0]?.data) ? parsed[0].data : parsed
  assert.equal(rows.some(row => row.includes('账龄客户甲') && row.includes(330) && row.includes(100)), true)
  for (const [flag, message] of [['__managementAgingFail', '模拟应付读取失败'], ['__managementBadAging', '金额无效']]) {
    await page.evaluate(flag => { window[flag] = true }, flag)
    await page.getByRole('button', { name: '重新取数', exact: true }).click()
    await expect(page.getByRole('alert').getByText(new RegExp(message))).toBeVisible()
    await expect(exportButton()).toBeDisabled()
    await expect(page.getByRole('table', { name: '账龄分布汇总', exact: true })).toHaveCount(0)
    await page.evaluate(flag => { window[flag] = false }, flag)
    await page.getByRole('button', { name: '重新取数', exact: true }).click()
    await expect(exportButton()).toBeEnabled()
  }
  let scenes = 0
  const auditScene = async label => {
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
      for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: 1000 })
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, label + ': overflow')
        const audit = await new AxeBuilder({ page }).include('main main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
        assert.deepEqual(audit.violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target) })), [], label + ': accessibility')
        await page.screenshot({ path: 'output/playwright/management-' + label.replaceAll('/', '-') + '-' + theme + '-' + width + '.png', fullPage: true })
        scenes += 1
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
  }
  for (const [path, title] of [['/aging', '账龄分布汇总'], ['/reports/operating-status', '经营状况明细'], ['/reports/operating-performance', '经营业绩明细']]) {
    await navigate(path)
    await expect(page.getByRole('table', { name: title, exact: true })).toBeVisible()
    if (path.includes('status')) {
      await expect(content.getByText('自定义权益项目', { exact: true }).first()).toBeVisible()
      for (const [flag, message] of [['__managementReportFail', '模拟经营取数失败'], ['__managementWrongScope', '当前账套或账期'], ['__managementBadReport', '金额无效']]) {
        await page.evaluate(flag => { window[flag] = true }, flag)
        await page.getByRole('button', { name: '重新取数', exact: true }).click()
        await expect(page.getByRole('alert').getByText(new RegExp(message))).toBeVisible()
        await expect(exportButton()).toBeDisabled()
        await expect(page.getByRole('table', { name: title, exact: true })).toHaveCount(0)
        await page.evaluate(flag => { window[flag] = false }, flag)
        await page.getByRole('button', { name: '重新取数', exact: true }).click()
        await expect(exportButton()).toBeEnabled()
      }
      const before = await page.evaluate(() => window.__managementCompleted.length)
      await page.getByLabel('经营报表账期', { exact: true }).selectOption('management-october')
      await page.getByLabel('经营报表账期', { exact: true }).selectOption(data.period.id)
      await page.waitForFunction(before => window.__managementCompleted.length > before, before)
      await expect(content.locator('p').filter({ hasText: /^2026-11$/ })).toBeVisible()
    }
    await auditScene(path)
  }
  await navigate('/aging')
  await page.getByRole('button', { name: '单据明细', exact: true }).click()
  await content.getByRole('button', { name: '规则与日志', exact: true }).click()
  await auditScene('aging-detail-rules')
  await page.evaluate(() => { window.__managementZeroAssets = true })
  await navigate('/reports/operating-status')
  await expect(content.locator('dt').filter({ hasText: /^资产负债率$/ }).locator('..').locator('dd')).toHaveText('不可计算')
  await auditScene('operating-status-zero')
  await page.evaluate(() => { window.__managementZeroAssets = false })
  await page.getByRole('button', { name: '重新取数', exact: true }).click()
  await expect(exportButton()).toBeEnabled()
  const statusDownload = page.waitForEvent('download')
  await exportButton().click()
  const statusFile = await statusDownload
  const statusParsed = await readXlsxFile(await statusFile.path())
  const statusRows = Array.isArray(statusParsed[0]?.data) ? statusParsed[0].data : statusParsed
  assert.deepEqual(statusRows.find(row => row[0] === 'CUSTOM').slice(3, 6), [-20, -10, 10])
  await statusFile.saveAs('output/playwright/operating-status.xlsx')
  for (const system of ['enterprise', 'non_profit', 'cooperative']) {
    await page.evaluate(async system => {
      window.__managementSystem = system
      const { useCompanyStore } = await import('/src/stores/companyStore.ts')
      useCompanyStore.setState({ companies: useCompanyStore.getState().companies.map(company => ({ ...company, accounting_system: system })) })
    }, system)
    await navigate('/reports/operating-performance')
    await expect(page.getByRole('table', { name: '经营业绩明细', exact: true })).toBeVisible()
    if (system === 'non_profit') {
      await expect(content.getByText('二、费用合计', { exact: true }).first()).toBeVisible()
      await expect(content.locator('dt').filter({ hasText: /^净资产变动额$/ }).locator('..').locator('dd')).toHaveText('-20')
      const profitDownload = page.waitForEvent('download')
      await exportButton().click()
      const profitFile = await profitDownload
      await profitFile.saveAs('output/playwright/operating-nonprofit.xlsx')
      const profitParsed = await readXlsxFile(await profitFile.path())
      const profitRows = Array.isArray(profitParsed[0]?.data) ? profitParsed[0].data : profitParsed
      assert.deepEqual(profitRows.find(row => row[0] === 'N3').slice(2, 5), [-5, 5, -5])
    }
    if (system === 'cooperative') await expect(content.locator('dt').filter({ hasText: /^本年盈余$/ }).locator('..').locator('dd')).toHaveText('90')
    await auditScene('operating-performance-' + system)
  }
  await page.evaluate(() => { window.__managementIncomplete = true })
  await page.getByRole('button', { name: '重新取数', exact: true }).click()
  await expect(page.getByRole('alert').getByText(/分类尚未完成/)).toBeVisible()
  await expect(exportButton()).toBeDisabled()
  assert.deepEqual(errors, [])
  const calls = await page.evaluate(() => window.__managementCalls)
  const agingReads = calls.filter(call => call.command === 'get_settlement_records' && call.path === '/aging')
  assert.ok(agingReads.length > 0)
  assert.equal(agingReads.every(call => call.args.period == null), true)
  assert.ok(calls.some(call => call.command === 'get_settlement_records' && call.path === '/settlement/receivable' && call.args.period === '2026-11'))
  assert.deepEqual(calls.filter(call => !call.command.startsWith('get_') && call.command !== 'ensure_periods').map(call => call.command), ['create_export_job', 'create_export_job', 'create_export_job'])
  console.log(JSON.stringify({ result: 'passed', scenes, downloadedXlsx: 3, errors }, null, 2))
} finally { await browser.close(); await stopProcessTree(server) }
