import { chooseConfirmation } from './confirm-dialog.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
const baseUrl = process.env.INVENTORY_OPENING_TEST_URL || 'http://127.0.0.1:1441'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl); server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let i = 0; i < 100; i++) { try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch {} await new Promise(resolve => setTimeout(resolve, 200)) }
  if (!ready) { await stopProcessTree(server); throw new Error('Opening server did not start') }
}
const browser = await chromium.launch({ headless: true }); fs.mkdirSync('output/playwright', { recursive: true })
try {
  const data = accountingLayoutData(); const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await context.addInitScript(data => {
    sessionStorage.setItem('auth_token', crypto.randomUUID()); localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    window.__openingCalls = []; window.__openingUnexpected = []; window.__openingCompleted = []; window.__openingBook = { INV: 0.28, OTHER: 0.29 }; window.__openingLocked = false
    const shared = { company_id: data.company.id, created_at: '', updated_at: '' }
    window.__openingItems = [1,2].map(index => ({ ...shared, id: 'i' + index, item_code: 'I' + index, item_name: '期初商品' + index, unit: index === 1 ? '箱' : '公斤', inventory_subject: index === 1 ? 'INV 库存商品' : 'OTHER 原材料', status: '启用' }))
    window.__openingWarehouses = [1,2].map(index => ({ ...shared, id: 'w' + index, warehouse_code: 'W' + index, warehouse_name: '期初仓库' + index, status: '启用' }))
    window.__openingRows = window.__openingItems.map((item,index) => ({ ...shared, id: 'r' + (index + 1), period_id: data.period.id, period: '2026-11', inventory_item_id: item.id, warehouse_id: 'w' + (index + 1), item_code: item.item_code, item_name: item.item_name, warehouse_name: '期初仓库' + (index + 1), unit: item.unit, inventory_subject: item.inventory_subject, quantity: index + 2, amount: index === 0 ? 0.29 : 0.28, status: '草稿', movement_id: null, confirmed_at: null, confirmed_by: null, created_by: '原登记人', updated_by: '原登记人' }))
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__openingCalls.push({ command, args })
      if (command === 'get_companies') return [data.company, { ...data.company, id: 'company-b', name: '隔离账套乙' }]
      if (['ensure_periods', 'get_accounting_periods'].includes(command)) return [{ ...data.period, company_id: args.companyId, status: window.__openingClosed ? 'closed' : 'open' }]
      if (command === 'get_account_codes') return ['INV','OTHER'].map(code => ({ company_id: args.companyId, code, name: code === 'INV' ? '库存商品' : '原材料', is_detail: 1, is_enabled: 1, parent_code: null, level: 1, account_type: 'asset', normal_balance: 'debit' }))
      if (command.startsWith('get_inventory_')) {
        if (window.__openingReadFail) throw new Error('模拟期初来源读取失败')
        if (window.__openingDelayRead && args.companyId === 'company-b') { window.__openingDelayRead = false; const snapshot = structuredClone(window.__openingRows).map(row => ({ ...row, company_id: 'company-b', item_name: '过期乙账套资料' })); await new Promise(resolve => setTimeout(resolve, 600)); window.__openingCompleted.push('old-read'); return snapshot }
        if (command === 'get_inventory_opening_balances') return window.__openingForeign ? window.__openingRows.map(row => ({ ...row, company_id: 'foreign' })) : args.companyId === 'company-b' ? [] : window.__openingRows
        if (command === 'get_inventory_items') return args.companyId === 'company-b' ? [] : window.__openingItems
        if (command === 'get_inventory_warehouses') return args.companyId === 'company-b' ? [] : window.__openingWarehouses
        if (command === 'get_inventory_opening_reconciliation') {
          const subjects = args.companyId === 'company-b' ? [] : ['INV','OTHER'].map(code => { const cents = window.__openingRows.filter(row => row.inventory_subject.split(' ')[0] === code).reduce((total,row) => total + Math.round(row.amount * 100), 0); const book = window.__openingBook[code]; return { account_code: code, account_name: code === 'INV' ? '库存商品' : '原材料', detail_amount: cents / 100, ledger_amount: book, difference_amount: (cents - Math.round(book * 100)) / 100 } })
          const matches = subjects.every(row => row.difference_amount === 0); const edit = !window.__openingLocked && !window.__openingClosed && !window.__openingNonbase
          return { company_id: args.companyId, period_id: args.periodId, period: '2026-11', opening_period_id: window.__openingNonbase ? 'base' : data.period.id, opening_period_label: window.__openingNonbase ? '2026-10' : '2026-11', can_edit: edit, can_finalize: edit && matches, subjects, detail_amount: subjects.reduce((n,row) => n + Math.round(row.detail_amount * 100),0) / 100, ledger_amount: subjects.reduce((n,row) => n + Math.round(row.ledger_amount * 100),0) / 100, difference_amount: subjects.reduce((n,row) => n + Math.round(row.difference_amount * 100),0) / 100, is_reconciled: matches, financial_opening_finalized: true, inventory_opening_finalized: window.__openingLocked, message: window.__openingLocked ? '期初库存已确认锁定' : window.__openingClosed ? '已结账期间不能维护期初库存' : window.__openingNonbase ? '仅启用账期 2026-10 可以维护期初库存' : matches ? '存货明细金额与财务期初余额一致，可以确认锁定' : '以下存货科目与财务期初余额不一致：INV、OTHER' }
        }
      }
      if (['save_inventory_opening_balance','delete_inventory_opening_balance','finalize_inventory_opening_balances'].includes(command)) {
        if (window.__openingWriteFail) throw new Error('模拟期初写入失败')
        if (window.__openingDelayWrite) { window.__openingDelayWrite = false; await new Promise(resolve => setTimeout(resolve, 600)); window.__openingCompleted.push('old-write') }
        if (command === 'save_inventory_opening_balance') { const input = args.input; const old = window.__openingRows.find(row => row.inventory_item_id === input.inventory_item_id && row.warehouse_id === input.warehouse_id); const item = window.__openingItems.find(row => row.id === input.inventory_item_id); const warehouse = window.__openingWarehouses.find(row => row.id === input.warehouse_id); const saved = { ...window.__openingRows[0], ...old, id: old?.id || 'r-new', inventory_item_id: item.id, warehouse_id: warehouse.id, item_code: item.item_code, item_name: item.item_name, unit: item.unit, inventory_subject: item.inventory_subject, warehouse_name: warehouse.warehouse_name, quantity: input.quantity, amount: input.amount, updated_by: '隔离验收员' }; window.__openingRows = [saved, ...window.__openingRows.filter(row => row.id !== saved.id)]; return saved }
        if (command === 'delete_inventory_opening_balance') { window.__openingRows = window.__openingRows.filter(row => row.id !== args.id); return }
        window.__openingLocked = true; window.__openingRows = window.__openingRows.map(row => ({ ...row, status: '已确认', movement_id: 'opening-movement-' + row.id, confirmed_by: '隔离验收员', confirmed_at: '2026-11-01' })); return
      }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') return { ...args.input, id: 'opening-export', operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:'2026-11-30T00:00:00Z', expires_at: null }
      window.__openingUnexpected.push(command); throw new Error('Unexpected opening IPC: ' + command)
    } }
  }, data)
  const page = await context.newPage(); page.setDefaultTimeout(8000); const errors = []; page.on('pageerror', error => errors.push(error.message))
  await page.route('**/__opening-test', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">import {injectIntoGlobalHook} from "/@react-refresh";injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;const {useAuthStore}=await import("/src/stores/authStore.ts");useAuthStore.setState({isAuthenticated:true,user:{id:"opening-actor",username:"ui-reviewer",realName:"隔离验收员",role:"admin",roleId:null,permissions:[]}});history.replaceState(null,"","/inventory/opening");await import("/src/main.tsx");</script></body></html>' }))
  await page.goto(baseUrl + '/__opening-test')
  const record = () => page.getByRole('button', { name: '查看期初库存 I1 期初商品1 期初仓库1', exact: true }).first()
  await expect(record()).toBeVisible(); await expect(page.getByText('件/单位')).toHaveCount(0)
  const flag = (key, value) => page.evaluate(([key,value]) => window[key] = value, [key,value])
  const refresh = () => page.locator('[data-operational-export-root]').getByRole('button', { name: '刷新期初库存', exact: true }).click()
  const selectCompany = id => page.evaluate(async id => { const {useCompanyStore} = await import('/src/stores/companyStore.ts'); useCompanyStore.getState().selectCompany(id) }, id)
  let scenes = 0; let xlsxDownloads = 0
  const audit = async (label, dialog = false) => {
    if (process.env.INVENTORY_OPENING_SKIP_AUDIT === '1') return
    for (const theme of ['light','dark']) { await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme); for (const width of [1440,1024,390]) {
      await page.setViewportSize({ width, height: 1000 }); await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, label + ': overflow')
      if (dialog) assert.equal(await page.getByRole('dialog').evaluate(node => node.scrollWidth > node.clientWidth + 1), false, label + ': dialog overflow')
      const result = await new AxeBuilder({ page }).include(dialog ? 'dialog[open]' : 'main main').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze(); assert.deepEqual(result.violations.map(row => ({ id: row.id, targets: row.nodes.map(node => node.target) })), [], label)
      await page.screenshot({ path: 'output/playwright/inventory-opening-' + label + '-' + theme + '-' + width + '.png', fullPage: true }); scenes++
    } }
    await page.setViewportSize({ width: 1440, height: 1000 }); await page.evaluate(() => document.documentElement.classList.remove('dark'))
  }
  const download = async (name, predicate) => { const pending = page.waitForEvent('download'); await page.getByRole('button', { name: '导出Excel', exact: true }).click(); const file = await pending; await file.saveAs('output/playwright/inventory-opening-' + name + '.xlsx'); const result = await readXlsxFile(await file.path()); const rows = Array.isArray(result[0]?.data) ? result[0].data : result; assert.ok(rows.some(predicate), name + ': numeric XLSX'); xlsxDownloads++ }
  await audit('ledger'); await download('detail', row => row.includes('I1') && row.includes(0.29) && row.includes(2))
  await record().click(); const detail = page.getByRole('dialog', { name: '期初库存详情', exact: true }); await expect(detail.getByRole('button', { name: /保存/ })).toHaveCount(0); await audit('detail', true); await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
  await page.getByRole('button', { name: '科目核对', exact: true }).click(); await expect(page.getByRole('button', { name: '确认并锁定', exact: true })).toBeDisabled(); await audit('offset-mismatch'); await download('subjects', row => row.includes('INV') && row.includes(0.01))
  await page.getByRole('button', { name: '库存明细', exact: true }).click(); await page.getByRole('button', { name: '编辑期初库存 I1 期初仓库1', exact: true }).first().click()
  const editor = page.getByRole('dialog', { name: '期初库存编辑', exact: true }); await expect(editor.getByRole('combobox', { name: '存货档案', exact: true })).toBeDisabled(); await expect(editor.getByRole('combobox', { name: '仓库', exact: true })).toBeDisabled()
  await editor.getByRole('spinbutton', { name: '期初数量', exact: true }).fill('5'); await flag('__openingWriteFail', true); await editor.getByRole('button', { name: '保存', exact: true }).click(); await expect(editor.getByRole('alert')).toContainText('模拟期初写入失败'); await expect(editor.getByRole('spinbutton', { name: '期初数量', exact: true })).toHaveValue('5'); await audit('edit-error', true)
  await flag('__openingWriteFail', false); await editor.getByRole('button', { name: '保存', exact: true }).click(); await expect(editor).toHaveCount(0)
  await page.getByRole('button', { name: '新增明细', exact: true }).click(); await editor.getByRole('combobox', { name: '存货档案', exact: true }).selectOption('i1'); await editor.getByRole('combobox', { name: '仓库', exact: true }).selectOption('w2'); await editor.getByRole('spinbutton', { name: '期初数量', exact: true }).fill('2.5'); await editor.getByRole('spinbutton', { name: '期初金额', exact: true }).fill('10'); await audit('new', true); await editor.getByRole('button', { name: '保存', exact: true }).click(); await expect(editor).toHaveCount(0)
   await page.getByRole('button', { name: '删除期初库存 I1 期初仓库2', exact: true }).first().click(); await chooseConfirmation(page); await expect(page.getByRole('button', { name: '查看期初库存 I1 期初商品1 期初仓库2', exact: true })).toHaveCount(0)
  await page.getByRole('textbox', { name: '搜索期初库存', exact: true }).fill('不存在'); await expect(page.getByText('当前范围没有期初库存明细。')).toBeVisible(); await audit('filter-empty'); await page.getByRole('textbox', { name: '搜索期初库存', exact: true }).fill('')
  await flag('__openingReadFail', true); await refresh(); await expect(page.getByRole('alert')).toContainText('模拟期初来源读取失败'); await expect(page.getByRole('button', { name: '新增明细', exact: true })).toBeDisabled(); await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled(); await audit('read-error')
  await flag('__openingReadFail', false); await flag('__openingForeign', true); await refresh(); await expect(page.getByRole('alert')).toContainText('不属于当前账套'); await flag('__openingForeign', false); await refresh(); await expect(record()).toBeVisible()
  await flag('__openingDelayRead', true); await selectCompany('company-b'); await page.waitForFunction(() => window.__openingCalls.some(row => row.command === 'get_inventory_opening_balances' && row.args.companyId === 'company-b')); await selectCompany(data.company.id); await page.waitForFunction(() => window.__openingCompleted.includes('old-read')); await expect(record()).toBeVisible(); await expect(page.getByText('过期乙账套资料')).toHaveCount(0)
  await flag('__openingDelayWrite', true); await page.getByRole('button', { name: '编辑期初库存 I1 期初仓库1', exact: true }).first().click(); await editor.getByRole('button', { name: '保存', exact: true }).click(); await selectCompany('company-b'); await expect(editor).toHaveCount(0); await selectCompany(data.company.id); await expect(record()).toBeVisible(); await page.getByRole('button', { name: '新增明细', exact: true }).click(); await page.waitForFunction(() => window.__openingCompleted.includes('old-write')); await expect(editor).toBeVisible(); await editor.getByRole('button', { name: '取消', exact: true }).click()
  await flag('__openingClosed', true); await refresh(); await expect(page.getByRole('button', { name: '新增明细', exact: true })).toBeDisabled(); await audit('closed'); await flag('__openingClosed', false); await flag('__openingNonbase', true); await refresh(); await expect(page.getByText('仅启用账期 2026-10 可以维护期初库存')).toBeVisible(); await expect(page.getByRole('button', { name: '新增明细', exact: true })).toBeDisabled(); await audit('nonbase')
  await flag('__openingNonbase', false); await flag('__openingBook', { INV: 0.29, OTHER: 0.28 }); await refresh(); await expect(page.getByRole('button', { name: '确认并锁定', exact: true })).toBeEnabled(); await page.getByRole('button', { name: '确认并锁定', exact: true }).click(); await chooseConfirmation(page); await expect(page.getByRole('button', { name: '已锁定', exact: true })).toBeDisabled(); await expect(page.getByRole('button', { name: '编辑期初库存 I1 期初仓库1', exact: true })).toHaveCount(0); await audit('locked')
  const previewContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await previewContext.addInitScript(data => {
    if (localStorage.getItem('opening-fixture-initialized')) return
    localStorage.setItem('opening-fixture-initialized', '1')
    localStorage.setItem('accounting-preview-companies-v1', JSON.stringify([data.company])); localStorage.setItem('accounting-preview-periods-v1', JSON.stringify([data.period])); localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    const shared = { companyId: data.company.id, status: '启用', createdAt: '', updatedAt: '' }
    localStorage.setItem('accounting-preview-inventory-item-data-v1', JSON.stringify([1,2].map(index => ({ ...shared, id: 'pi' + index, itemCode: 'PI' + index, itemName: '预览期初商品' + index, unit: index === 1 ? '箱' : '公斤', inventorySubject: index === 1 ? 'INV' : 'OTHER' }))))
    localStorage.setItem('accounting-preview-inventory-warehouse-data-v1', JSON.stringify([1,2].map(index => ({ ...shared, id: 'pw' + index, warehouseCode: 'PW' + index, warehouseName: '预览期初仓库' + index }))))
    localStorage.setItem('accounting-preview-account-code-data-v1', JSON.stringify(['INV','OTHER'].map(code => ({ company_id: data.company.id, code, name: code, has_quantity: 0, has_auxiliary: 0, is_detail: 1, is_enabled: 1, parent_code: null, level: 1, normal_balance: 'debit', account_type: 'asset' }))))
    localStorage.setItem('accounting-preview-initial-balances-v2', JSON.stringify(['INV','OTHER'].map(code => ({ companyId: data.company.id, period: '2026-11', accountCode: code, openingDebit: code === 'INV' ? 0.29 : 0.28, openingCredit: 0 }))))
    localStorage.setItem('accounting-preview-initial-balance-finalizations-v1', JSON.stringify([{ companyId: data.company.id, period: '2026-11', finalizedAt: '2026-11-01' }]))
    localStorage.setItem('accounting-preview-inventory-opening-data-v1', JSON.stringify([{ ...shared, id: 'pr1', periodId: data.period.id, period: '2026-11', inventoryItemId: 'pi1', warehouseId: 'pw1', itemCode: 'PI1', itemName: '预览期初商品1', warehouseName: '预览期初仓库1', unit: '箱', inventorySubject: 'INV', quantity: 2, amount: 0.29, status: '草稿', movementId: null, confirmedAt: null, confirmedBy: null, createdBy: '原期初登记人', extra: '保留期初元数据' }]))
  }, data)
  const preview = await previewContext.newPage(); preview.setDefaultTimeout(8000); preview.on('pageerror', error => errors.push(error.message))
  await preview.goto(baseUrl + '/inventory/opening'); await preview.getByRole('button', { name: '编辑期初库存 PI1 预览期初仓库1', exact: true }).first().click()
  const previewEditor = preview.getByRole('dialog', { name: '期初库存编辑', exact: true }); await previewEditor.getByRole('spinbutton', { name: '期初数量', exact: true }).fill('5'); await previewEditor.getByRole('button', { name: '保存', exact: true }).click(); await expect(previewEditor).toHaveCount(0)
  await preview.getByRole('button', { name: '新增明细', exact: true }).click(); await previewEditor.getByRole('combobox', { name: '存货档案', exact: true }).selectOption('pi2'); await previewEditor.getByRole('combobox', { name: '仓库', exact: true }).selectOption('pw2'); await previewEditor.getByRole('spinbutton', { name: '期初数量', exact: true }).fill('3'); await previewEditor.getByRole('spinbutton', { name: '期初金额', exact: true }).fill('0.28'); await previewEditor.getByRole('button', { name: '保存', exact: true }).click(); await expect(previewEditor).toHaveCount(0)
  await expect(preview.getByRole('button', { name: '确认并锁定', exact: true })).toBeEnabled()
  const openingKeys = ['accounting-preview-inventory-opening-data-v1', 'accounting-preview-inventory-movement-data-v1', 'accounting-preview-inventory-opening-finalizations-v1']
  const before = await preview.evaluate(keys => keys.map(key => localStorage.getItem(key)), openingKeys)
  await preview.evaluate(() => { const set = Storage.prototype.setItem; let failed = false; window.__restoreOpeningStorage = () => Storage.prototype.setItem = set; Storage.prototype.setItem = function(key,value) { if (!failed && key === 'accounting-preview-inventory-movement-data-v1') { failed = true; throw new Error('模拟期初存储失败') } return set.call(this,key,value) } })
  await preview.getByRole('button', { name: '确认并锁定', exact: true }).click(); await chooseConfirmation(preview); await expect(preview.getByRole('status').filter({ hasText: '模拟期初存储失败' })).toBeVisible(); assert.deepEqual(await preview.evaluate(keys => keys.map(key => localStorage.getItem(key)), openingKeys), before)
  await preview.evaluate(() => window.__restoreOpeningStorage()); await preview.getByRole('button', { name: '确认并锁定', exact: true }).click(); await chooseConfirmation(preview); await expect(preview.getByRole('button', { name: '已锁定', exact: true })).toBeDisabled()
  await preview.reload(); await expect(preview.getByRole('button', { name: '已锁定', exact: true })).toBeDisabled()
  const persisted = await preview.evaluate(keys => keys.map(key => JSON.parse(localStorage.getItem(key))), openingKeys)
  assert.equal(persisted[0].length, 2); assert.equal(persisted[0].find(row => row.id === 'pr1').extra, '保留期初元数据'); assert.equal(persisted[0].find(row => row.id === 'pr1').createdBy, '原期初登记人'); assert.equal(persisted[1].length, 2); assert.ok(persisted[1].every(row => row.movementDate === '2026-11-01' && row.status === '已核验')); assert.equal(persisted[2].length, 1)
  await preview.evaluate(() => localStorage.setItem('accounting-preview-inventory-opening-data-v1', '{bad')); await preview.locator('[data-operational-export-root]').getByRole('button', { name: '刷新期初库存', exact: true }).click(); await expect(preview.getByRole('alert')).toBeVisible(); await expect(preview.getByRole('button', { name: '新增明细', exact: true })).toBeDisabled(); await expect(preview.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled(); await previewContext.close()
  assert.deepEqual(await page.evaluate(() => window.__openingUnexpected), []); assert.deepEqual(errors, []); assert.equal(await page.evaluate(() => window.__openingCalls.some(row => /voucher/.test(row.command))), false)
  console.log(JSON.stringify({ scenes, xlsxDownloads, sourceIsolation: true, readOnlyDetails: true, writeFailureRetention: true, lockGuards: true, realDatabaseWrites: false, unexpectedCommands: [], pageErrors: [] }, null, 2))
  await context.close()
} finally { await browser.close(); if (server) await stopProcessTree(server) }
