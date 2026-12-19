import { chooseConfirmation } from './confirm-dialog.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'
const baseUrl = process.env.ASSET_TEST_URL || 'http://127.0.0.1:1439'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl); server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let i = 0; i < 100; i++) { try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch {} await new Promise(resolve => setTimeout(resolve, 200)) }
  if (!ready) { await stopProcessTree(server); throw new Error('Asset server did not start') }
}
const browser = await chromium.launch({ headless: true }); fs.mkdirSync('output/playwright', { recursive: true })
try {
  const data = accountingLayoutData(); const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await context.addInitScript(data => {
    sessionStorage.setItem('auth_token', crypto.randomUUID()); localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    window.__assetCalls = []; window.__assetUnexpected = []; window.__assetSaved = []; window.__categorySaved = []; window.__assetCompleted = []; window.__categoryDeleted = []
    const categories = company => {
      const base = [{ id: 'cat1', company_id: company, code: 'EQ', name: '设备', useful_life_months: 2, residual_rate: 0, depreciation_method: '平均年限法', asset_account: 'FA', accumulated_depreciation_account: 'AD', expense_account: 'EXP', is_enabled: 1, created_at: '', updated_at: '' }, { id: 'cat2', company_id: company, code: 'OLD', name: '已停用类别', useful_life_months: 60, residual_rate: 0.05, depreciation_method: '平均年限法', asset_account: 'FA', accumulated_depreciation_account: 'AD', expense_account: null, is_enabled: 0, created_at: '', updated_at: '' }]
      const saved = window.__categorySaved.filter(row => row.company_id === company)
      return [...base.map(row => saved.find(item => item.id === row.id) || row), ...saved.filter(row => !base.some(item => item.id === row.id))].filter(row => !window.__categoryDeleted.includes(row.id))
    }
    const assets = args => {
      const base = [1, 2, 3].map(index => ({ id: 'a' + index, company_id: args.companyId, period: args.period, asset_code: 'FA' + index, asset_name: '测试设备' + index, category_id: index === 3 ? null : 'cat1', category: '设备', start_date: index === 1 ? (args.period === '2026-11' ? '2026-10-12' : '2026-09-12') : args.period + '-12', original_value: 0.29, useful_life_months: 2, residual_rate: 0, depreciation_method: '平均年限法', asset_account: 'FA', accumulated_depreciation_account: 'AD', expense_account: 'EXP', opening_accumulated_depreciation: 0, opening_depreciation_months: 0, source_document: '原登记资料', policy_locked: index !== 2, status: '待确认', created_at: '', updated_at: '' }))
      const saved = window.__assetSaved.filter(row => row.company_id === args.companyId && row.period <= args.period)
      return [...base.map(row => saved.find(item => item.id === row.id) || row), ...saved.filter(row => !base.some(item => item.id === row.id))].map(row => ({ ...row, company_id: window.__assetForeign ? 'foreign' : row.company_id, original_value: window.__assetBadMoney ? null : row.original_value }))
    }
    const batch = args => window.__assetNoBatch ? null : { id: 'b1', company_id: args.companyId, period: args.period, asset_count: 1, depreciation_amount: 0.15, voucher_id: window.__assetLinked ? 'real-depreciation-voucher' : null, voucher_number: window.__assetLinked ? '记1' : null, status: '待复核', created_at: '', updated_at: '' }
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__assetCalls.push({ command, args })
      if (command === 'get_companies') return [data.company, { ...data.company, id: 'company-b', name: '其他模拟账套' }]
      if (['ensure_periods', 'get_accounting_periods'].includes(command)) return [{ ...data.period, id: 'asset-october', company_id: args.companyId, period_month: 10, start_date: '2026-10-01', end_date: '2026-10-31', status: 'closed' }, { ...data.period, company_id: args.companyId }]
      if (command === 'get_asset_categories') { if (window.__categoryReadFail) throw new Error('模拟类别读取失败'); return categories(args.companyId) }
      if (command === 'get_account_codes') return ['FA', 'AD', 'EXP', 'EXP2'].map(code => ({ company_id: args.companyId, code, name: code + '测试科目', account_type: 'asset', normal_balance: 'debit', parent_code: null, level: 1, is_detail: 1, is_enabled: 1, has_auxiliary: 0, auxiliary_type: null }))
      if (command === 'get_fixed_assets') { if (window.__assetReadFail) throw new Error('模拟资产读取失败'); if (args.period === '2026-10' && window.__assetDelayOld) { await new Promise(resolve => setTimeout(resolve, 500)); window.__assetCompleted.push('old-read') } return assets(args) }
      if (command === 'get_fixed_asset_depreciation_batch') return batch(args)
      if (command === 'get_fixed_asset_depreciation_lines') {
        if (window.__assetLineFail) throw new Error('模拟折旧明细读取失败')
        return window.__assetNoBatch || window.__assetLegacy ? [] : [{ id: 'l1', batch_id: 'b1', company_id: args.companyId, period: args.period, asset_id: 'a1', asset_code: 'FA1-原编码', asset_name: '原快照设备名称', category: '原快照类别', depreciation_method: '平均年限法', expense_account: 'EXP', accumulated_depreciation_account: 'AD', depreciable_amount: 0.29, months_depreciated: 1, opening_accumulated_depreciation: 0, depreciation_amount: 0.15, closing_accumulated_depreciation: 0.15, closing_net_value: 0.14, voucher_id: window.__assetLinked ? 'real-depreciation-voucher' : null, status: '待复核', created_at: '', updated_at: '' }]
      }
      if (['create_fixed_asset', 'update_fixed_asset', 'prepare_fixed_asset_depreciation_batch', 'create_asset_category', 'update_asset_category', 'toggle_asset_category', 'delete_asset_category'].includes(command)) {
        if (window.__assetHoldWrite) await new Promise(resolve => window.__releaseAssetWrite = resolve)
        if (window.__assetWriteFail) throw new Error('模拟资产保存失败')
        window.__assetCompleted.push('write')
        if (command === 'prepare_fixed_asset_depreciation_batch') { window.__assetNoBatch = false; return batch(args) }
        if (command.includes('asset_category')) {
          const old = categories(args.companyId || args.input?.company_id).find(row => row.id === args.id)
          if (command === 'delete_asset_category') { if (window.__categoryReferenced) throw new Error('已有固定资产引用该类别，不能删除'); window.__categoryDeleted.push(args.id); return null }
          const row = { ...old, ...args.input, id: args.id || 'new-category', created_at: '', updated_at: '' }
          if (command === 'toggle_asset_category') row.is_enabled = old.is_enabled === 1 ? 0 : 1
          window.__categorySaved = [row, ...window.__categorySaved.filter(item => item.id !== row.id)]; return row
        }
        const old = assets({ companyId: args.input.company_id, period: args.input.period || '2026-11' }).find(row => row.id === args.input.id)
        const cat = categories(args.input.company_id).find(row => row.id === args.input.category_id)
        const row = { ...old, ...args.input, id: args.input.id || 'new-asset', period: old?.period || args.input.period, category: cat.name, depreciation_method: old?.depreciation_method || cat.depreciation_method, asset_account: old?.asset_account || cat.asset_account, accumulated_depreciation_account: old?.accumulated_depreciation_account || cat.accumulated_depreciation_account, expense_account: old?.expense_account || cat.expense_account, source_document: args.input.source_document || null, status: '待确认', created_at: '', updated_at: '', policy_locked: old?.policy_locked || false }
        window.__assetSaved = [row, ...window.__assetSaved.filter(item => item.id !== row.id)]; return row
      }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') return { ...args.input, id: 'asset-export', operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:'2026-11-30T00:00:00Z', expires_at: null }
      window.__assetUnexpected.push(command); throw new Error('Unexpected asset IPC: ' + command)
    } }
  }, data)
  const page = await context.newPage(); page.setDefaultTimeout(8000); const errors = []; page.on('pageerror', error => errors.push(error.message))
  await page.route('**/__asset-test', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">import {injectIntoGlobalHook} from "/@react-refresh";injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;const {useAuthStore}=await import("/src/stores/authStore.ts");useAuthStore.setState({isAuthenticated:true,user:{id:"asset-actor",username:"ui-reviewer",realName:"隔离验收员",role:"admin",roleId:null,permissions:[]}});history.replaceState(null,"","/depreciation");await import("/src/main.tsx");</script></body></html>' }))
  await page.goto(baseUrl + '/__asset-test'); await expect(page.getByText('FA1', { exact: true }).first()).toBeVisible()
  const setPeriod = id => page.evaluate(async id => { const { usePeriodStore } = await import('/src/stores/periodStore.ts'); usePeriodStore.setState({ currentPeriodId: id }) }, id)
  const refresh = () => page.getByRole('button', { name: '刷新', exact: true }).click()
  const flag = (key, value) => page.evaluate(([key, value]) => window[key] = value, [key, value])
  const navigate = path => page.evaluate(path => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')) }, path)
  let scenes = 0; let xlsxDownloads = 0
  const audit = async (label, dialog = false) => {
    if (process.env.ASSET_SKIP_AUDIT === '1') return
    for (const theme of ['light', 'dark']) { await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme); for (const width of [1440, 1024, 390]) {
      await page.setViewportSize({ width, height: 1000 }); await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, label + ': overflow')
      if (dialog) assert.equal(await page.getByRole('dialog').evaluate(node => node.scrollWidth > node.clientWidth + 1), false, label + ': dialog overflow')
      const result = await new AxeBuilder({ page }).include(dialog ? 'dialog[open]' : 'main main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze(); assert.deepEqual(result.violations.map(row => ({ id: row.id, targets: row.nodes.map(node => node.target) })), [], label)
      await page.screenshot({ path: 'output/playwright/assets-' + label + '-' + theme + '-' + width + '.png', fullPage: true }); scenes++
    } }
    await page.setViewportSize({ width: 1440, height: 1000 }); await page.evaluate(() => document.documentElement.classList.remove('dark'))
  }
  await page.getByRole('button', { name: '查看资产卡片 FA1', exact: true }).first().click()
  const detail = page.getByRole('dialog', { name: '资产卡片详情', exact: true }); await expect(detail).toBeVisible(); await expect(detail.getByRole('button', { name: /保存/ })).toHaveCount(0); await audit('card-detail', true)
  await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
  await audit('card-ledger')
  const download = async (label, predicate) => {
    const event = page.waitForEvent('download'); await page.getByRole('button', { name: '导出Excel', exact: true }).click()
    const file = await event; await file.saveAs('output/playwright/assets-' + label + '.xlsx')
    const parsed = await readXlsxFile(await file.path()); const rows = Array.isArray(parsed[0]?.data) ? parsed[0].data : parsed
    assert.ok(rows.some(predicate), label + ': numeric source export'); xlsxDownloads++
  }
  await download('cards', row => row.includes('FA1') && row.includes(0.29) && row.includes('2026-10-12'))
  await page.getByRole('button', { name: '本期折旧明细', exact: true }).click(); await audit('depreciation-ledger')
  await download('depreciation', row => row.includes('FA1-原编码') && row.includes('原快照设备名称') && row.includes(0.15) && row.includes(0.14))
  await page.getByRole('button', { name: '查看折旧明细 FA1-原编码', exact: true }).first().click()
  const lineDetail = page.getByRole('dialog', { name: '折旧明细详情', exact: true }); await expect(lineDetail).toContainText('原快照类别'); await expect(lineDetail.getByRole('button', { name: /保存/ })).toHaveCount(0); await audit('depreciation-detail', true)
  await lineDetail.getByRole('button', { name: '关闭窗口', exact: true }).click()
  await flag('__assetLegacy', true); await refresh(); await expect(page.getByText('历史批次仅有汇总，缺少逐项明细，不能据此新制证。')).toBeVisible(); await expect(page.getByRole('button', { name: '生成折旧凭证', exact: true })).toBeDisabled(); await audit('legacy-summary')
  await flag('__assetLegacy', false); await flag('__assetLinked', true); await refresh()
  await expect(page.getByRole('link', { name: '查看折旧凭证', exact: true })).toHaveAttribute('href', '/vouchers/detail/real-depreciation-voucher'); await expect(page.getByRole('button', { name: '计算本期折旧', exact: true })).toBeDisabled()
  await flag('__assetLinked', false); await flag('__assetNoBatch', true); await refresh(); await expect(page.getByText('本期尚未计算折旧。')).toBeVisible()
  await expect(page.getByRole('button', { name: '生成折旧凭证', exact: true })).toBeDisabled()
  await flag('__assetWriteFail', true); await page.getByRole('button', { name: '计算本期折旧', exact: true }).click(); await expect(page.getByRole('alert')).toContainText('模拟资产保存失败')
  await flag('__assetWriteFail', false); await page.getByRole('button', { name: '计算本期折旧', exact: true }).click(); await expect(page.getByRole('button', { name: '查看折旧明细 FA1-原编码', exact: true }).first()).toBeVisible()
  const beforeCancel = await page.evaluate(() => window.__assetCalls.filter(row => row.command === 'prepare_fixed_asset_depreciation_batch').length)
   await page.getByRole('button', { name: '计算本期折旧', exact: true }).click(); await chooseConfirmation(page, 'cancel');
  assert.equal(await page.evaluate(() => window.__assetCalls.filter(row => row.command === 'prepare_fixed_asset_depreciation_batch').length), beforeCancel)
  await page.getByRole('button', { name: '资产卡片', exact: true }).click()
  await expect(page.getByRole('button', { name: '编辑资产卡片 FA3', exact: true }).first()).toBeDisabled()
  await page.getByRole('button', { name: '编辑资产卡片 FA1', exact: true }).first().click()
  const editor = page.getByRole('dialog', { name: '固定资产编辑', exact: true })
  for (const name of ['资产类别', '资产原值', '启用日期', '使用期限(月)', '残值率(%)', '登记期初累计折旧', '登记期初已折旧月数']) await expect(editor.getByLabel(name, { exact: true })).toBeDisabled()
  await editor.getByLabel('资产名称', { exact: true }).fill('保留政策的新名称'); await flag('__assetWriteFail', true); await editor.getByRole('button', { name: '保存资产', exact: true }).click()
  await expect(editor.getByRole('alert')).toContainText('模拟资产保存失败'); await expect(editor.getByLabel('资产名称', { exact: true })).toHaveValue('保留政策的新名称'); await audit('asset-editor-error', true)
  await flag('__assetWriteFail', false); await editor.getByRole('button', { name: '保存资产', exact: true }).click(); await expect(editor).toHaveCount(0)
  const payload = await page.evaluate(() => window.__assetCalls.filter(row => row.command === 'update_fixed_asset').at(-1).args.input)
  assert.equal(payload.start_date, '2026-10-12'); assert.equal(payload.original_value, 0.29); assert.equal(payload.source_document, '原登记资料')
  await page.getByRole('button', { name: '新增资产', exact: true }).click(); await editor.getByLabel('资产编码', { exact: true }).fill('NEW'); await editor.getByLabel('资产名称', { exact: true }).fill('新登记资产'); await editor.getByLabel('资产原值', { exact: true }).fill('1.29'); await editor.getByLabel('残值率(%)', { exact: true }).fill('5.1234')
  await editor.getByRole('button', { name: '保存资产', exact: true }).click(); await expect(editor).toHaveCount(0); await expect(page.getByRole('button', { name: '查看资产卡片 NEW', exact: true }).first()).toBeVisible()
  await page.getByRole('textbox', { name: '搜索资产', exact: true }).fill('不存在的资产'); await expect(page.getByText('当前范围没有资产卡片。')).toBeVisible(); await audit('empty-filter'); await page.getByRole('textbox', { name: '搜索资产', exact: true }).fill('')
  for (const key of ['__assetReadFail', '__assetLineFail', '__categoryReadFail', '__assetForeign', '__assetBadMoney']) {
    await flag(key, true); await refresh(); await expect(page.getByRole('alert')).toBeVisible(); await expect(page.getByRole('button', { name: '新增资产', exact: true })).toBeDisabled(); await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled(); await expect(page.getByRole('button', { name: '查看资产卡片 FA1', exact: true })).toHaveCount(0)
    if (key === '__assetReadFail') await audit('asset-read-error')
    await flag(key, false); await refresh(); await expect(page.getByRole('button', { name: '查看资产卡片 FA1', exact: true }).first()).toBeVisible()
  }
  await setPeriod('asset-october'); await expect(page.getByRole('button', { name: '新增资产', exact: true })).toBeDisabled(); await expect(page.getByRole('button', { name: '计算本期折旧', exact: true })).toBeDisabled(); await audit('closed-period')
  await flag('__assetDelayOld', true); await refresh(); await setPeriod(data.period.id); await expect(page.getByRole('button', { name: '新增资产', exact: true })).toBeEnabled(); await page.waitForFunction(() => window.__assetCompleted.includes('old-read')); await expect(page.getByRole('button', { name: '新增资产', exact: true })).toBeEnabled(); await flag('__assetDelayOld', false)
  await page.getByRole('button', { name: '新增资产', exact: true }).click(); await editor.getByLabel('资产编码', { exact: true }).fill('LATE'); await editor.getByLabel('资产名称', { exact: true }).fill('旧提交'); await editor.getByLabel('资产原值', { exact: true }).fill('2')
  await flag('__assetHoldWrite', true); await editor.getByRole('button', { name: '保存资产', exact: true }).click(); await page.waitForFunction(() => Boolean(window.__releaseAssetWrite)); await setPeriod('asset-october'); await setPeriod(data.period.id)
  await expect(page.getByRole('button', { name: '新增资产', exact: true })).toBeEnabled(); await page.getByRole('button', { name: '新增资产', exact: true }).click(); await editor.getByLabel('资产名称', { exact: true }).fill('当前新表单')
  await page.evaluate(() => { window.__assetHoldWrite = false; window.__releaseAssetWrite() }); await page.waitForFunction(() => window.__assetSaved.some(row => row.asset_code === 'LATE')); await expect(editor.getByLabel('资产名称', { exact: true })).toHaveValue('当前新表单')
   await editor.getByRole('button', { name: '取消', exact: true }).click(); await chooseConfirmation(page);
  await navigate('/settings/asset-categories'); await page.getByRole('button', { name: '查看资产类别 EQ', exact: true }).first().click()
  const categoryDetail = page.getByRole('dialog', { name: '资产类别详情', exact: true }); await expect(categoryDetail).toBeVisible(); await expect(categoryDetail.getByRole('button', { name: /保存/ })).toHaveCount(0); await audit('category-detail', true)
  await categoryDetail.getByRole('button', { name: '关闭窗口', exact: true }).click(); await audit('category-ledger')
  await download('categories', row => row.includes('OLD') && row.includes(60) && row.includes(0.05))
  await page.getByRole('button', { name: '新增类别', exact: true }).click()
  const categoryEditor = page.getByRole('dialog', { name: '资产类别编辑', exact: true }); await categoryEditor.getByLabel('类别编码', { exact: true }).fill('NEWCAT'); await categoryEditor.getByLabel('类别名称', { exact: true }).fill('新类别'); await categoryEditor.getByLabel('残值率(%)', { exact: true }).fill('5.1234')
  for (const [name, code] of [['资产明细科目', 'FA'], ['累计折旧明细科目', 'AD'], ['折旧费用明细科目', 'EXP2']]) {
    const box = categoryEditor.getByRole('combobox', { name, exact: true }); await box.fill(code + '测试'); await expect(categoryEditor.getByRole('option', { name: new RegExp(code) }).first()).toBeVisible(); await box.press('Enter'); await expect(box).toHaveValue(code + ' · ' + code + '测试科目')
  }
  const box = categoryEditor.getByRole('combobox', { name: '折旧费用明细科目', exact: true }); await box.fill('不匹配关键词'); await expect(categoryEditor.getByText('无匹配科目', { exact: true })).toBeVisible(); await audit('category-search', true); await box.press('Escape')
  await flag('__assetWriteFail', true); await categoryEditor.getByRole('button', { name: '保存类别', exact: true }).click(); await expect(categoryEditor.getByRole('alert')).toContainText('模拟资产保存失败'); await expect(categoryEditor.getByLabel('类别名称', { exact: true })).toHaveValue('新类别'); await audit('category-editor-error', true)
  await flag('__assetWriteFail', false); await categoryEditor.getByRole('button', { name: '保存类别', exact: true }).click(); await expect(categoryEditor).toHaveCount(0); await expect(page.getByRole('button', { name: '查看资产类别 NEWCAT', exact: true }).first()).toBeVisible()
  const categoryPayload = await page.evaluate(() => window.__assetCalls.filter(row => row.command === 'create_asset_category').at(-1).args.input); assert.equal(categoryPayload.expense_account, 'EXP2'); assert.equal(categoryPayload.residual_rate, 0.051234)
  await page.getByRole('button', { name: '编辑资产类别 NEWCAT', exact: true }).first().click(); await categoryEditor.getByLabel('类别名称', { exact: true }).fill('新类别已更新'); await categoryEditor.getByRole('button', { name: '保存类别', exact: true }).click(); await expect(categoryEditor).toHaveCount(0)
  await page.getByRole('button', { name: '停用资产类别 NEWCAT', exact: true }).first().click(); await expect(page.getByRole('button', { name: '启用资产类别 NEWCAT', exact: true }).first()).toBeVisible()
   await page.getByRole('button', { name: '删除资产类别 NEWCAT', exact: true }).first().click(); await chooseConfirmation(page, 'cancel'); await expect(page.getByRole('button', { name: '查看资产类别 NEWCAT', exact: true }).first()).toBeVisible()
  await flag('__categoryReferenced', true);  await page.getByRole('button', { name: '删除资产类别 NEWCAT', exact: true }).first().click(); await chooseConfirmation(page); await expect(page.getByRole('alert')).toContainText('已有固定资产引用'); await flag('__categoryReferenced', false)
   await page.getByRole('button', { name: '删除资产类别 NEWCAT', exact: true }).first().click(); await chooseConfirmation(page); await expect(page.getByRole('button', { name: '查看资产类别 NEWCAT', exact: true })).toHaveCount(0)
  await flag('__categoryReadFail', true); await refresh(); await expect(page.getByRole('alert')).toBeVisible(); await expect(page.getByRole('button', { name: '新增类别', exact: true })).toBeDisabled(); await audit('category-read-error'); await flag('__categoryReadFail', false); await refresh()
  const previewContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await previewContext.addInitScript(data => {
    if (localStorage.getItem('accounting-preview-fixed-asset-data-v1') !== null) return
    localStorage.setItem('accounting-preview-companies-v1', JSON.stringify([data.company])); localStorage.setItem('accounting-preview-periods-v1', JSON.stringify([data.period])); localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    const category = { id: 'preview-cat', company_id: data.company.id, code: 'PC', name: '预览类别', useful_life_months: 2, residual_rate: 0, depreciation_method: '平均年限法', asset_account: '1601', accumulated_depreciation_account: '1602', expense_account: '6602', is_enabled: 1, created_at: '', updated_at: '' }
    localStorage.setItem('accounting-preview-asset-categories-v1', JSON.stringify([category])); localStorage.setItem('accounting-preview-account-code-data-v1', JSON.stringify(['1601', '1602', '6602'].map(code => ({ company_id: data.company.id, code, name: code + '预览科目', account_type: 'asset', normal_balance: 'debit', parent_code: null, level: 1, has_quantity: 0, has_auxiliary: 0, is_detail: 1, is_enabled: 1 }))))
    localStorage.setItem('accounting-preview-fixed-asset-data-v1', JSON.stringify([{ id: 'preview-a', companyId: data.company.id, period: '2026-11', assetCode: 'PA', assetName: '预览设备', categoryId: category.id, category: category.name, startDate: '2026-10-12', originalValue: 0.29, usefulLifeMonths: 2, residualRate: 0, depreciationMethod: '平均年限法', assetAccount: '1601', accumulatedDepreciationAccount: '1602', expenseAccount: '6602', openingAccumulatedDepreciation: 0, openingDepreciationMonths: 0, sourceDocument: '预览登记', status: '待确认', createdAt: '', updatedAt: '', extra: 'retained metadata' }]))
  }, data)
  const preview = await previewContext.newPage(); preview.setDefaultTimeout(8000); preview.on('pageerror', error => errors.push(error.message)); await preview.goto(baseUrl + '/depreciation'); await expect(preview.getByRole('button', { name: '查看资产卡片 PA', exact: true }).first()).toBeVisible()
  const invokePrepare = () => preview.evaluate(async companyId => { const { invoke } = await import('/src/lib/tauri.ts'); try { await invoke('prepare_fixed_asset_depreciation_batch', { companyId, period: '2026-11' }); return null } catch (error) { return String(error) } }, data.company.id)
  await preview.evaluate(() => { const key = 'accounting-preview-periods-v1'; const rows = JSON.parse(localStorage.getItem(key)); localStorage.setItem(key, JSON.stringify(rows.map(row => ({ ...row, status: 'closed' })))) })
  assert.match(await invokePrepare(), /结账|开放|关闭/, 'closed preview must reject even direct calls')
  await preview.evaluate(() => { const key = 'accounting-preview-periods-v1'; const rows = JSON.parse(localStorage.getItem(key)); localStorage.setItem(key, JSON.stringify(rows.map(row => ({ ...row, status: 'open' })))) })
  await preview.evaluate(() => { const key = 'accounting-preview-fixed-asset-data-v1'; const rows = JSON.parse(localStorage.getItem(key)); rows[0].startDate = '2026-10-32'; localStorage.setItem(key, JSON.stringify(rows)) }); assert.match(await invokePrepare(), /日期/)
  await preview.evaluate(() => { const key = 'accounting-preview-fixed-asset-data-v1'; const rows = JSON.parse(localStorage.getItem(key)); rows[0].startDate = '2026-10-12'; localStorage.setItem(key, JSON.stringify(rows)); const set = Storage.prototype.setItem; window.__restoreAssetStorage = () => Storage.prototype.setItem = set; Storage.prototype.setItem = function(key, value) { if (key === 'accounting-preview-depreciation-batches-v1') throw new Error('模拟折旧存储失败'); return set.call(this, key, value) } })
  assert.match(await invokePrepare(), /模拟折旧存储失败/)
  assert.equal(await preview.evaluate(() => localStorage.getItem('accounting-preview-depreciation-lines-v1')), null, 'failed batch write must restore prior lines')
  await preview.evaluate(() => window.__restoreAssetStorage()); await preview.getByRole('button', { name: '刷新', exact: true }).click(); await preview.getByRole('button', { name: '计算本期折旧', exact: true }).click(); await expect(preview.getByRole('button', { name: '查看折旧明细 PA', exact: true }).first()).toBeVisible()
  await preview.getByRole('button', { name: '资产卡片', exact: true }).click(); await preview.getByRole('button', { name: '编辑资产卡片 PA', exact: true }).first().click(); await expect(preview.getByRole('dialog').getByLabel('资产原值', { exact: true })).toBeDisabled(); await preview.getByRole('dialog').getByLabel('来源资料登记', { exact: true }).fill('保存后的来源'); await preview.getByRole('button', { name: '保存资产', exact: true }).click()
  await preview.goto(baseUrl + '/settings/asset-categories'); await preview.getByRole('button', { name: '编辑资产类别 PC', exact: true }).first().click(); await preview.getByLabel('类别名称', { exact: true }).fill('已改类别名称'); await preview.getByLabel('使用期限(月)', { exact: true }).fill('100'); await preview.getByRole('button', { name: '保存类别', exact: true }).click(); await expect(preview.getByRole('dialog')).toHaveCount(0)
  const persisted = await preview.evaluate(() => JSON.parse(localStorage.getItem('accounting-preview-fixed-asset-data-v1'))[0]); assert.equal(persisted.extra, 'retained metadata'); assert.equal(persisted.category, '已改类别名称'); assert.equal(persisted.usefulLifeMonths, 2); assert.equal(persisted.sourceDocument, '保存后的来源')
  await preview.goto(baseUrl + '/depreciation'); await expect(preview.getByText('已改类别名称', { exact: true }).first()).toBeVisible()
  await preview.evaluate(() => localStorage.setItem('accounting-preview-fixed-asset-data-v1', '{bad')); await preview.getByRole('button', { name: '刷新', exact: true }).click(); await expect(preview.getByRole('alert')).toBeVisible(); await expect(preview.getByRole('button', { name: '新增资产', exact: true })).toBeDisabled()
  await previewContext.close()
  assert.deepEqual(errors, []); assert.deepEqual(await page.evaluate(() => window.__assetUnexpected), [])
  console.log(JSON.stringify({ result: 'passed', scenes, xlsxDownloads, scope: 'isolated IPC' }))
} finally { await browser.close(); if (server) await stopProcessTree(server) }
