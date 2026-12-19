import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import AxeBuilder from '@axe-core/playwright'
import { expect } from '@playwright/test'
import { chromium } from 'playwright'
import { readSheet } from 'read-excel-file/node'
import writeXlsxFile from 'write-excel-file/node'
import { p2bReviewData } from '../tests/fixtures/p2b-review-data.mjs'
import { chooseConfirmation } from './confirm-dialog.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'

const origin = 'http://127.0.0.1:1614'
const output = 'output/playwright/p5a-review'
const viewport = { width: 1440, height: 900 }
const shots = [], audits = [], observations = [], errors = [], external = []
const { company, period, previous, storage, invoices } = p2bReviewData()
const makeAccount = (id, account_name, account_number, subject_code) => ({
  id, company_id: company.id, account_name, account_number, subject_code, status: '启用',
  account_type: '银行账户', bank_name: '模拟银行', opening_balance: 0,
})
const accounts = [
  makeAccount('p5a-account-a', '导入验收基本户', '0001', '100201'),
  makeAccount('p5a-account-b', '导入验收一般户', '0002', '100202'),
]
const subjects = accounts.map(account => ({
  code: account.subject_code, company_id: company.id, name: account.account_name, account_type: 'asset',
  normal_balance: 'debit', level: 2, is_detail: 1, is_enabled: 1, has_quantity: 0, has_auxiliary: 0, parent_code: null,
}))
storage['accounting-preview-company-accounts-v2'] = accounts
storage['accounting-preview-account-code-data-v1'] = subjects
const previousInvoice = { ...invoices[1], id: 'p5a-old-invoice', invoice_no: 'P5A-OLD', invoice_date: '2026-10-11', period_id: previous.id }
invoices.push(previousInvoice)
const bankHistory = { ...storage['accounting-preview-agency-data-v1'].bankTransactions[0], id: 'p5a-old-bank', serial_no: 'P5A-BANK-OLD', transaction_date: '2026-10-15', period: '2026-10', company_account_id: accounts[0].id }
storage['accounting-preview-agency-data-v1'].bankTransactions.push(bankHistory)
const outputRows = [
  ['税局导出表 / 验收模拟数据'],
  ['数字化电子发票号码', '发票代码', '开票日期', '购买方名称', '项目名称', '不含税金额', '税额', '税率', '价税合计'],
  ['P5A-OUT', 'QA-2026', new Date('2026-11-03T00:00:00Z'), '模拟购方', '技术支持', 1200, 156, '13%', 1356],
  ['P5A-OUT', 'QA-2026', '2026-11-03', '模拟购方', '系统运维', 400, 52, '13%', 452],
  ['P5A-OLD', 'QA-2026', '2026-11-03', '模拟购方', '重复发票', 10, 1.3, '13%', 11.3],
  ['总计', '', '', '', '', 1610, 209.3],
]
const outBuffer = await writeXlsxFile(outputRows.map(row => row.map(value => value instanceof Date
  ? { value, format: 'yyyy-mm-dd' } : { value }))).toBuffer()
