import { chooseConfirmation } from './confirm-dialog.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'

const baseUrl = process.env.TRANSFER_TEST_URL || 'http://127.0.0.1:1435'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl)
  server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch { /* Starting. */ }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  if (!ready) { await stopProcessTree(server); throw new Error('Transfer test server did not start') }
}
const browser = await chromium.launch({ headless: true })
fs.mkdirSync('output/playwright', { recursive: true })
try {
  const data = accountingLayoutData()
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await context.addInitScript(data => {
    sessionStorage.setItem('auth_token', crypto.randomUUID())
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    window.__transferCalls = []; window.__transferUnexpected = []; window.__transferCompleted = []
    const rows = args => [1, 2].map(index => ({ id: 'transfer' + index, company_id: window.__transferForeign ? 'foreign' : args.companyId, period: args.period, transfer_date: args.period + '-12', from_account: '同名账户', to_account: '同名账户', from_account_id: index === 2 ? null : 'a0', to_account_id: index === 2 ? null : 'a1', fee_subject_code: index === 2 ? null : 'FEE', amount: window.__transferBadMoney ? null : 0.29, fee: 0.01, serial_no: 'ZZ' + index, voucher_id: window.__transferLinked ? 'linked-voucher' : null, voucher_number: window.__transferLinked ? '记1' : null, status: '待确认', created_at: '', updated_at: '' }))
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__transferCalls.push({ command, args })
      if (command === 'get_trial_balance') return { items: [], total_opening_debit: 0, total_opening_credit: 0, total_period_debit: 0, total_period_credit: 0, total_cumulative_debit: 0, total_cumulative_credit: 0, total_closing_debit: 0, total_closing_credit: 0, is_balanced: true }
      if (command === 'get_companies') return [data.company, { ...data.company, id: 'company-b', name: '其他模拟账套' }]
      if (['ensure_periods', 'get_accounting_periods'].includes(command)) return [{ ...data.period, id: 'transfer-october', company_id: args.companyId, period_month: 10, start_date: '2026-10-01', end_date: '2026-10-31', status: 'closed' }, { ...data.period, company_id: args.companyId }]
      if (command === 'get_company_accounts') {
        if (window.__transferAccountFail) throw new Error('模拟账户读取失败')
        return ['FROM', 'TO'].map((code, index) => ({ id: 'a' + index, company_id: args.companyId, account_name: window.__transferRenamed && index === 0 ? '已改名的账户' : '同名账户', account_type: '银行账户', account_number: 'TEST-' + index, subject_code: code, bank_name: '模拟银行', opening_balance: 0, status: '启用', attachment_note: null, created_at: '', updated_at: '' }))
      }
      if (command === 'get_account_codes') return ['FROM', 'TO', 'FEE'].map(code => ({ company_id: args.companyId, code, name: code + '明细', account_type: code === 'FEE' ? 'expense' : 'asset', normal_balance: 'debit', parent_code: null, level: 1, is_detail: 1, is_enabled: 1, has_auxiliary: 0, auxiliary_type: null }))
      if (command === 'get_voucher_words') return [{ id: 'word', company_id: args.companyId, word_code: '记', word_name: '记', is_default: 1, is_enabled: 1 }]
      if (['get_all_auxiliary_items', 'get_currencies', 'get_common_digests', 'get_voucher_template_types', 'get_business_tags', 'get_account_auxiliary_links', 'get_local_file_records'].includes(command)) return []
      if (command === 'get_account_auxiliary_setup') return null
      if (command === 'get_next_voucher_number') return '记字第001号'
      if (command === 'get_account_transfers') {
        if (window.__transferReadFail) throw new Error('模拟转账读取失败')
        if (args.period === '2026-10' && window.__transferDelayOld) { await new Promise(resolve => setTimeout(resolve, 500)); window.__transferCompleted.push('old-read') }
        return rows(args)
      }
      if (['create_account_transfer', 'update_account_transfer'].includes(command)) {
        if (window.__transferHoldWrite) await new Promise(resolve => window.__releaseTransferWrite = resolve)
        if (window.__transferWriteFail) throw new Error('模拟保存失败')
        window.__transferCompleted.push('write')
        return { ...args.input, id: args.input.id || 'created', period: '2026-11', voucher_id: null, voucher_number: null, status: '待确认', created_at: '', updated_at: '' }
      }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') return { ...args.input, id: 'transfer-export', operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at: '2026-11-30T00:00:00Z', expires_at: null }
      window.__transferUnexpected.push(command); throw new Error('Unexpected transfer IPC: ' + command)
    } }
  }, data)
  const page = await context.newPage(); page.setDefaultTimeout(8000)
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  await page.route('**/__transfer-test', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
    import {injectIntoGlobalHook} from '/@react-refresh'; injectIntoGlobalHook(window); window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type;
    const {useAuthStore}=await import('/src/stores/authStore.ts'); useAuthStore.setState({isAuthenticated:true,user:{id:'transfer-actor',username:'ui-reviewer',realName:'隔离验收员',role:'admin',roleId:null,permissions:[]}});
    history.replaceState(null,'','/transfers'); await import('/src/main.tsx');
  </script></body></html>` }))
  await page.goto(baseUrl + '/__transfer-test')
  await expect(page.getByText('ZZ1', { exact: true }).first()).toBeVisible()
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' })
  const setPeriod = id => page.evaluate(async id => { const { usePeriodStore } = await import('/src/stores/periodStore.ts'); usePeriodStore.setState({ currentPeriodId: id }) }, id)
  const navigate = path => page.evaluate(path => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')) }, path)
  const edit = () => page.getByRole('button', { name: '编辑转账 ZZ1', exact: true }).first()
  const editor = () => page.getByRole('dialog', { name: '账户转账编辑', exact: true })
  const refresh = () => page.getByRole('button', { name: '刷新', exact: true }).click()
  let scenes = 0
  const audit = async (label, dialog = false) => {
    if (process.env.TRANSFER_SKIP_AUDIT === '1') return
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
      for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: 1000 })
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, label + ': page overflow')
        if (dialog) assert.equal(await page.getByRole('dialog').evaluate(node => node.scrollWidth > node.clientWidth + 1), false, label + ': dialog overflow')
        const result = await new AxeBuilder({ page }).include(dialog ? 'dialog[open]' : 'main main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
        assert.deepEqual(result.violations.map(row => ({ id: row.id, targets: row.nodes.map(node => node.target) })), [], label + ': accessibility')
        await page.screenshot({ path: `output/playwright/transfers-${label}-${theme}-${width}.png`, fullPage: true }); scenes++
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 }); await page.evaluate(() => document.documentElement.classList.remove('dark'))
  }
  await expect(page.getByRole('link', { name: '账户档案', exact: true })).toHaveAttribute('href', '/settings/accounts')
  await audit('ledger')
  const downloadEvent = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出Excel', exact: true }).click()
  const download = await downloadEvent; await download.saveAs('output/playwright/transfers.xlsx')
  const parsed = await readXlsxFile(await download.path()); const exported = Array.isArray(parsed[0]?.data) ? parsed[0].data : parsed
  assert.ok(exported.some(row => row.includes('ZZ1') && row.includes('a0') && row.includes('a1') && row.includes(0.29) && row.includes(0.01) && row.includes(0.3)))
  assert.ok(exported.some(row => row.includes('ZZ2') && row.includes('未关联')))
  await page.getByRole('button', { name: '查看转账 ZZ1', exact: true }).first().click()
  const detail = page.getByRole('dialog', { name: '资金调拨详情', exact: true })
  await expect(detail).toBeVisible(); await expect(detail.getByRole('button', { name: /保存/ })).toHaveCount(0)
  await expect(detail.getByText('0.30', { exact: true })).toBeVisible()
  await audit('detail', true)
  await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
  await edit().click()
  await expect(editor().getByLabel('转出账户', { exact: true })).toHaveValue('a0')
  await expect(editor().getByLabel('转入账户', { exact: true })).toHaveValue('a1')
  await editor().getByLabel('手续费', { exact: true }).fill('0.02')
  await editor().getByRole('combobox', { name: '手续费明细科目', exact: true }).fill('FEE')
  await page.getByRole('option', { name: /FEE.*FEE明细/ }).click()
  await page.evaluate(() => window.__transferWriteFail = true)
  await editor().getByRole('button', { name: '保存转账', exact: true }).click()
  await expect(editor().getByRole('alert')).toContainText('模拟保存失败')
  await expect(editor().getByRole('alert')).not.toContainText('Error:')
  await expect(editor().getByLabel('手续费', { exact: true })).toHaveValue('0.02')
  await audit('edit-failed', true)
  const payload = await page.evaluate(() => window.__transferCalls.filter(row => row.command === 'update_account_transfer').at(-1).args.input)
  assert.equal(payload.from_account_id, 'a0'); assert.equal(payload.to_account_id, 'a1'); assert.equal(payload.fee_subject_code, 'FEE'); assert.equal(payload.fee, 0.02)
  await page.evaluate(() => window.__transferWriteFail = false)
  await editor().getByRole('button', { name: '保存转账', exact: true }).click(); await expect(editor()).toHaveCount(0)
  await page.getByRole('button', { name: '编辑转账 ZZ2', exact: true }).first().click()
  await expect(editor().getByLabel('转出账户', { exact: true })).toHaveValue('')
  await expect(editor().getByLabel('转入账户', { exact: true })).toHaveValue('')
  await editor().getByLabel('搜索转出账户', { exact: true }).fill('FROM')
  await expect(editor().getByLabel('转出账户', { exact: true }).getByRole('option', { name: /TO/ })).toHaveCount(0)
  await editor().getByLabel('转出账户', { exact: true }).selectOption('a0')
  await editor().getByLabel('转入账户', { exact: true }).selectOption('a1')
  await editor().getByRole('combobox', { name: '手续费明细科目', exact: true }).fill('FEE')
  await editor().getByRole('combobox', { name: '手续费明细科目', exact: true }).press('Enter')
  await audit('legacy-editor', true)
  await editor().getByLabel('转账日期', { exact: true }).fill('2026-12-01')
  const before = await page.evaluate(() => window.__transferCalls.filter(row => row.command === 'update_account_transfer').length)
  await editor().getByRole('button', { name: '保存转账', exact: true }).click()
  await expect(editor().getByRole('alert')).toContainText('当前账期')
  assert.equal(await page.evaluate(() => window.__transferCalls.filter(row => row.command === 'update_account_transfer').length), before)
   await editor().getByRole('button', { name: '取消', exact: true }).click(); await chooseConfirmation(page);
  await page.getByRole('button', { name: '登记转账', exact: true }).click()
  await editor().getByLabel('银行流水编号', { exact: true }).fill('ZZ-NEW')
  await editor().getByLabel('转出账户', { exact: true }).selectOption('a0')
  await editor().getByLabel('转入账户', { exact: true }).selectOption('a0')
  await editor().getByLabel('转账金额', { exact: true }).fill('0.29')
  await editor().getByLabel('手续费', { exact: true }).fill('0.01')
  await editor().getByRole('button', { name: '保存转账', exact: true }).click()
  await expect(editor().getByRole('alert')).toContainText('账户必须不同')
  await editor().getByLabel('转入账户', { exact: true }).selectOption('a1')
  await editor().getByRole('button', { name: '保存转账', exact: true }).click()
  await expect(editor().getByRole('alert')).toContainText('手续费明细科目')
  await editor().getByRole('combobox', { name: '手续费明细科目', exact: true }).fill('FEE')
  await editor().getByRole('combobox', { name: '手续费明细科目', exact: true }).press('Enter')
  await page.evaluate(() => window.__transferWriteFail = true)
  await editor().getByRole('button', { name: '保存转账', exact: true }).click()
  await expect(editor().getByRole('alert')).toContainText('模拟保存失败')
  await audit('create-failed', true)
  const created = await page.evaluate(() => window.__transferCalls.filter(row => row.command === 'create_account_transfer').at(-1).args.input)
  assert.equal(created.from_account_id, 'a0'); assert.equal(created.to_account_id, 'a1'); assert.equal(created.amount, 0.29); assert.equal(created.fee_subject_code, 'FEE')
  await page.evaluate(() => window.__transferWriteFail = false)
  await editor().getByRole('button', { name: '保存转账', exact: true }).click(); await expect(editor()).toHaveCount(0)
  for (const [flag, message] of [['__transferAccountFail', '模拟账户读取失败'], ['__transferReadFail', '模拟转账读取失败'], ['__transferBadMoney', '金额'], ['__transferForeign', '不属于当前账套']]) {
    await page.evaluate(flag => window[flag] = true, flag); await refresh()
    await expect(page.getByRole('alert')).toContainText(message)
    await expect(edit()).toHaveCount(0)
    await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: '登记转账', exact: true })).toBeDisabled()
    if (flag === '__transferAccountFail') await audit('read-failed')
    await page.evaluate(flag => window[flag] = false, flag); await refresh(); await expect(edit()).toBeEnabled()
  }
  await setPeriod('transfer-october'); await expect(edit()).toBeDisabled()
  await expect(page.getByRole('button', { name: '登记转账', exact: true })).toBeDisabled()
  await audit('closed-period')
  await setPeriod(data.period.id); await expect(edit()).toBeEnabled()
  await page.evaluate(() => window.__transferLinked = true); await refresh()
  await expect(edit()).toBeDisabled(); await expect(page.getByRole('link', { name: '查看凭证', exact: true }).first()).toHaveAttribute('href', '/vouchers/detail/linked-voucher')
  await audit('linked')
  await page.evaluate(() => window.__transferLinked = false); await refresh(); await expect(edit()).toBeEnabled()
  await page.evaluate(() => window.__transferRenamed = true); await refresh(); await expect(edit()).toBeEnabled()
  await expect(page.getByRole('button', { name: '生成凭证', exact: true }).first()).toBeDisabled()
  await page.getByRole('button', { name: '查看转账 ZZ1', exact: true }).first().click()
  await expect(detail).toContainText('账户档案名称已变更')
  await detail.getByRole('button', { name: '关闭窗口', exact: true }).click()
  await edit().click()
  await expect(editor().getByLabel('转出账户', { exact: true }).getByRole('option', { name: /已改名的账户/ })).toHaveCount(1)
  await editor().getByRole('button', { name: '取消', exact: true }).click()
  await page.evaluate(() => window.__transferRenamed = false); await refresh(); await expect(edit()).toBeEnabled()
  const oldCount = await page.evaluate(() => window.__transferCompleted.filter(row => row === 'old-read').length)
  await page.evaluate(() => window.__transferDelayOld = true); await setPeriod('transfer-october')
  await page.waitForFunction(() => window.__transferCalls.at(-1)?.command === 'get_account_transfers' && window.__transferCalls.at(-1)?.args.period === '2026-10')
  await setPeriod(data.period.id); await expect(edit()).toBeEnabled()
  await page.waitForFunction(count => window.__transferCompleted.filter(row => row === 'old-read').length > count, oldCount)
  await expect(page.getByRole('button', { name: '查看转账 ZZ1', exact: true }).first().locator('..')).toContainText('2026-11-12')
  await page.evaluate(() => window.__transferDelayOld = false)
  await edit().click(); await page.evaluate(() => { window.__transferHoldWrite = true; window.__releaseTransferWrite = null })
  await editor().getByRole('button', { name: '保存转账', exact: true }).click()
  await page.waitForFunction(() => typeof window.__releaseTransferWrite === 'function')
  await setPeriod('transfer-october'); await expect(edit()).toBeDisabled(); await setPeriod(data.period.id); await expect(edit()).toBeEnabled()
  await edit().click(); await editor().getByLabel('银行流水编号', { exact: true }).fill('新表单不被关闭')
  const completedWrites = await page.evaluate(() => window.__transferCompleted.filter(row => row === 'write').length)
  await page.evaluate(() => { window.__transferHoldWrite = false; window.__releaseTransferWrite() })
  await page.waitForFunction(count => window.__transferCompleted.filter(row => row === 'write').length > count, completedWrites)
  await expect(editor().getByLabel('银行流水编号', { exact: true })).toHaveValue('新表单不被关闭')
   await editor().getByRole('button', { name: '取消', exact: true }).click(); await chooseConfirmation(page);
  await page.getByRole('button', { name: '生成凭证', exact: true }).first().click()
  const voucher = page.getByRole('table', { name: '凭证分录', exact: true })
  await expect(voucher.getByLabel('分录 1 会计科目', { exact: true })).toHaveValue('TO · TO明细')
  await expect(voucher.getByLabel('分录 2 会计科目', { exact: true })).toHaveValue('FEE · FEE明细')
  await expect(voucher.getByLabel('分录 3 会计科目', { exact: true })).toHaveValue('FROM · FROM明细')
  assert.equal(Number(await voucher.getByLabel('分录 3 贷方金额', { exact: true }).inputValue()), 0.3)
  await navigate('/transfers')
  await expect(edit()).toBeEnabled()
  assert.deepEqual(errors, [])
  assert.deepEqual(await page.evaluate(() => window.__transferUnexpected), [])
  // Exercise the real browser-preview persistence path separately from native IPC fixtures.
  const previewContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await previewContext.addInitScript(data => {
    localStorage.setItem('accounting-preview-companies-v1', JSON.stringify([data.company]))
    localStorage.setItem('accounting-preview-periods-v1', JSON.stringify([data.period]))
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    localStorage.setItem('accounting-preview-account-code-data-v1', JSON.stringify(['FROM', 'TO', 'FEE'].map(code => ({ code, company_id: data.company.id, name: code + '明细', account_type: code === 'FEE' ? 'expense' : 'asset', normal_balance: 'debit', level: 1, parent_code: null, is_detail: 1, is_enabled: 1, has_auxiliary: 0, has_quantity: 0 }))))
    localStorage.setItem('accounting-preview-company-accounts-v2', JSON.stringify(['FROM', 'TO'].map((code, index) => ({ id: 'a' + index, company_id: data.company.id, account_name: '同名账户', account_type: '银行账户', account_number: 'TEST-' + index, bank_name: '模拟银行', subject_code: code, status: '启用', opening_balance: 0, attachment_note: null, created_at: '', updated_at: '' }))))
  }, data)
  const preview = await previewContext.newPage(); preview.setDefaultTimeout(8000)
  preview.on('pageerror', error => errors.push(error.message))
  await preview.goto(baseUrl + '/transfers')
  await preview.getByRole('button', { name: '登记转账', exact: true }).click()
  const previewEditor = preview.getByRole('dialog', { name: '账户转账编辑', exact: true })
  await previewEditor.getByLabel('银行流水编号', { exact: true }).fill('PREVIEW-TRANSFER')
  await previewEditor.getByLabel('转出账户', { exact: true }).selectOption('a0')
  await previewEditor.getByLabel('转入账户', { exact: true }).selectOption('a1')
  await previewEditor.getByLabel('转账金额', { exact: true }).fill('0.29')
  await previewEditor.getByLabel('手续费', { exact: true }).fill('0.01')
  await previewEditor.getByRole('combobox', { name: '手续费明细科目', exact: true }).fill('FEE')
  await previewEditor.getByRole('combobox', { name: '手续费明细科目', exact: true }).press('Enter')
  await previewEditor.getByRole('button', { name: '保存转账', exact: true }).click(); await expect(previewEditor).toHaveCount(0)
  const persisted = await preview.evaluate(() => JSON.parse(localStorage.getItem('accounting-preview-account-transfer-data-v1'))[0])
  assert.equal(persisted.fromAccountId, 'a0'); assert.equal(persisted.toAccountId, 'a1'); assert.equal(persisted.feeSubjectCode, 'FEE')
  await preview.getByRole('button', { name: '生成凭证', exact: true }).first().click()
  const previewVoucher = preview.getByRole('table', { name: '凭证分录', exact: true })
  await expect(previewVoucher.getByLabel('分录 1 会计科目', { exact: true })).toHaveValue('TO · TO明细')
  await expect(previewVoucher.getByLabel('分录 2 会计科目', { exact: true })).toHaveValue('FEE · FEE明细')
  await expect(previewVoucher.getByLabel('分录 3 会计科目', { exact: true })).toHaveValue('FROM · FROM明细')
  assert.equal(Number(await previewVoucher.getByLabel('分录 3 贷方金额', { exact: true }).inputValue()), 0.3)
  await previewContext.close()
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ result: 'passed', scenes, xlsxDownloads: 1, browserPreview: 'passed', scope: 'isolated IPC and disposable browser storage' }))
} finally { await browser.close(); if (server) await stopProcessTree(server) }
