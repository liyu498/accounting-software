import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('..', import.meta.url))

function read(relPath) {
  return readFileSync(join(root, relPath), 'utf8')
}

function walkTsxFiles(relDir) {
  const results = []
  const fullDir = join(root, relDir)
  if (!existsSync(fullDir)) return results
  for (const entry of readdirSync(fullDir)) {
    const fullPath = join(fullDir, entry)
    const relPath = join(relDir, entry)
    if (statSync(fullPath).isDirectory()) {
      results.push(...walkTsxFiles(relPath))
    } else if (entry.endsWith('.tsx')) {
      results.push(relPath)
    }
  }
  return results
}

test('no legacy hex or neutral dark surface classes remain in src/pages or src/components', () => {
  const forbiddenTokens = [
    '#1f65a7',
    '#174f82',
    'dark:bg-[#111111]',
    'dark:bg-[#171717]',
    'dark:bg-[#0d0d0d]',
    'dark:bg-[#111827]',
    'dark:bg-neutral-900',
    'dark:border-neutral-800',
    'bg-blue-600',
    'dark:bg-blue-600',
    'bg-sky-600',
    '#19568e',
    'dark:bg-neutral-950',
    'dark:border-neutral-600',
    'border-blue-600',
    'text-blue-700',
    'text-blue-800',
    'dark:text-blue-300',
  ]

  const violations = []
  for (const relPath of [...walkTsxFiles('src/pages'), ...walkTsxFiles('src/components')]) {
    const content = read(relPath)
    for (const token of forbiddenTokens) {
      if (content.includes(token)) {
        violations.push(`${relPath} contains forbidden token "${token}"`)
      }
    }
  }

  assert.deepEqual(violations, [])
})

test('legacy hover and divider tokens cannot return to P2-B or grow outside its scope', () => {
  const tokens = ['dark:hover:bg-neutral-900/60', 'dark:divide-neutral-700']
  // Frozen, out-of-ticket debt. No exceptions apply to the five P2-B workspaces.
  const existingDebt = {
    'src/pages/operations/InitializationWorkspace.tsx': [0, 1],
    'src/pages/operations/OperatingAnalysisWorkspace.tsx': [0, 2],
    'src/components/operations/AccountingStatementTable.tsx': [1, 0],
    'src/components/operations/AuxiliaryBalanceTable.tsx': [1, 1],
    'src/components/operations/CounterpartyBalanceTable.tsx': [1, 1],
    'src/components/operations/GeneralLedgerTable.tsx': [0, 1],
    'src/components/operations/LedgerAnalysisTables.tsx': [3, 3],
    'src/components/operations/LedgerEntryTable.tsx': [1, 1],
  }
  const actualDebt = {}
  for (const file of [...walkTsxFiles('src/pages'), ...walkTsxFiles('src/components')]) {
    const source = read(file)
    const counts = tokens.map(token => source.split(token).length - 1)
    if (counts.some(Boolean)) actualDebt[file.replaceAll('\\', '/')] = counts
  }
  assert.deepEqual(actualDebt, existingDebt)
})

test('sidebar core navigation stays concise and keeps extended business collapsible', () => {
  const appShell = read('src/components/layout/AppShell.tsx')
  const extendedIdx = appShell.indexOf('const extendedBusinessItems')
  assert.ok(extendedIdx > 0, 'AppShell.tsx must separate extendedBusinessItems from core navigation')

  const coreSlice = appShell.slice(0, extendedIdx)
  const corePaths = [...coreSlice.matchAll(/path:\s*['"]([^'"]+)['"]/g)].map((m) => m[1])
  assert.ok(
    corePaths.length > 0 && corePaths.length <= 30,
    `Expected core sidebar links <= 30 to avoid bloat, got ${corePaths.length}`,
  )
  assert.match(appShell, /<ModuleSubNav\s*\/>/)
})

test('Welcome page preserves unified DesktopShell and excludes unsupported fake columns', () => {
  const welcome = read('src/pages/Welcome.tsx')
  assert.match(welcome, /<DesktopShell\b/)
  for (const fakeLabel of ['信用等级', '主办会计', '部门主管']) {
    assert.equal(
      welcome.includes(fakeLabel),
      false,
      `Welcome.tsx must not reintroduce unsupported fake column/filter "${fakeLabel}"`,
    )
  }
})

