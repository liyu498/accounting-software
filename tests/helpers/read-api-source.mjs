import { readFileSync } from 'node:fs'
import ts from 'typescript'

// Follow the public facade so existing contract assertions inspect real implementations.
export function readApiSource() {
  const visited = new Set()
  function read(url) {
    if (visited.has(url.href)) return ''
    visited.add(url.href)
    const source = readFileSync(url, 'utf8')
    const parsed = ts.createSourceFile(url.pathname, source, ts.ScriptTarget.Latest, true)
    const implementations = parsed.statements
      .filter(node => ts.isExportDeclaration(node) && node.moduleSpecifier?.text.startsWith('./api/'))
      .map(node => read(new URL(node.moduleSpecifier.text + '.ts', url)))
    return [source, ...implementations].join('\n')
  }
  return read(new URL('../../src/lib/api.ts', import.meta.url))
}