const outputFile = { name: '销项发票多行明细.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: outBuffer }
const csv = (name, ...rows) => ({ name, mimeType: 'text/csv', buffer: Buffer.from('\uFEFF' + rows.join('\r\n')) })
const inputFile = csv('进项发票待校验.csv',
  '票面档案,制表时间,2026-11',
  '数电票号码,发票代码,发票日期,销售方名称,自定义原金额,税额,税率,含税金额',
  'P5A-IN-PAST,QA-2026,2026-10-30,进项模拟供应商,"12,345.67",0,免税,"12,345.67"',
  'P5A-IN-BAD,QA-2026,2026-11-07,进项模拟供应商,90,10,13%,101',
  'QA-IN-202611001,QA-2026,2026-11-12,进项模拟供应商,1000,130,13%,1130',
  '合计,,,,,,')
const bankFile = csv('网银对账单.csv',
  '网银导出,查询范围,2026-11',
  '交易日期,交易流水号,对方户名,摘要,交易金额,借贷标志,余额',
  '2026-11-05 13:04:15,P5A-BANK-IN,模拟客户,收入,"12,345.67",CR,',
  '2026-11-06,P5A-BANK-OUT,模拟供应商,付款,50,借,0',
  '2026-11-07,P5A-BANK-OLD,模拟客户,跨期重号,12,贷,',
  '2026-10-01,P5A-BANK-ERR,模拟客户,跨期错行,12,贷,',
  '本页小计,,,,,,')
const splitFile = csv('网银收支分列.csv',
  '记账日期,贷方发生额,借方发生额,摘要',
  '2026-11-07,,50,模拟支出',
  '2026-11-08,200,,模拟收入')
const interruptedFile = csv('账期切换中止.csv',
  '交易日期,流水号,收入金额,支出金额',
  '2026-11-26,P5A-SCOPE-SENT,10,',
  '2026-11-27,P5A-SCOPE-BLOCKED,20,')

const server = spawnNpm(['run', 'dev', '--', '--host', '127.0.0.1', '--port', new URL(origin).port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
let browser
try {
  let ready = false
  for (let i = 0; i < 100 && server.exitCode === null; i++) {
    try { if ((await fetch(origin)).ok) { ready = true; break } } catch {}
    await delay(200)
  }
  assert.ok(ready, 'Batch-import review server did not start')
  await mkdir(output, { recursive: true })
  browser = await chromium.launch({ headless: true })
  for (const [desktop, theme] of [[false, 'light'], [false, 'dark'], [true, 'light']]) {
    const context = await browser.newContext({ viewport, colorScheme: theme })
    await context.grantPermissions(['local-network-access'], { origin })
    await context.addInitScript(({ desktop, theme, storage, company, period, previous, invoices, accounts, subjects }) => {
      if (!sessionStorage.getItem('p5a-initialized')) {
        for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, JSON.stringify(value))
        sessionStorage.setItem('p5a-initialized', '1')
        localStorage.setItem('app-theme-mode', theme)
      }
      if (!desktop) return
      sessionStorage.setItem('auth_token', crypto.randomUUID())
      const bank = storage['accounting-preview-agency-data-v1'].bankTransactions
      const jobs = [], calls = [], unexpected = [], audit = []
      window.__p5a = { bank, jobs, calls, invoices, unexpected, audit }
      const timestamp = '2026-11-22T10:00:00Z'
      window.__TAURI_INTERNALS__ = { invoke: async (command, args = {}) => {
        calls.push({ command, args })
        const input = args.input
        switch (command) {
          case 'get_local_backup_status':
            return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
          case 'get_companies': return [company]
          case 'ensure_periods':
          case 'get_accounting_periods': return [period, previous]
          case 'get_external_invoice_sync_items':
          case 'get_external_bank_sync_items': return []
          case 'get_company_accounts': return accounts
          case 'get_account_codes': return subjects
          case 'get_invoices': return invoices.filter(row => row.company_id === args.companyId && row.invoice_type === args.invoiceType && (!args.periodId || row.period_id === args.periodId))
          case 'create_invoice': {
            const id = 'p5a-invoice-' + invoices.length
            const record = { ...input, id, status: 'pending', voucher_id: null, total_amount: input.amount + input.tax_amount, created_at: timestamp, updated_at: timestamp }
            invoices.push(record)
            return record
          }
          case 'get_bank_transactions': return bank.filter(row => row.company_id === args.companyId && row.period === args.period)
          case 'create_bank_transaction': {
            if (bank.some(row => row.company_id === input.company_id && row.serial_no === input.serial_no)) throw Error('新增银行流水失败: UNIQUE constraint failed: bank_transactions.company_id, bank_transactions.serial_no')
            if (!accounts.some(account => account.id === input.company_account_id && account.account_name === input.account_name)) throw Error('银行账户映射无效')
            if (input.serial_no === 'P5A-SCOPE-SENT') await new Promise(resolve => { window.__releaseP5aWrite = resolve })
            const record = { ...input, id: 'p5a-bank-' + bank.length, balance: input.balance ?? null, receipt_status: '待上传', match_result: null, voucher_id: null, voucher_number: null, status: '待处理', created_at: timestamp, updated_at: timestamp }
            bank.push(record)
            return record
          }
          case 'get_local_file_records':
            return jobs.filter(row => row.company_id === args.companyId && row.period === args.period && row.record_kind === args.recordKind)
          case 'create_local_file_record': {
            const record = { ...input, id: 'p5a-job-' + jobs.length, operator: '隔离验收员', created_at: timestamp, updated_at: timestamp }
            jobs.unshift(record)
            return record
          }
          case 'update_local_file_record': {
            const job = jobs.find(row => row.id === input.id && row.company_id === input.company_id)
            if (!job) throw Error('未找到本账套批次')
            return Object.assign(job, input)
          }
          case 'write_operation_audit_log': {
            const record = { ...input, id: 'p5a-audit-' + audit.length, operator: '隔离验收员', created_at: timestamp }
            audit.push(record)
            return record
          }
          case 'create_export_job':
            return { ...input, id: 'p5a-export', operator: '隔离验收员', artifact_state: input.artifact ? 'stored' : 'print', artifact_sha256: input.artifact?.sha256 ?? null, artifact_size: input.artifact ? atob(input.artifact.base64).length : null, created_at: timestamp, expires_at: null }
          default:
            unexpected.push(command)
            throw Error('Unexpected P5-A IPC: ' + command)
        }
      } }
    }, { desktop, theme, storage, company, period, previous, invoices, accounts, subjects })
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) {
        external.push(url.href)
        return route.abort()
      }
      return route.continue()
    })
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    page.on('dialog', dialog => { errors.push('Unexpected native dialog: ' + dialog.type()); void dialog.dismiss() })
    const open = name => page.getByRole('dialog', { name: name + '批量导入', exact: true })
    const trigger = page.getByRole('button', { name: '批量导入', exact: true })
    const selectFile = (dialog, file) => dialog.getByLabel('选择导入文件', { exact: true }).setInputFiles(file)
    const submission = dialog => dialog.getByRole('button', { name: /^确认导入 \d+ 条$/ })
    const attempt = async dialog => {
      await submission(dialog).click()
      await expect(page.getByRole('alertdialog')).toContainText('不自动认证、不自动生成凭证或过账、不连接外部系统')
      await expect(page.getByRole('alertdialog').locator('[data-confirm-action="cancel"]')).toBeFocused()
    }
    const commit = async dialog => { await attempt(dialog); await chooseConfirmation(page); await expect(dialog).toHaveCount(0) }
    const navigate = path => desktop
      ? page.evaluate(path => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')) }, path)
      : page.goto(origin + path)
    const state = () => page.evaluate(desktop => desktop ? window.__p5a : ({
      jobs: JSON.parse(localStorage.getItem('accounting_local_import_jobs_v1') || '[]'),
      bank: JSON.parse(localStorage.getItem('accounting-preview-agency-data-v1') || '{}').bankTransactions,
      invoices: JSON.parse(localStorage.getItem('accounting-preview-invoices-v1') || '[]'),
      lines: JSON.parse(localStorage.getItem('accounting-preview-invoice-lines-v1') || '[]'),
      vouchers: JSON.parse(localStorage.getItem('accounting-preview-vouchers-v1') || '[]'),
      audit: JSON.parse(localStorage.getItem('accounting_audit_logs_v1') || '[]'),
    }), desktop)
    async function audit(name, selector, screenshot = true) {
      const target = page.locator(selector)
      await expect(target).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      const size = await target.evaluate(node => ({
        document: document.documentElement.scrollWidth - innerWidth,
        target: node.scrollWidth - node.clientWidth,
        dark: document.documentElement.classList.contains('dark'),
      }))
      assert.equal(size.dark, theme === 'dark')
      assert.ok(size.document <= 0 && size.target <= 1, name + ': horizontal overflow ' + JSON.stringify(size))
      const result = await new AxeBuilder({ page }).include(selector).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
      assert.deepEqual(result.violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => ({ target: node.target, reason: node.failureSummary })) })), [], name + ': accessibility')
      audits.push({ name, theme, desktop, width: page.viewportSize().width })
      if (desktop || !screenshot) return
      const path = join(output, name + '-' + theme + '.png')
      const png = await page.screenshot({ path, animations: 'disabled' })
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1440, 900])
      shots.push(path)
      console.log(path)
    }
    const dialogSelector = 'dialog[open]:not([role="alertdialog"])'

    if (desktop) {
      await page.route('**/__p5a-desktop', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="zh-CN"><head><title>P5-A</title><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
        import {injectIntoGlobalHook} from '/@react-refresh'; injectIntoGlobalHook(window); window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type;
        const {useAuthStore}=await import('/src/stores/authStore.ts'); useAuthStore.setState({isAuthenticated:true,user:{id:'p5a-reviewer',username:'ui-reviewer',realName:'隔离验收员',role:'admin',roleId:null,permissions:[]}});
        history.replaceState(null,'','/invoices/output'); await import('/src/main.tsx');
      </script></body></html>` }))
      await page.goto(origin + '/__p5a-desktop')
      await expect(trigger).toBeEnabled()
      assert.ok((await state()).calls.filter(row => row.command === 'get_invoices').every(row => row.args.periodId === period.id))
    } else await navigate('/invoices/output')
    await trigger.click()
    const outputDialog = open('销项发票')
    const download = page.waitForEvent('download')
    await outputDialog.getByRole('button', { name: '下载标准模板' }).click()
    const template = await download
    assert.equal(template.suggestedFilename(), '销项发票导入模板.xlsx')
    const templateData = await readSheet(await template.path())
    assert.ok(templateData[0].includes('购买方名称') && templateData[0].includes('项目名称'))
    await selectFile(outputDialog, outputFile)
    await expect(outputDialog.getByRole('table', { name: '导入预览' })).toContainText('3 等 2 行')
    await expect(outputDialog.getByRole('table', { name: '导入预览' })).toContainText('台账已存在同号发票')
    await expect(submission(outputDialog)).toBeEnabled()
    await audit('output-invoice-import-preview', dialogSelector)
    await attempt(outputDialog)
    await chooseConfirmation(page, 'cancel')
    assert.equal((await state()).jobs.length, 0)
    await commit(outputDialog)
    const savedOutput = (await state()).invoices.find(row => row.invoice_no === 'P5A-OUT')
    assert.deepEqual([savedOutput.amount, savedOutput.tax_amount, savedOutput.status, savedOutput.voucher_id], [1600, 208, 'pending', null])
    const outputLines = desktop ? savedOutput.lines : (await state()).lines.filter(row => row.invoice_id === savedOutput.id)
    assert.deepEqual(outputLines.map(row => [row.item_name, row.amount, row.tax_amount]), [['技术支持', 1200, 156], ['系统运维', 400, 52]])
    await expect(page.getByText(/成功 1 条，重复跳过 1 条，失败 0 条/)).toBeVisible()

    await navigate('/invoices/input')
    await trigger.click()
    const inputDialog = open('进项发票')
    await selectFile(inputDialog, inputFile)
    await expect(inputDialog.getByText('待映射：不含税金额')).toBeVisible()
    await inputDialog.getByLabel('不含税金额列映射').selectOption({ label: '5. 自定义原金额' })
    await expect(inputDialog.getByText(/开票日期不属于当前账期/)).toBeVisible()
    await inputDialog.getByRole('checkbox', { name: '允许归入前期开具的跨月待认证进项票' }).check()
    await inputDialog.getByLabel('预检结果筛选').selectOption('exception')
    await expect(inputDialog.getByRole('table')).toContainText('价税合计')
    await expect(inputDialog.getByRole('table')).toContainText('重复跳过')
    await expect(submission(inputDialog)).toBeDisabled()
    await audit('input-invoice-import-errors', dialogSelector)
    await inputDialog.getByRole('checkbox', { name: /跳过错误与重复行/ }).check()
    await commit(inputDialog)
    const savedInput = (await state()).invoices.find(row => row.invoice_no === 'P5A-IN-PAST')
    assert.deepEqual([savedInput.invoice_date, savedInput.period_id, savedInput.amount, savedInput.status, savedInput.voucher_id], ['2026-10-30', period.id, 12345.67, 'pending', null])

    await navigate('/bank')
    await trigger.click()
    const bankDialog = open('银行流水')
    await selectFile(bankDialog, bankFile)
    await expect(bankDialog.getByLabel('目标银行账户')).toHaveValue('')
    await expect(submission(bankDialog)).toBeDisabled()
    await bankDialog.getByLabel('目标银行账户').selectOption(accounts[1].id)
    await expect(bankDialog.getByRole('row').filter({ hasText: 'P5A-BANK-OUT' })).toContainText('支出')
    await expect(bankDialog.getByText(/交易日期不属于当前账期/)).toBeVisible()
    await audit('bank-statement-import-preview', dialogSelector)
    if (!desktop) {
      await page.setViewportSize({ width: 390, height: 844 })
      await audit('bank-statement-import-narrow', dialogSelector, false)
      await page.setViewportSize(viewport)
    }
    await bankDialog.getByRole('checkbox', { name: /跳过错误与重复行/ }).check()
    await commit(bankDialog)
    const bankRows = (await state()).bank
    const inBank = bankRows.find(row => row.serial_no === 'P5A-BANK-IN'), outBank = bankRows.find(row => row.serial_no === 'P5A-BANK-OUT')
    assert.deepEqual([inBank.income_amount, inBank.expense_amount, inBank.balance, inBank.company_account_id, inBank.voucher_id], [12345.67, 0, null, accounts[1].id, null])
    assert.deepEqual([outBank.income_amount, outBank.expense_amount, outBank.balance, outBank.company_account_id, outBank.voucher_id], [0, 50, 0, accounts[1].id, null])
    assert.equal(bankRows.filter(row => row.serial_no === bankHistory.serial_no).length, 1)

    await navigate('/imports')
    const historyRow = page.getByRole('row').filter({ hasText: '网银对账单.csv' })
    await expect(historyRow).toContainText('已写入')
    await expect(historyRow).toContainText('成功 2 行，失败 2 行')
    const job = (await state()).jobs.find(row => (row.file_name || row.fileName) === bankFile.name)
    const failureRows = desktop ? JSON.parse(job.failure_rows) : job.failureRows
    assert.equal(desktop ? job.written_row_count : job.writtenRowCount, 2)
    assert.deepEqual(failureRows.map(row => row.rowNumber).sort((a, b) => a - b), [5, 6])
    assert.ok(failureRows.some(row => row.message === '流水号在本账套历史期间已存在'))
    await audit('import-history-closed-loop', 'main main')
    await historyRow.getByRole('button', { name: '失败详情' }).click()
    const details = page.getByRole('dialog', { name: '导入失败行' })
    await expect(details).toContainText('流水号在本账套历史期间已存在')
    await expect(details).toContainText('交易日期不属于当前账期 2026-11')
    await audit('import-failure-details', dialogSelector, false)
    await details.getByRole('button', { name: '关闭窗口' }).click()

    await navigate('/bills')
    await trigger.click()
    await selectFile(bankDialog, splitFile)
    await bankDialog.getByLabel('目标银行账户').selectOption(accounts[0].id)
    await bankDialog.getByRole('checkbox', { name: /按文件校验值与行号生成确定性流水号/ }).check()
    await expect(submission(bankDialog)).toHaveText('确认导入 2 条')
    await commit(bankDialog)
    assert.deepEqual((await state()).bank.filter(row => row.serial_no.startsWith('IMP-')).map(row => [row.income_amount, row.expense_amount]).sort(), [[0, 50], [200, 0]])
    await trigger.click()
    await selectFile(bankDialog, splitFile)
    await bankDialog.getByRole('checkbox', { name: /按文件校验值与行号生成确定性流水号/ }).check()
    await expect(bankDialog.getByRole('table')).toContainText('台账已存在同号流水')
    await expect(submission(bankDialog)).toBeDisabled()
    await bankDialog.getByRole('button', { name: '关闭窗口' }).click()

    if (desktop) {
      const { calls, unexpected, audit, jobs } = await state()
      assert.deepEqual(unexpected, [])
      assert.equal(audit.length, 4)
      assert.ok(jobs.every(job => job.status === '已写入'))
      assert.equal(calls.filter(row => /voucher|certif|tax_event|post|external.*review/.test(row.command) && !row.command.startsWith('get_')).length, 0)
      assert.equal(calls.filter(row => row.command === 'create_invoice').length, 2)
      assert.equal(calls.find(row => row.command === 'get_invoices' && !row.args.periodId).args.companyId, company.id)
      await trigger.click()
      await selectFile(bankDialog, interruptedFile)
      await bankDialog.getByLabel('目标银行账户').selectOption(accounts[0].id)
      await attempt(bankDialog)
      await chooseConfirmation(page)
      await page.waitForFunction(() => typeof window.__releaseP5aWrite === 'function')
      await page.evaluate(async previousId => {
        const { usePeriodStore } = await import('/src/stores/periodStore.ts')
        usePeriodStore.getState().setCurrentPeriod(previousId)
      }, previous.id)
      await expect(bankDialog).toHaveCount(0)
      await expect(trigger).toBeDisabled()
      await page.evaluate(() => window.__releaseP5aWrite())
      await page.waitForFunction(() => window.__p5a.jobs.some(job => job.file_name === '账期切换中止.csv' && job.status === '已写入'))
      const stopped = await state()
      const stoppedJob = stopped.jobs.find(job => job.file_name === interruptedFile.name)
      assert.deepEqual([stoppedJob.period, stoppedJob.written_row_count, stoppedJob.failed_row_count], ['2026-11', 1, 1])
      assert.match(JSON.parse(stoppedJob.failure_rows)[0].message, /范围.*变化/)
      assert.ok(!stopped.calls.some(call => call.command === 'create_bank_transaction' && call.args.input.serial_no === 'P5A-SCOPE-BLOCKED'))
      assert.deepEqual(stopped.unexpected, [])
    } else {
      const before = await state()
      assert.equal(before.vouchers.length, storage['accounting-preview-vouchers-v1'].length)
      assert.equal(before.audit.filter(row => row.action === '智能列映射批量导入' && before.jobs.some(job => job.id === row.object)).length, 4)
      await page.evaluate(async ({ outBank, company, accounts, historySerial }) => {
        const { invoke } = await import('/src/lib/tauri.ts')
        const input = { ...outBank, company_id: company.id, account_name: accounts[0].account_name, company_account_id: accounts[0].id }
        try {
          await invoke('update_bank_transaction', { input: { ...input, serial_no: historySerial } })
          throw Error('Cross-period update unexpectedly succeeded')
        } catch (error) {
          if (!String(error).includes('流水号在本账套历史期间已存在')) throw error
        }
        await invoke('update_bank_transaction', { input })
      }, { outBank, company, accounts, historySerial: bankHistory.serial_no })
      const updated = (await state()).bank.find(row => row.serial_no === outBank.serial_no)
      assert.deepEqual([updated.company_account_id, updated.balance], [accounts[0].id, 0])
      await navigate('/invoices/input')
      await page.getByRole('group', { name: 'P5A-IN-PAST操作', exact: true }).getByRole('button', { name: '认证复核', exact: true }).click()
      await page.getByRole('group', { name: 'P5A-IN-PAST操作', exact: true }).getByRole('button', { name: '新建凭证', exact: true }).click()
      await expect(page.getByLabel('凭证日期', { exact: true })).toHaveValue(period.end_date)
      await page.getByRole('button', { name: '单据对照', exact: true }).click()
      await expect(page.getByRole('complementary', { name: '单据对照资料' })).toContainText('2026-10-30')
      assert.equal((await state()).vouchers.length, before.vouchers.length)
    }
    observations.push({ desktop, theme, output: 1, input: 1, bank: 4, bankFailed: 2, crossMonthVoucherPrefill: !desktop, periodSwitchStopsFurtherWrites: desktop })
    await context.close()
  }
  assert.equal(shots.length, 8)
  assert.deepEqual(errors, [])
  assert.deepEqual(external, [])
  console.log('Batch import passed:', JSON.stringify({ observations, screenshots: shots.length, audits: audits.length }))
} finally {
  await browser?.close()
  await stopProcessTree(server)
  await writeFile(join(output, 'report.json'), JSON.stringify({ viewport, shots, audits, observations, errors, external }, null, 2) + '\n')
}
