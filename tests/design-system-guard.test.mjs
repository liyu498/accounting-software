import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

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
})

test('account menu remains named when its username is hidden on narrow screens', () => {
  const desktopShell = read('src/components/layout/DesktopShell.tsx')
  assert.match(desktopShell, /<button\b[^>]*aria-label=\{`\$\{user\?\.username \|\| 'admin'\} 账户菜单`\}[^>]*aria-expanded=\{showUserMenu\}/)
})

test('collaboration contract docs and DesktopShell main landmark exist', () => {
  for (const requiredDoc of ['AGENTS.md', 'docs/design-system.md', 'docs/handoff/TEMPLATE.md']) {
    assert.equal(existsSync(join(root, requiredDoc)), true, `Missing required collaboration doc: ${requiredDoc}`)
  }

  const desktopShell = read('src/components/layout/DesktopShell.tsx')
  assert.match(desktopShell, /<main\b[^>]*>\{children\}<\/main>/)
})
