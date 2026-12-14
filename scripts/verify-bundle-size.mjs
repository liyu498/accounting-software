import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const { chunks } = JSON.parse(fs.readFileSync('dist/bundle-report.json', 'utf8'))
const byName = new Map(chunks.map(chunk => [chunk.fileName, chunk]))
const application = chunks.filter(chunk => chunk.modules.some(id => id.startsWith('src/')))
assert.ok(application.length, 'Missing application chunk metadata')
for (const chunk of chunks) {
  assert.equal(fs.statSync(path.join('dist', chunk.fileName)).size, chunk.bytes, `Stale bundle metrics: ${chunk.fileName}`)
}
for (const chunk of application) assert.ok(chunk.bytes < 500_000, `Application chunk exceeds 500 kB: ${chunk.fileName} (${chunk.bytes})`)
const approvals = application.find(chunk => chunk.modules.includes('src/lib/api/approvals.ts'))
assert.ok(approvals && /\/app-api-approvals-/.test(approvals.fileName) && approvals.bytes < 500_000, 'Missing bounded approval API chunk')
const engines = chunks.filter(chunk => chunk.modules.some(id => /node_modules\/pdfjs-dist\/.*\/pdf\.mjs$/.test(id)))
assert.equal(engines.length, 1, 'Expected one separate PDF engine')
assert.ok(engines[0].modules.every(id => !id.startsWith('src/')), 'PDF vendor includes application code')
const eager = new Set()
function visit(name) {
  if (eager.has(name)) return
  eager.add(name)
  for (const imported of byName.get(name)?.imports || []) visit(imported)
}
for (const chunk of chunks.filter(chunk => chunk.isEntry)) visit(chunk.fileName)
assert.ok(!eager.has(engines[0].fileName), 'PDF engine is in the initial static import graph')
const canvas = chunks.find(chunk => chunk.modules.includes('src/components/operations/AttachmentPdfCanvas.tsx'))
assert.ok(canvas && canvas.bytes < 500_000, 'Missing lightweight PDF canvas shell')
assert.ok(!canvas.imports.includes(engines[0].fileName), 'Canvas shell statically imports the PDF engine')
for (const directory of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  assert.ok(fs.readdirSync(`dist/pdfjs/${directory}`).length, `Missing offline PDF resources: ${directory}`)
}
console.log(JSON.stringify({ applicationChunks: application.length, largestApplication: application.reduce((a, b) => a.bytes > b.bytes ? a : b).fileName, largestApplicationBytes: Math.max(...application.map(chunk => chunk.bytes)), pdfVendor: engines[0].fileName, pdfVendorBytes: engines[0].bytes, canvasBytes: canvas.bytes, eagerPdfEngine: false, offlineResources: true }, null, 2))
