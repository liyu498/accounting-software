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

function walkTsxFiles(relDir, extensions = /\.tsx$/) {
  const results = []
  const fullDir = join(root, relDir)
  if (!existsSync(fullDir)) return results
  for (const entry of readdirSync(fullDir)) {
    const fullPath = join(fullDir, entry)
    const relPath = join(relDir, entry)
    if (statSync(fullPath).isDirectory()) {
      results.push(...walkTsxFiles(relPath, extensions))
    } else if (extensions.test(entry)) {
      results.push(relPath)
    }
  }
  return results
}

test('no legacy hex or neutral dark surface classes remain in the app or workspaces', () => {
  const forbiddenTokens = [
    '#1f65a7',
    '#174f82',
    'dark:bg-[#111111]',
    'dark:bg-[#171717]',
    'dark:bg-[#0d0d0d]',
    'dark:bg-[#111827]',
    'dark:bg-neutral-900',
    'dark:border-neutral-800',
    'dark:hover:bg-neutral-900/60',
    'dark:divide-neutral-700',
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
  for (const relPath of ['src/App.tsx', ...walkTsxFiles('src/pages'), ...walkTsxFiles('src/components')]) {
    const content = read(relPath)
    for (const token of forbiddenTokens) {
      if (content.includes(token)) {
        violations.push(`${relPath} contains forbidden token "${token}"`)
      }
    }
  }

  assert.deepEqual(violations, [])
})

test('source uses no blocking browser dialogs; the alertdialog host owns Top Layer confirmation', () => {
  const browserDialog = /\bwindow\s*(?:\??\.\s*(?:confirm|alert|prompt)\b|\[\s*['"](?:confirm|alert|prompt)['"]\s*\])/
  for (const file of walkTsxFiles('src', /\.(?:ts|tsx|js)$/)) assert.doesNotMatch(read(file), browserDialog, file)
  const host = read('src/components/ui/ConfirmDialog.tsx')
  assert.match(host, /<dialog\b/)
  assert.match(host, /role="alertdialog"/)
  assert.match(host, /aria-modal="true"/)
  assert.match(host, /\.showModal\(\)/)
  assert.match(host, /cancelRef\.current\?\.focus\(\)/)
  assert.match(host, /data-confirm-action="cancel"/)
  assert.match(host, /data-confirm-action="confirm"/)
  assert.doesNotMatch(host, /\btransition-colors\b/)
  assert.equal([...read('src/App.tsx').matchAll(/<ConfirmDialogHost\s*\/>/g)].length, 1)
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
  for (const name of ['OperationalExportActions', 'AccountingReportExportActions', 'ExportSplitButton']) {
    const exportActions = read('src/components/operations/' + name + '.tsx')
    assert.doesNotMatch(exportActions, /\btransition-colors\b/, name + ' must switch theme colors immediately')
  }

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
test('P3-A AI inspection is layered, read-only and keeps confirmation dialogs', () => {
  const source = read('src/pages/operations/AiRecordWorkspace.tsx')
  assert.match(source, /<DetailDrawer\b/)
  assert.match(source, /widthClass="max-w-3xl"/)
  for (const label of ['执行摘要与失败说明', '展开层', '证据层']) assert.ok(source.includes(`aria-label="${label}"`))
  const body = source.slice(source.indexOf('{viewing && !popup && <DetailDrawer'), source.indexOf('</DetailDrawer>'))
  assert.doesNotMatch(body, /<(input|select|textarea)\b/)
  assert.match(source, /\{popup && <DocumentDialog/)
  assert.match(source, /AttachmentOriginalPreview/)
  for (const token of ['transition-colors', 'border-neutral-500', 'divide-neutral-500']) assert.equal(source.includes(token), false)
  assert.ok(read('src/lib/aiOperationsWorkflow.js').includes('row?.record?.company_id === job.companyId'))
  assert.ok(read('src/lib/aiOperationsWorkflow.js').includes('row.record.period === job.period'))
})

test('P3-C approval surfaces use scoped shared containers and L3 never offers persistent permission', () => {
  const drawer=read('src/components/operations/ApprovalDrawer.tsx'), strong=read('src/components/operations/L3ApprovalDialog.tsx')
  assert.match(drawer,/<DetailDrawer\b/)
  assert.match(drawer,/widthClass="max-w-2xl"/)
  assert.match(drawer,/record.status === 'pending' && \(record.authorizationLevel === 'L1' \|\| record.authorizationLevel === 'L2'\)/)
  assert.match(drawer,/pending && record.authorizationLevel === 'L1'/)
  assert.match(strong,/<DocumentDialog\b/)
  assert.match(strong,/width="max-w-2xl"/)
  assert.match(strong,/secondConfirmation:true/)
  assert.doesNotMatch(strong,/allowSimilarDraft|始终允许|always_allow/)
  for(const source of [drawer,strong]){
    assert.doesNotMatch(source,/transition-colors/)
    assert.match(source,/state.mismatch/)
    for(const field of ['expectedCompanyId','expectedPeriod','expectedSnapshotFingerprint'])assert.ok(source.includes(field))
  }
  assert.match(read('src/components/operations/useApprovalDecision.ts'),/approvalsApi.decideRecord\(input\)/)
  assert.match(read('src/pages/operations/AiRecordWorkspace.tsx'),/view === 'queue' && <AgentApprovalPanel/)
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

test('P4-A keeps compact shell landmarks and immediately switches theme colors', () => {
  const desktop = read('src/components/layout/DesktopShell.tsx')
  const tabs = read('src/components/layout/WorkspaceTabs.tsx')
  const subnav = read('src/components/layout/ModuleSubNav.tsx')
  for (const source of [desktop, tabs, subnav]) assert.doesNotMatch(source, /\btransition-colors\b/)
  assert.match(desktop, /<main\b[^>]*>\{children\}<\/main>/)
  assert.match(desktop, /<header\b[^>]*\bh-11\b/)
  assert.match(tabs, /<nav\b[^>]*aria-label="已打开页面"/s)
  assert.match(tabs, /aria-current=\{/)
  assert.match(tabs, /●/)
  assert.doesNotMatch(tabs, /\brounded-t-md\b/)
  assert.match(subnav, /<nav\b[\s\S]*aria-label=\{group\.ariaLabel \?\? `\$\{group\.title\}子模块`\}/)
  assert.match(subnav, /aria-current=\{/)
})

test('P4-A keeps the direct Excel action and groups PDF and print in an accessible menu', () => {
  for (const name of ['OperationalExportActions', 'AccountingReportExportActions']) {
    const source = read('src/components/operations/' + name + '.tsx')
    assert.match(source, /<ExportSplitButton\b[\s\S]*excelLabel="导出Excel"/)
    assert.match(source, /<ExportSplitButton\b[\s\S]*aria-label="更多导出与打印"/)
  }
  const split = read('src/components/operations/ExportSplitButton.tsx')
  assert.match(split, /role="group"/)
  assert.match(split, /aria-haspopup="menu" aria-expanded=\{/)
  assert.match(split, /role="menu"/)
  assert.equal([...split.matchAll(/role="menuitem"/g)].length, 2)
  assert.match(split, /pdfLabel = '导出PDF'/)
  assert.match(split, />打印<\/button>/)
  assert.doesNotMatch(split, /\btransition-colors\b/)
})

test('workspaces use inline summaries and toolbar rules with immediate, contrasting surfaces', () => {
  const tinted = /\bbg-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+\b/
  const gray = /\btext-(?:gray|slate|zinc|neutral|stone)-\d+\b/
  const jsx = (node, tag) => ts.isJsxElement(node) && node.openingElement.tagName.getText() === tag
  for (const file of [...walkTsxFiles('src/pages'), ...walkTsxFiles('src/components')]) {
    const source = read(file)
    if (file.startsWith('src/pages/')) assert.doesNotMatch(source, /\bshadow-card\b/, file)
    assert.doesNotMatch(source, /\btransition-colors\b/, file)
    const violations = source.split('\n').flatMap((line, index) => tinted.test(line) && gray.test(line) ? [index + 1] : [])
    assert.deepEqual(violations, [], file + ' gray-on-color')
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const inspect = node => {
      const at = () => file + ':' + (tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1)
      if (jsx(node, 'details')) {
        const summary = node.children.find(child => jsx(child, 'summary'))
        assert.notEqual(summary?.children.map(child => child.getText(tree)).join('').trim(), '规则与日志', at())
      }
      if (jsx(node, 'dl') && /\bgrid-cols-4\b/.test(node.openingElement.getText(tree))) {
        let detailContext = false
        for (let parent = node.parent; parent; parent = parent.parent) {
          if (jsx(parent, 'DocumentDialog')) detailContext = true
          if (jsx(parent, 'details') && parent.children.some(child => jsx(child, 'summary') && child.getText(tree).includes('补充信息（来源参考号、总摘要与制单记录）'))) detailContext = true
        }
        const stocktakeAudit = file.endsWith('/InventoryStocktakeWorkspace.tsx')
          && ['登记人', '最近修改人', '确认人', '作废人'].every(label => node.getText(tree).includes("'" + label + "'"))
        assert.ok(detailContext || stocktakeAudit, at() + ' four-box overview')
      }
      ts.forEachChild(node, inspect)
    }
    inspect(tree)
  }
})

test('voucher entry keeps the functional attachment and entry disclosures', () => {
  assert.match(read('src/pages/operations/VoucherWorkspace.tsx'), /<summary\b[^>]*>\{voucher\.entries\.length\} 条分录/)
  assert.match(read('src/pages/operations/VoucherRecycleWorkspace.tsx'), /<details\b[\s\S]*?<summary\b[^>]*>[^<]*分录/)
  assert.match(read('src/components/operations/VoucherElectronicAttachments.tsx'), /<summary\b[^>]*>\s*电子附件/)
  const entry = read('src/pages/operations/VoucherEntryWorkspace.tsx')
  assert.match(entry, /\[splitView, setSplitView\] = useState\(false\)/)
  assert.match(entry, /aria-pressed=\{splitView\}/)
  assert.match(entry, /<kbd\b/)
})

test('agent authorization remains L1-only and rejected rules open disabled drafts only in training',()=>{
  const panel=read('src/components/operations/AgentAuthorizationPolicyPanel.tsx')
  assert.match(panel,/level==='L1' && grant \?/)
  for(const label of ['每次需审批确认','不可关闭二次确认','export_local_report'])assert.ok(panel.includes(label))
  assert.equal(panel.includes('transition-colors'),false)
  const workspace=read('src/pages/operations/MatchingRuleWorkspace.tsx')
  assert.match(workspace,/variant === 'training' && company && companyId && <AiL1RuleSuggestionsPanel/)
  assert.match(workspace,/const value=\{\.\.\.emptyDraft\(profile.scope\).*isEnabled:false\}/)
  const callback=workspace.slice(workspace.indexOf('const onDraftRuleFromRejection'),workspace.indexOf('const closeEditor'))
  assert.doesNotMatch(callback,/persist\(|save\(|invoke\(/)
  const roles=read('src/pages/settings/RoleManager.tsx')
  assert.match(roles,/searchParams.get\('tab'\)==='agent-policies'/)
  assert.match(roles,/<AgentAuthorizationPolicyPanel canEdit=\{hasPermission\('settings','edit'\)\}/)
})
