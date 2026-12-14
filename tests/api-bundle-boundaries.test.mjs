import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { readApiSource } from './helpers/read-api-source.mjs'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const expectedExports = 'AccountTransfer AdapterAuthorization AdapterProviderConfig AgencyBatchTask AgencyBatchTaskItem AgencyCollaborationItem AgencyCompanyProgress AgencyDeliveryTicket AgencyFeeCollection AgencyHealthCheckItem AgencyOperationOverview AgencyServiceContract AiProviderConfig ApiMeta ApiResponse AttachmentEntityKind AttachmentOriginalInput AttachmentReceipt AttachmentTarget AutomationJob BankReconciliationRecord BankTransaction BusinessOrder CancelLocalRestoreResult Company CompanyMemoRecord CompanyTodo CostCarryoverRecord DepreciationBatch DocumentRecord Employee ExternalBankSyncItem ExternalBankSyncResult ExternalInvoiceSyncItem ExternalInvoiceSyncResult FixedAsset FixedAssetDepreciationLine InventoryBom InventoryBomLine InventoryCategory InventoryItem InventoryMovement InventoryOpeningBalance InventoryOpeningReconciliation InventoryStockBalance InventoryStocktake InventoryStocktakeLine InventoryWarehouse Invoice InvoiceLine InvoiceLineInput InvoiceTaxEvent InvoiceTaxEventType LocalBackupExport LocalBackupRestoreSchedule LocalBackupSnapshot LocalBackupStatus LocalBackupVerification MeasurementUnit OperationAuditLog PaginatedResponse PayrollRecord PendingLocalRestore PendingRestoreStatus RawAdapterAuthorization RawAttachmentRecord ReportSnapshot SettlementRecord SocialSecurityRecord SpecialDeductionRecord Subject TaxCalendarDay TaxDeadlineRule TaxDeclarationSchedule TaxDeclarationTask User Voucher VoucherEntry VoucherWithEntries accountTransferApi agencyApi approvalsApi attachmentOriginalApi authApi automationApi backupApi bankReconciliationApi bankTransactionApi businessOrderApi companyApi companyMemoApi companyTodoApi costCarryoverApi documentRecordApi employeeApi fixedAssetApi inventoryItemApi inventoryMasterDataApi inventoryMovementApi inventoryOpeningApi inventoryStocktakeApi invoiceApi measurementUnitApi payrollApi reportSnapshotApi settlementRecordApi socialSecurityApi specialDeductionApi subjectApi voucherApi'.split(' ').sort()

test('domain API facade preserves the complete public export surface', () => {
  const facade = ts.createSourceFile('api.ts', read('src/lib/api.ts'), ts.ScriptTarget.Latest, true)
  const actual = []
  for (const node of facade.statements) {
    assert.ok(ts.isExportDeclaration(node), 'Facade must not duplicate API implementations')
    assert.ok(node.moduleSpecifier.text.startsWith('./api/'))
    assert.ok(ts.isNamedExports(node.exportClause), 'Explicit exports prevent private helper leakage')
    const implementation = ts.createSourceFile('domain.ts', read('src/lib/' + node.moduleSpecifier.text.slice(2) + '.ts'), ts.ScriptTarget.Latest, true)
    const declared = new Set(implementation.statements.filter(statement => statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)).flatMap(statement => ts.isVariableStatement(statement) ? statement.declarationList.declarations.map(declaration => declaration.name.text) : [statement.name?.text]))
    for (const exported of node.exportClause.elements) {
      assert.ok(declared.has(exported.name.text), 'Facade references a missing implementation: ' + exported.name.text)
      actual.push(exported.name.text)
    }
    for (const statement of implementation.statements.filter(ts.isImportDeclaration)) assert.notEqual(statement.moduleSpecifier.text, '../api', 'Domain module must not import the public barrel')
  }
  assert.deepEqual(actual.sort(), expectedExports)
  const source = readApiSource()
  for (const name of expectedExports) assert.ok(source.includes(name), 'Contract reader omitted ' + name)
})

test('PDF engine stays behind a cancellable import with offline canvas-only rendering', () => {
  const canvas = read('src/components/operations/AttachmentPdfCanvas.tsx')
  const source = ts.createSourceFile('canvas.tsx', canvas, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  for (const statement of source.statements.filter(ts.isImportDeclaration)) {
    if (statement.moduleSpecifier.text.includes('pdfjs-dist')) assert.equal(statement.importClause.isTypeOnly, true)
    assert.ok(!statement.moduleSpecifier.text.includes('pdfEngine'), 'PDF engine must not be imported statically')
  }
  assert.ok(canvas.includes("await import('../../lib/pdfEngine');if(!active)return"))
  assert.match(canvas, /task\?\.destroy\(\)/)
  for (const option of ['cMapUrl', 'standardFontDataUrl', 'wasmUrl', 'iccUrl', 'enableXfa:false', 'AnnotationMode.DISABLE']) assert.ok(canvas.includes(option))
  assert.match(read('src/lib/pdfEngine.ts'), /GlobalWorkerOptions.workerSrc = worker/)
})