test('theme-switching tab and export buttons avoid transition-colors contrast lag', () => {
  assert.equal(read('src/components/ui/Button.tsx').includes('transition-colors'), false, 'Shared buttons must switch theme colors immediately')
  const exportActions = read('src/components/operations/OperationalExportActions.tsx')
  const buttonClassMatch = exportActions.match(/const buttonClass\s*=\s*(['"`])([\s\S]*?)\1/)
  assert.ok(buttonClassMatch, 'OperationalExportActions.tsx must define buttonClass')
  assert.equal(
    buttonClassMatch[2].includes('transition-colors'),
    false,
    'OperationalExportActions buttonClass must not include transition-colors (causes dark-mode contrast lag)',
  )

  const workspaceTabs = read('src/components/layout/WorkspaceTabs.tsx')
  const tabRowMatch = workspaceTabs.match(/const active = tab\.key === key[\s\S]*?<\/nav>/)
  assert.ok(tabRowMatch, 'WorkspaceTabs.tsx tab strip block not found')
  assert.equal(
    tabRowMatch[0].includes('transition-colors'),
    false,
    'WorkspaceTabs tab strip must not include transition-colors',
  )

  const voucherTabs = read('src/pages/operations/VoucherWorkspace.tsx')
    .split('\n').find((line) => line.includes('tabs.map((tab)'))
  assert.ok(voucherTabs, 'VoucherWorkspace tab strip must exist')
  assert.equal(voucherTabs.includes('transition-colors'), false, 'Voucher tabs must switch theme colors immediately')
  for (const file of ['src/components/ui/RowActionMenu.tsx', 'src/pages/operations/InputInvoiceWorkspace.tsx', 'src/pages/operations/OutputInvoiceWorkspace.tsx']) {
    assert.equal(read(file).includes('transition-colors'), false, `${file} must switch theme colors immediately`)
  }
})

test('P2-B read-only inspection uses shared drawers without migrating editors or tax confirmations', () => {
  for (const file of ['src/components/operations/InvoiceDocument.tsx', 'src/components/operations/BankLedgerTable.tsx', 'src/pages/tax/TaxWorkspace.tsx', 'src/pages/agency/AgencyModulePage.tsx', 'src/pages/operations/VoucherWorkspace.tsx']) assert.match(read(file), /<DetailDrawer\b/)
  for (const file of ['src/pages/operations/InputInvoiceWorkspace.tsx', 'src/pages/operations/OutputInvoiceWorkspace.tsx', 'src/pages/operations/BankStatementWorkspace.tsx', 'src/pages/tax/TaxWorkspace.tsx']) assert.match(read(file), /<DocumentDialog\b/)
  const voucher = read('src/pages/operations/VoucherWorkspace.tsx')
  assert.match(voucher, /label="凭证快速预览"/)
  assert.match(voucher, /aria-label="凭证预览分录"/)
  assert.match(voucher, /setPreviewId\(null\)/)
  assert.match(voucher, /<RowActionMenu label=\{`\$\{voucher.voucher_number\} 更多操作`\} disabled=\{!canMutate\}/)
  assert.match(read('src/components/ui/RowActionMenu.tsx'), /disabled\?: boolean/)
  assert.ok(read('src/components/ui/RowActionMenu.tsx').includes('bg-[color:var(--bg-elevated)]'), 'Menu elevation must not be overridden by legacy bg-white normalization')
  const drawer = read('src/components/ui/DetailDrawer.tsx')
  assert.match(drawer, /'aria-modal': true/)
  assert.match(drawer, /aria-label="关闭窗口"/)
  assert.match(drawer, /title="关闭窗口"/)
  assert.match(drawer, /text-slate-600 dark:text-slate-400/)
  assert.ok(drawer.includes('opacity-100!'), 'Drawer motion must not fade text contrast')
  assert.ok(drawer.includes('overflow-hidden ${widthClass}'), 'Slide motion must stay inside its viewport')
})

test('account menu remains named when its username is hidden on narrow screens', () => {
  const desktopShell = read('src/components/layout/DesktopShell.tsx')
  assert.match(desktopShell, /<button\b[^>]*aria-label=\{`\$\{user\?\.username \|\| 'admin'\} 账户菜单`\}[^>]*aria-expanded=\{showUserMenu\}/)
})

test('deduplicated page navigation stays registered and searchable with stable ARIA names', async () => {
  const source = ts.transpileModule(read('src/lib/navigationConfig.ts'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const config = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
  const groups = {
    ledgers: ['ledgers', 'trial-balance', 'account-summary', 'general-ledger', 'subsidiary-ledger', 'multi-column-ledger', 'auxiliary-balance', 'auxiliary-ledger'].map((name) => '/reports/' + name),
    statements: ['/reports', ...['balance-sheet', 'income-statement', 'income-quarter', 'cash-flow', 'cash-flow-quarter', 'equity-change'].map((name) => '/reports/' + name)],
    'operating-reports': ['receivable-summary', 'receivable-detail', 'payable-summary', 'payable-detail', 'operating-status', 'operating-performance'].map((name) => '/reports/' + name),
    payroll: ['/employees', '/payroll', '/social-security', '/special-deductions'],
    documents: ['/documents', '/receipts', '/expenses/reimbursements'],
    settlement: ['/settlement/receivable', '/settlement/payable', '/aging'],
    tax: ['/tax/reports', '/tax/calendar', '/tax/receipts'],
  }
  for (const [id, paths] of Object.entries(groups)) {
    const group = config.MODULE_SUB_NAV_GROUPS.find((item) => item.id === id)
    assert.ok(group, `Missing subnav group: ${id}`)
    for (const path of paths) {
      assert.ok(group.tabs.some((tab) => tab.path === path), `${id} missing ${path}`)
      assert.equal(config.getModuleSubNav(path)?.id, id, `Wrong group for ${path}`)
      assert.ok(config.ALL_SEARCHABLE_NAV_ITEMS.some((item) => item.path === path), `Unsearchable route: ${path}`)
    }
  }
  for (const [id, label] of Object.entries({ ledgers: '账簿', statements: '财务报表', documents: '原始资料', payroll: '人事业务' })) {
    assert.equal(config.MODULE_SUB_NAV_GROUPS.find((group) => group.id === id)?.ariaLabel, label)
  }
  const subnav = read('src/components/layout/ModuleSubNav.tsx')
  assert.match(subnav, /aria-label=\{group\.ariaLabel \?\? `\$\{group\.title\}子模块`\}/)
  assert.equal(subnav.includes('transition-colors'), false)
})

test('duplicate route navigation is removed without removing record directories or local views', () => {
  for (const [file, label] of [
    ['src/pages/operations/LedgerReportWorkspace.tsx', '账簿'],
    ['src/pages/operations/FinancialStatementWorkspace.tsx', '财务报表'],
    ['src/pages/operations/CounterpartyBookWorkspace.tsx', '往来报表'],
    ['src/pages/operations/OperatingAnalysisWorkspace.tsx', '经营分析'],
    ['src/components/operations/PersonnelWorkspaceParts.tsx', '人事业务'],
  ]) {
    assert.equal(read(file).includes(`aria-label="${label}"`), false, `${file} must use ModuleSubNav`)
  }
  assert.match(read('src/pages/operations/CounterpartyBookWorkspace.tsx'), /aria-label="往来单位目录"/)
  assert.match(read('src/pages/operations/LedgerDetailWorkspace.tsx'), /aria-label="科目目录"/)
  assert.match(read('src/pages/operations/CurrencyWorkspace.tsx'), /aria-label="币种汇率视图"/)
})

test('collaboration contract docs and DesktopShell main landmark exist', () => {
  for (const requiredDoc of ['AGENTS.md', 'docs/design-system.md', 'docs/handoff/TEMPLATE.md']) {
    assert.equal(existsSync(join(root, requiredDoc)), true, `Missing required collaboration doc: ${requiredDoc}`)
  }

  const desktopShell = read('src/components/layout/DesktopShell.tsx')
  assert.match(desktopShell, /<main\b[^>]*>\{children\}<\/main>/)
})
