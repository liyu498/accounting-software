import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium } from 'playwright'
import { expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'

const baseUrl = process.env.BANK_ACCOUNTS_TEST_URL || 'http://127.0.0.1:1433'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl)
  server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch { /* Starting. */ }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  if (!ready) { await stopProcessTree(server); throw new Error('Bank account server did not start') }
}
const browser = await chromium.launch({ headless: true })
fs.mkdirSync('output/playwright', { recursive: true })
try {
  const data = accountingLayoutData()
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await context.addInitScript(data => {
    sessionStorage.setItem('auth_token', crypto.randomUUID())
    localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    window.__accountCalls = []; window.__accountUnexpected = []
    const subjects = companyId => [
      { company_id: companyId, code: '1002', name: '银行存款', account_type: 'asset', normal_balance: 'debit', level: 1, parent_code: null, is_detail: 1, is_enabled: 1 },
      ...['A', 'B', 'C', 'OFF'].map(code => ({ company_id: companyId, code: 'BANK-' + code, name: '银行' + code + '明细', account_type: 'asset', normal_balance: 'debit', level: 2, parent_code: '1002', is_detail: 1, is_enabled: code === 'OFF' ? 0 : 1 })),
    ]
    const accounts = companyId => ['A', 'B', 'legacy'].map((code, index) => ({ id: 'account-' + code, company_id: companyId, account_name: index < 2 ? '同名基本户' : '历史未关联户', account_type: '银行账户', bank_name: '模拟银行', account_number: '000000000000' + (index + 1), subject_code: code === 'legacy' ? '1002 银行存款' : 'BANK-' + code, opening_balance: index ? 0 : -0.29, status: '启用', attachment_note: null, created_at: '', updated_at: '' }))
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__accountCalls.push({ command, args })
      if (command === 'get_companies') return [data.company, { ...data.company, id: 'company-b', name: '另一个模拟账套' }]
      if (command === 'ensure_periods' || command === 'get_accounting_periods') return [{ ...data.period, company_id: args.companyId }]
      if (command === 'get_account_codes') { if (window.__accountSubjectFail) throw new Error('模拟科目读取失败'); return subjects(args.companyId) }
      if (command === 'get_company_accounts') { if (window.__accountReadFail) throw new Error('模拟账户读取失败'); return accounts(window.__accountForeign ? 'foreign' : args.companyId) }
      if (['create_company_account', 'update_company_account'].includes(command)) {
        if (window.__accountWriteDelay) await new Promise(resolve => setTimeout(resolve, 600))
        if (window.__accountWriteFail) throw new Error('模拟账户保存失败')
        return { ...args.input, id: args.id || 'created-account', created_at: '', updated_at: '' }
      }
      if (command === 'get_bank_transactions') return [{ id: 'bank1', company_id: args.companyId, period: args.period, company_account_id: null, account_name: '同名基本户', serial_no: 'LEGACY-BANK', transaction_date: args.period + '-10', counterparty: '模拟客户', summary: '收入流水', income_amount: 0.29, expense_amount: 0, balance: null, receipt_status: '待上传', voucher_id: null, voucher_number: null, match_result: null, status: '待处理', created_at: '', updated_at: '' }]
      if (command === 'get_external_bank_sync_items') return []
      if (['create_bank_transaction', 'update_bank_transaction'].includes(command)) { if (window.__accountWriteFail) throw new Error('模拟流水保存失败'); return { ...args.input, id: args.input.id || 'created-bank', voucher_id: null, voucher_number: null, match_result: null, status: '待处理', created_at: '', updated_at: '' } }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if (command === 'create_export_job') return { ...args.input, id: 'account-export', operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:'2026-11-30T00:00:00Z', expires_at: null }
      window.__accountUnexpected.push(command); throw new Error('Unexpected bank account IPC: ' + command)
    } }
  }, data)
  const page = await context.newPage(); page.setDefaultTimeout(8000)
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  await page.route('**/__bank-account-test', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
    import {injectIntoGlobalHook} from '/@react-refresh'; injectIntoGlobalHook(window); window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type;
    const {useAuthStore}=await import('/src/stores/authStore.ts'); useAuthStore.setState({isAuthenticated:true,user:{id:'account-actor',username:'ui-reviewer',realName:'隔离验收员',role:'admin',roleId:null,permissions:[]}});
    history.replaceState(null,'','/settings/accounts'); await import('/src/main.tsx');
  </script></body></html>` }))
  await page.goto(baseUrl + '/__bank-account-test')
  await expect(page.getByRole('heading', { name: '账户登记', exact: true })).toBeVisible()
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' })
  const navigate = path => page.evaluate(path => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')) }, path)
  let scenes = 0
  const audit = async (label, dialog = false) => {
    if (process.env.BANK_ACCOUNTS_SKIP_AUDIT === '1') return
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
      for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: 1000 })
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, label + ': page overflow')
        if (dialog) assert.equal(await page.getByRole('dialog').evaluate(node => node.scrollWidth > node.clientWidth + 1), false, label + ': dialog overflow')
        const result = await new AxeBuilder({ page }).include(dialog ? 'dialog[open]' : 'main main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
        assert.deepEqual(result.violations.map(row => ({ id: row.id, targets: row.nodes.map(node => node.target) })), [], label + ': accessibility')
        await page.screenshot({ path: `output/playwright/accounts-${label}-${theme}-${width}.png`, fullPage: true }); scenes++
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 }); await page.evaluate(() => document.documentElement.classList.remove('dark'))
  }
  await expect(page.getByText('历史未关联户', { exact: true }).first()).toBeVisible()
  await audit('ledger')
  const downloadEvent = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出Excel', exact: true }).click()
  const download = await downloadEvent
  await download.saveAs('output/playwright/accounts-ledger.xlsx')
  const parsed = await readXlsxFile(await download.path())
  const exported = Array.isArray(parsed[0]?.data) ? parsed[0].data : parsed
  assert.ok(exported.flat().includes(-0.29), 'registered amounts remain numeric in Excel')
  assert.ok(!exported.flat().includes('0000000000001'), 'list exports must retain account-number masking')
  await page.getByRole('button', { name: '新增账户', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '新增账户档案', exact: true })
  const picker = editor.getByRole('combobox', { name: '默认会计科目', exact: true })
  await expect(picker).toHaveValue('')
  await picker.fill('银行C')
  await expect(page.getByRole('option', { name: /BANK-C/ })).toBeVisible()
  await expect(page.getByRole('option', { name: /BANK-OFF|1002/ })).toHaveCount(0)
  await audit('subject-search', true)
  // Mouse selection must work inside a native top-layer dialog, not behind its backdrop.
  await page.getByRole('option', { name: /BANK-C/ }).click()
  await expect(picker).toHaveValue('BANK-C · 银行C明细')
  await editor.getByLabel('账户名称', { exact: true }).fill('新银行户')
  await editor.getByLabel('账户号码', { exact: true }).fill('999999')
  await picker.fill('不存在科目')
  const priorWrites = await page.evaluate(() => window.__accountCalls.filter(row => row.command === 'create_company_account').length)
  await editor.getByRole('button', { name: '保存账户', exact: true }).click()
  assert.equal(await page.evaluate(() => window.__accountCalls.filter(row => row.command === 'create_company_account').length), priorWrites)
  await picker.press('Escape')
  await expect(picker).toHaveValue('BANK-C · 银行C明细')
  await page.evaluate(() => window.__accountWriteFail = true)
  await editor.getByRole('button', { name: '保存账户', exact: true }).click()
  await expect(editor.getByRole('alert')).toContainText('模拟账户保存失败')
  await expect(picker).toHaveValue('BANK-C · 银行C明细')
  await audit('save-failed', true)
  await page.evaluate(() => window.__accountWriteFail = false)
  await editor.getByRole('button', { name: '保存账户', exact: true }).click()
  await expect(editor).toHaveCount(0)
  const saved = await page.evaluate(() => window.__accountCalls.filter(row => row.command === 'create_company_account').at(-1).args.input)
  assert.equal(saved.subject_code, 'BANK-C'); assert.equal(saved.company_id, data.company.id)
  await page.getByRole('group', { name: '0001账户操作' }).first().getByRole('button', { name: '查看账户', exact: true }).click()
  const accountDetail = page.getByRole('dialog', { name: '账户档案详情' })
  await expect(accountDetail.getByText('-0.29', { exact: true })).toBeVisible()
  await expect(accountDetail.getByRole('button', { name: /保存/ })).toHaveCount(0)
  await audit('readonly-detail', true)
  await accountDetail.getByRole('button', { name: '关闭窗口' }).click()
  await page.getByRole('group', { name: '0003账户操作' }).first().getByRole('button', { name: '编辑账户', exact: true }).click()
  const legacyEditor = page.getByRole('dialog', { name: '编辑账户档案' })
  await expect(legacyEditor.getByRole('combobox', { name: '默认会计科目', exact: true })).toHaveValue('')
  await expect(legacyEditor.getByText('原登记科目：1002 银行存款')).toBeVisible()
  await audit('legacy-unmapped', true)
  await legacyEditor.getByRole('button', { name: '取消', exact: true }).click()
  for (const flag of ['__accountReadFail', '__accountForeign', '__accountSubjectFail']) {
    await page.evaluate(flag => window[flag] = true, flag)
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page.getByText('历史未关联户', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '新增账户', exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: '导出Excel', exact: true })).toBeDisabled()
    if (flag === '__accountSubjectFail') await audit('read-failed')
    await page.evaluate(flag => window[flag] = false, flag)
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await expect(page.getByText('历史未关联户', { exact: true }).first()).toBeVisible()
  }
  await navigate('/bank')
  await expect(page.getByRole('button', { name: '查看流水 LEGACY-BANK' }).first()).toBeVisible()
  await page.getByRole('group', { name: 'LEGACY-BANK操作' }).first().getByRole('button', { name: '编辑', exact: true }).click()
  const bankEditor = page.getByRole('dialog', { name: '银行流水编辑', exact: true })
  const bankPicker = bankEditor.getByLabel('银行账户', { exact: true })
  await expect(bankPicker).toHaveValue('')
  await expect(bankEditor.getByText(/原账户.*同名基本户/)).toBeVisible()
  await bankPicker.selectOption('account-B')
  await audit('bank-account-selection', true)
  await bankEditor.getByRole('button', { name: '保存修改', exact: true }).click()
  await expect(bankEditor).toHaveCount(0)
  const bankSaved = await page.evaluate(() => window.__accountCalls.filter(row => row.command === 'update_bank_transaction').at(-1).args.input)
  assert.equal(bankSaved.company_account_id, 'account-B'); assert.equal(bankSaved.account_name, '同名基本户')
  assert.equal(bankSaved.income_amount, 0.29); assert.equal(bankSaved.expense_amount, 0)
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    const headingHeight = await page.getByRole('heading', { name: '银行流水', exact: true }).evaluate(node => node.getBoundingClientRect().height)
    assert.ok(headingHeight <= 26, `bank heading wraps awkwardly at ${width}: ${headingHeight}`)
  }
  assert.deepEqual(await page.evaluate(() => window.__accountUnexpected), [])
  assert.deepEqual(errors, [])
  console.log(`Bank account identity and subject selection passed: ${scenes} light/dark geometry and AA scenes, 1 actual XLSX readback; isolated IPC only.`)
} finally { await browser.close(); if (server) await stopProcessTree(server) }
