import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium } from 'playwright'
import { expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'

const baseUrl = process.env.VOUCHER_LIST_TEST_URL || 'http://127.0.0.1:1427'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl)
  server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch { /* Starting. */ }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  if (!ready) { await stopProcessTree(server); throw new Error('Voucher list test server did not start') }
}
const browser = await chromium.launch({ headless: true })
fs.mkdirSync('output/playwright', { recursive: true })
try {
  const data = accountingLayoutData()
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await context.addInitScript(data => {
    const voucher = (index, deleted = false) => ({ id: `v${index}`, company_id: data.company.id, period_id: data.period.id, voucher_word_id: 'word', voucher_number: `记字第${String(index).padStart(3, '0')}号`, sequence_num: index, voucher_date: '2026-11-15', summary: index === 205 ? '最后一张待复核' : '凭证清单验收', reference_number: index === 205 ? '尾页来源单据' : null, attachment_count: index === 205 ? 6 : 0, status: index === 2 ? 'approved' : 'draft', total_debit: index === 3 ? -25 : 100, total_credit: index === 3 ? -25 : 100, version: 1, created_by: '制单验收员', approved_by: index === 2 ? '审核验收员' : null, is_deleted: deleted ? 1 : 0, deleted_at: deleted ? '2026-11-25T12:00:00Z' : null, entries: Array.from({ length: index === 205 ? 6 : 2 }, (_, line) => ({ id: `e${index}-${line}`, voucher_id: `v${index}`, line_num: line + 1, account_code: line % 2 ? '2203' : '1001', account_name: line % 2 ? '预收账款' : '库存现金', summary: `逐行摘要${line + 1}`, direction: line % 2 ? 'credit' : 'debit', amount: index === 3 ? -25 : 100, currency_id: null, exchange_rate: null })) })
    const vouchers = Array.from({ length: 205 }, (_, index) => voucher(index + 1))
    vouchers[204].total_debit = 300
    vouchers[204].total_credit = 300
    const historical = voucher(207, true)
    Object.assign(historical, { period_id: 'list-october', voucher_date: '2026-10-15', total_debit: -25, total_credit: -25 })
    historical.entries.forEach(entry => { entry.amount = -25 })
    const deleted = [voucher(206, true), historical]
    window.__listCalls = []
    window.__listCompleted = []
    sessionStorage.setItem('auth_token', crypto.randomUUID())
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      window.__listCalls.push({ command, companyId: args?.companyId, periodId: args?.input?.period_id, page: args?.input?.page, id: args?.id })
      if (command === 'get_companies') return [data.company]
      if (command === 'ensure_periods' || command === 'get_accounting_periods') return [{ ...data.period, id: 'list-october', period_month: 10, start_date: '2026-10-01', end_date: '2026-10-31', status: 'closed' }, data.period]
      if (command === 'query_vouchers') {
        if (window.__listFail) throw new Error('模拟凭证读取失败')
        if (args.input.period_id === 'list-october') { await new Promise(resolve => setTimeout(resolve, 250)); window.__listCompleted.push('october'); return { vouchers: [], total: 0 } }
        const live = vouchers.filter(row => !row.is_deleted)
        return { vouchers: live.slice((args.input.page - 1) * args.input.page_size, args.input.page * args.input.page_size), total: live.length }
      }
      if (command === 'get_business_tags') return [{ id: 'tag1', company_id: data.company.id, name: '需复核', is_enabled: 1 }]
      if (command === 'get_voucher_tag_ids') return args.voucherId === 'v205' ? ['tag1'] : []
      if (command === 'get_deleted_vouchers') { if (window.__listFailRecycle) throw new Error('模拟回收箱读取失败'); return deleted.filter(row => row.is_deleted) }
      if (command === 'restore_voucher') { if (window.__listFailRestore) throw new Error('模拟恢复失败'); deleted.find(row => row.id === args.id).is_deleted = 0; return null }
      if (command === 'approve_voucher') { vouchers.find(row => row.id === args.id).status = 'approved'; return null }
      if (command === 'delete_voucher') { if (args.id === window.__listFailDeleteId) throw new Error('模拟单张删除失败'); if (args.id === window.__listDelayDeleteId) await new Promise(resolve => setTimeout(resolve, 700)); const row = vouchers.find(row => row.id === args.id); row.is_deleted = 1; row.deleted_at = new Date().toISOString(); deleted.push(row); return null }
      if (command === 'get_voucher') return vouchers.find(row => row.id === args.id)
      if (command === 'get_voucher_entries') return vouchers.find(row => row.id === args.voucherId)?.entries || []
      if (['get_voucher_logs', 'get_voucher_annotations', 'get_local_files', 'get_account_codes', 'get_auxiliary_categories', 'get_all_auxiliary_items'].includes(command)) return []
      throw new Error(`Unexpected isolated voucher IPC: ${command}`)
    } }
  }, data)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/__list-test', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
    import { injectIntoGlobalHook } from '/@react-refresh'; injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type;
    const { useAuthStore } = await import('/src/stores/authStore.ts'); useAuthStore.setState({isAuthenticated:true,user:{id:'list-actor',username:'ui-reviewer',realName:'界面验收员',role:'admin',roleId:null,permissions:[]}});
    history.replaceState(null,'','/vouchers'); await import('/src/main.tsx');
  </script></body></html>` }))
  await page.goto(`${baseUrl}/__list-test`)
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' })
  await expect(page.getByText(/本期凭证.*205|205 张/).first()).toBeVisible()
  await page.getByRole('searchbox', { name: '搜索凭证', exact: true }).fill('最后一张')
  const table = page.getByRole('table', { name: '会计凭证清单', exact: true })
  await table.locator('summary').filter({ hasText: '6 条分录' }).click()
  await expect(table.getByText('逐行摘要6', { exact: true })).toBeVisible()
  await expect(page.getByText('记字第205号', { exact: true }).first()).toBeVisible()
  const previewButton = page.getByRole('button', { name: '预览凭证 记字第205号', exact: true }).first()
  await previewButton.click()
  const preview = page.getByRole('dialog', { name: '凭证快速预览', exact: true })
  await expect(preview).toContainText('最后一张待复核')
  await expect(preview).toContainText('尾页来源单据')
  await expect(preview).toContainText('逐行摘要6')
  await expect(preview).toContainText('制单验收员')
  await expect(preview.locator('input,select,textarea')).toHaveCount(0)
  await preview.getByRole('button', { name: '关闭窗口', exact: true }).click()
  await expect(previewButton).toBeFocused()
  await previewButton.click()
  await page.evaluate(async () => { const { usePeriodStore } = await import('/src/stores/periodStore.ts'); usePeriodStore.getState().setCurrentPeriod('list-october') })
  await expect(preview).toHaveCount(0)
  await page.getByRole('combobox', { name: '凭证账期', exact: true }).selectOption(data.period.id)
  await expect(previewButton).toBeVisible()
  await page.getByRole('button', { name: '查看', exact: true }).first().click()
  await expect(page.getByRole('heading', { name: '会计凭证详情', exact: true })).toBeVisible()
  assert.ok(page.url().endsWith('/vouchers/detail/v205'))
  await page.locator('a[href="/vouchers"]').first().click()
  await expect(page.getByRole('searchbox', { name: '搜索凭证', exact: true })).toBeVisible()
  await page.getByRole('searchbox', { name: '搜索凭证', exact: true }).fill('最后一张')
  await page.getByRole('checkbox', { name: '选择凭证 记字第205号', exact: true }).first().check()
  await page.getByRole('searchbox', { name: '搜索凭证', exact: true }).fill('不存在')
  await expect(page.getByRole('button', { name: '批量审核', exact: true })).toBeDisabled()
  await page.getByRole('searchbox', { name: '搜索凭证', exact: true }).clear()
  await page.getByRole('checkbox', { name: '选择凭证 记字第205号', exact: true }).first().check()
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await page.getByRole('checkbox', { name: '选择当前页凭证', exact: true }).check()
  await expect(page.getByText(/^已选 21 张/)).toBeVisible()
  await page.getByRole('checkbox', { name: '选择当前页凭证', exact: true }).uncheck()
  await expect(page.getByText(/^已选 1 张/)).toBeVisible()
  await page.getByRole('button', { name: '上一页', exact: true }).click()
  await expect(page.getByRole('checkbox', { name: '选择凭证 记字第205号', exact: true }).first()).toBeChecked()
  await page.getByRole('button', { name: '显示查询条件', exact: true }).click()
  await page.getByLabel('开始日期', { exact: true }).fill('2026-11-25')
  await page.getByLabel('结束日期', { exact: true }).fill('2026-11-01')
  await expect(page.getByRole('alert').getByText('开始日期不能晚于结束日期。', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '重置筛选', exact: true }).click()
  await page.getByRole('button', { name: '显示查询条件', exact: true }).click()
  await page.evaluate(() => { window.__listFail = true })
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(page.getByRole('alert').getByText(/读取凭证失败.*模拟凭证读取失败/)).toBeVisible()
  await expect(page.getByRole('table', { name: '会计凭证清单', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
  await page.evaluate(() => { window.__listFail = false })
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await page.getByRole('combobox', { name: '凭证账期', exact: true }).selectOption('list-october')
  await expect(page.getByText('本期凭证 0 张', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '新增凭证', exact: true })).toBeDisabled()
  await page.getByRole('combobox', { name: '凭证账期', exact: true }).selectOption(data.period.id)
  await expect(page.getByText(/205 张/).first()).toBeVisible()
  const earlier = await page.evaluate(() => window.__listCompleted.length)
  await page.getByRole('combobox', { name: '凭证账期', exact: true }).selectOption('list-october')
  await page.getByRole('combobox', { name: '凭证账期', exact: true }).selectOption(data.period.id)
  await page.waitForFunction(before => window.__listCompleted.length > before, earlier)
  await expect(page.getByText(/205 张/).first()).toBeVisible()
  await page.getByRole('searchbox', { name: '搜索凭证', exact: true }).fill('最后一张')
  await page.getByRole('group', { name: '记字第205号操作', exact: true }).getByRole('button', { name: '审核', exact: true }).click()
  await expect(table.getByText('已审核', { exact: true })).toBeVisible()
  await page.getByRole('searchbox', { name: '搜索凭证', exact: true }).fill('记字第204号')
  page.once('dialog', dialog => dialog.dismiss())
  await page.getByRole('button', { name: '记字第204号 更多操作', exact: true }).first().click()
  await page.getByRole('menuitem', { name: '删除', exact: true }).click()
  assert.equal((await page.evaluate(() => window.__listCalls)).filter(item => item.command === 'delete_voucher').length, 0)
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: '记字第204号 更多操作', exact: true }).first().click()
  await page.getByRole('menuitem', { name: '删除', exact: true }).click()
  await expect(page.getByRole('status').getByText(/已移入回收站/)).toBeVisible()
  await page.getByRole('searchbox', { name: '搜索凭证', exact: true }).clear()
  await expect(page.getByText('本期凭证 204 张', { exact: true })).toBeVisible()
  await page.evaluate(() => { history.pushState(null, '', '/vouchers/detail/v204'); dispatchEvent(new PopStateEvent('popstate')) })
  await expect(page.getByRole('heading', { name: '会计凭证详情', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '编辑草稿', exact: true })).toBeDisabled()
  for (const name of ['审核', '复制', '删除', '添加批注']) await expect(page.getByRole('button', { name, exact: true })).toBeDisabled()
  await expect(page.getByText('该凭证已移入回收箱，当前为只读查看。', { exact: true })).toBeVisible()
  await page.locator('a[href="/vouchers"]').first().click()
  await expect(page.getByRole('table', { name: '会计凭证清单', exact: true })).toBeVisible()
  await page.getByRole('checkbox', { name: '选择凭证 记字第203号', exact: true }).first().check()
  await page.getByRole('checkbox', { name: '选择凭证 记字第202号', exact: true }).first().check()
  await page.evaluate(() => { window.__listFailDeleteId = 'v202'; window.__listDelayDeleteId = 'v203' })
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: '批量删除', exact: true }).click()
  await expect(page.getByRole('status').getByText(/操作未全部完成.*模拟单张删除失败/)).toBeVisible()
  await expect(page.getByText('本期凭证 203 张', { exact: true })).toBeVisible()
  await expect(page.getByRole('group', { name: '记字第202号操作', exact: true })).toBeVisible()
  await expect(page.getByRole('group', { name: '记字第203号操作', exact: true })).toHaveCount(0)
  for (const path of ['/vouchers', '/settings/voucher-recycle']) {
    await page.evaluate(path => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')) }, path)
    await expect(page.getByRole('heading', { name: path === '/vouchers' ? '会计凭证' : '凭证回收箱', exact: true })).toBeVisible()
    if (path.includes('recycle')) {
      await expect(page.getByText('记字第206号', { exact: true }).first()).toBeVisible()
      const historical = page.getByRole('table', { name: '凭证回收箱清单', exact: true }).getByRole('row').filter({ hasText: '记字第207号' })
      await expect(historical.getByRole('button', { name: '恢复凭证', exact: true })).toBeDisabled()
      await page.getByRole('combobox', { name: '原凭证账期', exact: true }).selectOption('list-october')
      await expect(page.getByText('记字第206号', { exact: true })).toBeHidden()
      await expect(historical).toBeVisible()
      await page.getByRole('combobox', { name: '原凭证账期', exact: true }).selectOption('')
      await page.evaluate(() => { window.__listFailRecycle = true })
      await page.getByRole('button', { name: '刷新', exact: true }).click()
      await expect(page.getByRole('alert').getByText(/回收箱.*模拟回收箱读取失败/)).toBeVisible()
      await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
      await page.evaluate(() => { window.__listFailRecycle = false })
      await page.getByRole('button', { name: '刷新', exact: true }).click()
      await expect(page.getByText('记字第206号', { exact: true }).first()).toBeVisible()
      const recycled = page.getByRole('table', { name: '凭证回收箱清单', exact: true }).getByRole('row').filter({ hasText: '记字第206号' })
      await recycled.locator('summary').click()
      await expect(recycled.getByText('逐行摘要2', { exact: true })).toBeVisible()
      await page.evaluate(async () => { const { usePeriodStore } = await import('/src/stores/periodStore.ts'); window.__listOpenPeriods = usePeriodStore.getState().periods; usePeriodStore.setState({ periods: window.__listOpenPeriods.map(period => ({ ...period, status: 'closed' })) }) })
      await expect(recycled.getByRole('button', { name: '恢复凭证', exact: true })).toBeDisabled()
      await page.evaluate(async () => { const { usePeriodStore } = await import('/src/stores/periodStore.ts'); usePeriodStore.setState({ periods: window.__listOpenPeriods }) })
      page.once('dialog', dialog => dialog.dismiss())
      await recycled.getByRole('button', { name: '恢复凭证', exact: true }).click()
      assert.equal((await page.evaluate(() => window.__listCalls)).filter(item => item.command === 'restore_voucher').length, 0)
      await page.evaluate(() => { window.__listFailRestore = true })
      page.once('dialog', dialog => dialog.accept())
      await recycled.getByRole('button', { name: '恢复凭证', exact: true }).click()
      await expect(page.getByRole('status').getByText(/恢复凭证失败.*模拟恢复失败/)).toBeVisible()
      await expect(recycled).toBeVisible()
      await page.evaluate(() => { window.__listFailRestore = false })
      page.once('dialog', dialog => dialog.accept())
      await recycled.getByRole('button', { name: '恢复凭证', exact: true }).click()
      await expect(page.getByRole('status').getByText(/记字第206号 已恢复/)).toBeVisible()
      await expect(recycled).toHaveCount(0)
    }
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
      for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: 1000 })
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${path}/${theme}/${width}: overflow`)
        const audit = await new AxeBuilder({ page }).include('main main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
        assert.deepEqual(audit.violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target) })), [], `${path}/${theme}/${width}: accessibility`)
        await page.screenshot({ path: `output/playwright/voucher-${path.includes('recycle') ? 'recycle' : 'list'}-${theme}-${width}.png`, fullPage: true })
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
  }
  assert.deepEqual(errors, [])
  assert.equal((await page.evaluate(() => window.__listCalls)).some(item => item.command === 'query_vouchers' && item.page === 3), true)
  const writes = (await page.evaluate(() => window.__listCalls)).filter(item => !item.command.startsWith('get_') && item.command !== 'query_vouchers' && item.command !== 'ensure_periods')
  assert.deepEqual(writes.map(item => item.command), ['approve_voucher', 'delete_voucher', 'delete_voucher', 'delete_voucher', 'restore_voucher', 'restore_voucher'], 'all writes must stay inside the disposable IPC fixture')
  console.log(JSON.stringify({ result: 'passed', vouchers: 205, viewports: [1440, 1024, 390], themes: ['light', 'dark'], runtimeErrors: errors }, null, 2))
} finally { await browser.close(); await stopProcessTree(server) }
