import { existsSync, readFileSync, readdirSync } from "node:fs";

const read = (file) => readFileSync(file, "utf8");

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(?:ts|tsx|js|jsx)$/.test(entry.name) ? [path] : [];
  });
}

const appSource = read("src/App.tsx");
const registrySource = read("src/pages/operations/businessModuleRegistry.ts");
const rustEntrySource = read("src-tauri/src/lib.rs");

const companyAccountWorkspaceSource = existsSync(
  "src/pages/operations/CompanyAccountWorkspace.tsx",
)
  ? read("src/pages/operations/CompanyAccountWorkspace.tsx")
  : "";
const contractLedgerWorkspaceSource = existsSync(
  "src/pages/operations/ContractLedgerWorkspace.tsx",
)
  ? read("src/pages/operations/ContractLedgerWorkspace.tsx")
  : "";
const businessTagWorkspaceSource = existsSync(
  "src/pages/operations/BusinessTagWorkspace.tsx",
)
  ? read("src/pages/operations/BusinessTagWorkspace.tsx")
  : "";
const voucherRecycleWorkspaceSource = existsSync(
  "src/pages/operations/VoucherRecycleWorkspace.tsx",
)
  ? read("src/pages/operations/VoucherRecycleWorkspace.tsx")
  : "";
const companyInfoWorkspaceSource = existsSync(
  "src/pages/operations/CompanyInfoWorkspace.tsx",
)
  ? read("src/pages/operations/CompanyInfoWorkspace.tsx")
  : "";
const auditLogWorkspaceSource = existsSync(
  "src/pages/operations/AuditLogWorkspace.tsx",
)
  ? read("src/pages/operations/AuditLogWorkspace.tsx") + read("src/lib/auditLogData.ts")
  : "";
const backupRestoreWorkspaceSource = existsSync(
  "src/pages/operations/BackupRestoreWorkspace.tsx",
)
  ? read("src/pages/operations/BackupRestoreWorkspace.tsx") + read("src/lib/systemBackups.ts")
  : "";
const printTemplateWorkspaceSource = existsSync(
  "src/pages/operations/PrintTemplateWorkspace.tsx",
)
  ? read("src/pages/operations/PrintTemplateWorkspace.tsx")
  : "";
const voucherWorkspaceSource = existsSync(
  "src/pages/operations/VoucherWorkspace.tsx",
)
  ? read("src/pages/operations/VoucherWorkspace.tsx")
  : "";
const voucherDetailWorkspaceSource = existsSync(
  "src/pages/operations/VoucherDetailWorkspace.tsx",
)
  ? read("src/pages/operations/VoucherDetailWorkspace.tsx")
  : "";
const riskCheckWorkspaceSource = existsSync(
  "src/pages/operations/RiskCheckWorkspace.tsx",
)
  ? read("src/pages/operations/RiskCheckWorkspace.tsx")
  : "";
const invoiceVoucherMatchingWorkspaceSource = existsSync(
  "src/pages/operations/InvoiceVoucherMatchingWorkspace.tsx",
)
  ? read("src/pages/operations/InvoiceVoucherMatchingWorkspace.tsx")
  : "";
const agingWorkspaceSource = existsSync(
  "src/pages/operations/AgingWorkspace.tsx",
)
  ? read("src/pages/operations/AgingWorkspace.tsx")
  : "";
const counterpartyReportWorkspaceSource = existsSync(
  "src/pages/operations/CounterpartyReportWorkspace.tsx",
)
  ? read("src/pages/operations/CounterpartyReportWorkspace.tsx")
  : "";
const counterpartyBookWorkspaceSource = read("src/pages/operations/CounterpartyBookWorkspace.tsx");
const counterpartyBookApiSource = read("src/lib/counterpartyBookApi.ts");
const operatingAnalysisWorkspaceSource = existsSync(
  "src/pages/operations/OperatingAnalysisWorkspace.tsx",
)
  ? read("src/pages/operations/OperatingAnalysisWorkspace.tsx")
  : "";
const ledgerReportWorkspaceSource = existsSync(
  "src/pages/operations/LedgerReportWorkspace.tsx",
)
  ? read("src/pages/operations/LedgerReportWorkspace.tsx")
  : "";
const ledgerDetailWorkspaceSource = existsSync(
  "src/pages/operations/LedgerDetailWorkspace.tsx",
)
  ? read("src/pages/operations/LedgerDetailWorkspace.tsx") + read("src/pages/operations/AuxiliaryLedgerWorkspace.tsx")
  : "";
const financialStatementWorkspaceSource = existsSync(
  "src/pages/operations/FinancialStatementWorkspace.tsx",
)
  ? read("src/pages/operations/FinancialStatementWorkspace.tsx")
  : "";
const closingTasksWorkspaceSource = existsSync(
  "src/pages/operations/ClosingTasksWorkspace.tsx",
)
  ? read("src/pages/operations/ClosingTasksWorkspace.tsx")
  : "";
const declarationCalendarWorkspaceSource = existsSync(
  "src/pages/tax/DeclarationCalendarWorkspace.tsx",
)
  ? read("src/pages/tax/DeclarationCalendarWorkspace.tsx")
  : "";
const taxReportWorkspaceSource = existsSync(
  "src/pages/tax/TaxReportWorkspace.tsx",
)
  ? read("src/pages/tax/TaxReportWorkspace.tsx")
  : "";
const aiOperationsWorkspaceSource = existsSync(
  "src/pages/operations/AiOperationsWorkspace.tsx",
)
  ? read("src/pages/operations/AiOperationsWorkspace.tsx") + read('src/pages/operations/AiRecordWorkspace.tsx') + read('src/lib/aiOperationsWorkflow.js')
  : "";
const fileCenterWorkspaceSource = existsSync(
  "src/pages/operations/FileCenterWorkspace.tsx",
)
  ? read("src/pages/operations/FileCenterWorkspace.tsx")+'\n'+read('src/pages/operations/DownloadWorkspace.tsx')+'\n'+read('src/pages/operations/AttachmentWorkspace.tsx')+'\n'+read('src/lib/attachmentOriginals.ts')
  : "";
const documentBusinessWorkspaceSource = existsSync(
  "src/pages/operations/DocumentBusinessWorkspace.tsx",
)
  ? read("src/pages/operations/DocumentBusinessWorkspace.tsx")
  : "";
const documentDataSource = read('src/lib/useDocumentRecords.ts');
const documentControlsSource = read('src/components/operations/DocumentWorkspaceParts.tsx');
const billListWorkspaceSource = existsSync(
  "src/pages/operations/BillListWorkspace.tsx",
)
  ? read("src/pages/operations/BillListWorkspace.tsx")
  : "";
const initializationWorkspaceSource = existsSync(
  "src/pages/operations/InitializationWorkspace.tsx",
)
  ? read("src/pages/operations/InitializationWorkspace.tsx")
  : "";
const historyMigrationWorkspaceSource = existsSync(
  "src/pages/operations/HistoryMigrationWorkspace.tsx",
)
  ? read("src/pages/operations/HistoryMigrationWorkspace.tsx")
  : "";
const voucherEntryWorkspaceSource = existsSync(
  "src/pages/operations/VoucherEntryWorkspace.tsx",
)
  ? read("src/pages/operations/VoucherEntryWorkspace.tsx")
  : "";
const systemHubWorkspaceSource = existsSync(
  "src/pages/operations/SystemHubWorkspace.tsx",
)
  ? read("src/pages/operations/SystemHubWorkspace.tsx")
  : "";

const requiredCompanyAccountWorkspaceSnippets = [
  ["store binding", "from '../../stores/companyAccountStore'"],
  ["scoped list", "companyAccountApi.getAll(companyId!)"],
  ["create action", "companyAccountApi.create(input)"],
  ["update action", "companyAccountApi.update(row.id, input)"],
  [
    "preview persistence",
    "const previewStorageKey = 'accounting-preview-company-accounts-v2'",
  ],
];
const requiredContractLedgerWorkspaceSnippets = [
  ["scoped document source", "useDocumentRecords('contract')"],
  ["actual record detail", "state.setViewingId(row.id)"],
  ["real link guard", "documentLinked(row)"],
  ["read-only document", 'title="合同登记详情"'],
  ["confirmed editor", "onSubmit={state.save}"],
];
const requiredBusinessTagWorkspaceSnippets = [
  ["store binding", "from '../../stores/businessTagStore'"],
  ["scoped list", "useScopedCollection<BusinessTag>"],
  ["actual native source", "invoke('get_business_tags',{companyId})"],
  ["create action", "createBusinessTag(payload)"],
  ["update action", "updateBusinessTag(original.id,payload)"],
  ["preview persistence", "saveBusinessTagPreview(localStorage,input,original?.id)"],
  ["original snapshot", "assertBusinessTagOriginal(original,fresh.find"],
];
const requiredVoucherRecycleWorkspaceSnippets = [
  ["list refresh", "getDeletedVouchers(companyId)"],
  ["restore action", "restoreVoucher(voucher.id, companyId)"],
  ["scoped read error surface", "readError ?"],
];
const requiredCompanyInfoWorkspaceSnippets = [
  ["company refresh", "get_company_profile_context"],
  ["company update", "updateCompany(selectedCompanyId,input)"],
  ["scope isolation", "useScopedCollection<Context>"],
  ["original definition", "assertCompanyProfileCurrent(before,current.company)"],
  ["read-only record", "<CompanyDocument"],
  ["credential boundary", "不会保存税局、个税或工商密码"],
];
const requiredAuditLogWorkspaceSnippets = [
  ["audit query", "automationApi.getOperationAuditLogs"],
  ["company scope", "validateAuditRows(rows,companyId)"],
  ["immutable boundary", "不提供新增、修改、删除或覆盖历史记录"],
];
const requiredBackupRestoreWorkspaceSnippets = [
  ["backup list", "backupApi.listLocalBackups"],
  ["backup create", "backupApi.createLocalBackup"],
  ["backup verify", "backupApi.verifyLocalBackup"],
  ["restore scheduling", "backupApi.scheduleLocalBackupRestore"],
  ["restart-safe receipt", "!scheduled.restartRequired"],
  ["visible restart boundary", "待下次启动执行全库恢复"],
];
const requiredPrintTemplateWorkspaceSnippets = [
  ["controlled source", "fixedPrintTemplatePreviews"],
  ["release boundary", "随应用版本受控发布"],
];
const requiredVoucherWorkspaceSnippets = [
  [
    "scoped query",
    "readVoucherCollection({ company_id: companyId, period_id: periodId",
  ],
  ["approval action", "approveVoucher(voucher.id, companyId)"],
  ["batch approval", "batchApprove(selectedIds, companyId)"],
  ["closed period boundary", "已结账账期不允许反审核"],
];
const requiredVoucherDetailWorkspaceSnippets = [
  ["voucher lookup", "getVoucher(voucherId, companyId)"],
  ["entry lookup", "getVoucherEntries(nextVoucher.id)"],
  ["log lookup", "getVoucherLogs(nextVoucher.id)"],
];
const requiredRiskCheckWorkspaceSnippets = [
  ["scoped sources", "usePeriodEndData('risk')"],
  ["risk mapper", "periodRiskFindings(data)"],
  ["source detail", 'label="风险检查详情"'],
  ["write boundary", "风险页不会直接改写会计数据"],
];
const requiredInvoiceVoucherMatchingWorkspaceSnippets = [
  [
    "invoice query",
    "invoiceApi.getAll(companyId, undefined, period.id)",
  ],
  [
    "voucher query",
    "readVoucherCollection({ company_id: companyId, period_id: period.id })",
  ],
  [
    "matching action",
    "invoke('match_invoice_to_voucher', { invoiceId: selected.id, voucherId: selectedVoucher.id, companyId })",
  ],
];
const requiredAgingWorkspaceSnippets = [
  [
    "receivable query",
    "settlementRecordApi.getSettlementRecords({ companyId, settlementType: 'receivable' })",
  ],
  [
    "payable query",
    "settlementRecordApi.getSettlementRecords({ companyId, settlementType: 'payable' })",
  ],
];
const requiredCounterpartyReportWorkspaceSnippets = [
  ["settlement query", "settlementRecordApi.getSettlementRecords({ companyId, period: periodLabel, settlementType: mode })"],
  ["summary workflow", "buildCounterpartySummary(records, mode)"],
  ["detail workflow", "buildCounterpartyDetail(records, mode)"],
  ["read-only boundary", "报表页不直接修改业务记录"],
];
const requiredCounterpartyBookWorkspaceSnippets = [
  ["native book query", "readCounterpartyBook(input)"],
  ["response scope guard", "validateCounterpartyBook(next, input)"],
  ["late response guard", "scopeRef.current === scope && requestRef.current === request"],
  ["unknown opening boundary", "Boolean(data?.opening_issues.length)"],
  ["journal entries", "LedgerEntryTable"],
];
const requiredOperatingAnalysisWorkspaceSnippets = [
  ["balance sheet query", "getBalanceSheet(periodId)"],
  ["income statement query", "getIncomeStatement(periodId)"],
  ["status analysis", "buildOperatingStatus(result)"],
  ["performance analysis", "buildOperatingPerformance(result)"],
  ["read-only boundary", "如需修正，请回到凭证或报表公式处理"],
];
const requiredLedgerReportWorkspaceSnippets = [
  ["trial balance query", "fetchTrialBalance(periodId)"],
  ["general ledger query", "getGeneralLedger(periodId)"],
  ["read-only boundary", "账簿页仅查询当前账套与账期"],
];
const requiredLedgerDetailWorkspaceSnippets = [
  [
    "subsidiary ledger query",
    "getSubsidiaryLedger(periodId, selectedAccountCode)",
  ],
  [
    "auxiliary ledger query",
    "fetchAuxiliaryLedger({ auxiliary_item_id: selectedItemId, company_id: selectedCompanyId, period_id: periodId,",
  ],
  [
    "auxiliary balance query",
    "fetchAuxiliaryBalance(selectedCategoryId, periodId, selectedCompanyId)",
  ],
];
const requiredFinancialStatementWorkspaceSnippets = [
  ["balance sheet query", "getBalanceSheet(periodId)"],
  ["quarter period scope", "quarterPeriods(periods, periodId)"],
  ["income statement query", "incomePeriodIds.map((id) => getIncomeStatement(id))"],
  ["cash flow query", "cashFlowPeriodIds.map((id) => getCashFlowStatement(id))"],
  ["quarter income aggregation", "aggregateIncomeQuarter(nextIncomeStatements)"],
  ["quarter cash flow aggregation", "aggregateCashFlowQuarter(nextCashFlowStatements)"],
  ["read-only boundary", "报表页仅查询当前账套与账期"],
];
const requiredClosingTasksWorkspaceSnippets = [
  ["scoped sources", "usePeriodEndData('closing')"],
  ["complete checks", "closingChecklist(data)"],
  ["close action", "'close_period',{input:{period_id:state.scope.periodId}}"],
  ["explicit confirmation", 'label="结账确认"'],
  ["controlled boundary", "不会自动结账"],
];
const requiredDeclarationCalendarWorkspaceSnippets = [
  ["actual scoped calendar sources", "useTaxData(true)"],
  ["date grid", "taxMonthDays(month)"],
  ["actual schedule details", "viewingSchedule?.calculationBasis"],
];
const requiredTaxReportWorkspaceSnippets = [
  [
    "scoped task source",
    "useTaxData()",
  ],
  ["confirmation action", "automationApi.confirmTaxDeclarationTask"],
  ["external boundary", "此次仅作本地确认，不提交税局或发起扣款"],
  ["actual document", "<TaxTaskDocument task={selected}"],
];
const requiredAiOperationsWorkspaceSnippets = [
  [
    "job query",
    "api.getAutomationJobs({ companyId: scope.companyId, period: scope.period })",
  ],
  ["job create", "automationApi.createAutomationJob(input)"],
  ["review action", "automationApi.updateAutomationJobStatus({"],
  ["provider query", "api.getAiProviderConfigs({"],
  ["provider configuration", "automationApi.upsertAiProviderConfig({"],
  ["recognition execution", "automationApi.runAiRecognitionJob({"],
  ["training definition workspace", "AiTrainingRulesWorkspace"],
  ["credential boundary", "凭据不写入数据库"],
  ["disclosure boundary", "用户逐次确认后发送所选文件"],
  ["posting boundary", "不会自动生成或入账凭证"],
];
const requiredFileCenterWorkspaceSnippets = [
  ["attachment registration", "registerAttachmentFiles"],
  ["attachment association", "associateAttachment"],
  ["import registration", "recordLocalImportJob"],
  ["download jobs", "listExportJobs"],
  ["original download", "downloadExportArtifact"],
  ["actual original activity", "listExportActivity"],
  ["audit records", "useAuditLogs"],
  ["actual original validation", "verifiedAttachmentBytes"],
];
const requiredDocumentBusinessWorkspaceSnippets = [
  ['domain data binding', 'useDocumentRecords(mode)'],
  ['document windows', '<DocumentWindows state={state} />'],
  ['receipt ledger', '票据收付登记台账'],
  ['expense ledger', '费用报销登记表'],
];
const requiredBillListWorkspaceSnippets = [
  ["bank ledger delegation", "from './BankStatementWorkspace'"],
  ["bill-specific workflow", '<BankStatementWorkspace view="bills" />'],
];
const requiredInitializationWorkspaceSnippets = [
  ["initial balance save", "saveInitialBalance({ period_id: periodId"],
  ["initial balance read", "getInitialBalances(periodId, companyId)"],
  ["initial balance validation", "validateInitialBalances(periodId, companyId)"],
  ["initial balance finalize", "finalizeInitialBalances(periodId, companyId)"],
  [
    "tax task query",
    "automationApi.getTaxDeclarationTasks({ companyId, period: periodLabel })",
  ],
  ["tax task save", "automationApi.upsertTaxDeclarationTask({"],
];
const requiredHistoryMigrationWorkspaceSnippets = [
  [
    "voucher query",
    "queryVouchers({ company_id: selectedCompanyId, period_id: currentPeriodId",
  ],
  ["trial balance query", "fetchTrialBalance(currentPeriodId)"],
  ["general ledger query", "getGeneralLedger(currentPeriodId)"],
  [
    "subsidiary ledger query",
    "getSubsidiaryLedger(currentPeriodId, fallbackAccountCode)",
  ],
  ["overwrite boundary", "不会覆盖当前账期"],
];
const requiredVoucherEntryWorkspaceSnippets = [
  [
    "scoped voucher number",
    "getNextVoucherNumber(currentPeriodId, selectedCompanyId)",
  ],
  ["voucher lookup", "getVoucher(id, selectedCompanyId)"],
  ["voucher create", "addVoucher({ company_id: selectedCompanyId"],
  ["voucher update", "updateVoucher({ id: loadedVoucher.id"],
  ["posting boundary", "不会自动审核、过账或修改已结账账期凭证"],
];
const requiredSystemHubWorkspaceSnippets = [
  [
    "todo query",
    "companyTodoApi.getAll({ companyId, period: currentPeriodLabel })",
  ],
  ["todo create", "companyTodoApi.create({"],
  ["todo complete", "companyTodoApi.complete({ id: todo.id, companyId })"],
  ["message boundary", "不会发送短信、邮件或外部消息"],
  ["template query", "fetchReportTemplateWorkspace(companyId)"],
];

const dedicatedRouteBindings = [
  ["accountArchive", "CompanyAccountWorkspace"],
  ["contractLedger", "ContractLedgerWorkspace"],
  ["tagArchive", "BusinessTagWorkspace"],
  ["receivableSummaryReport", "ReceivableSummaryWorkspace"],
  ["receivableDetailReport", "ReceivableDetailWorkspace"],
  ["payableSummaryReport", "PayableSummaryWorkspace"],
  ["payableDetailReport", "PayableDetailWorkspace"],
  ["operatingStatusReport", "OperatingStatusWorkspace"],
  ["operatingPerformanceReport", "OperatingPerformanceWorkspace"],
];

const dedicatedChecks = [
  [
    "company account workspace",
    companyAccountWorkspaceSource,
    requiredCompanyAccountWorkspaceSnippets,
  ],
  [
    "contract ledger workspace",
    contractLedgerWorkspaceSource,
    requiredContractLedgerWorkspaceSnippets,
  ],
  [
    "business tag workspace",
    businessTagWorkspaceSource,
    requiredBusinessTagWorkspaceSnippets,
  ],
  [
    "voucher recycle workspace",
    voucherRecycleWorkspaceSource,
    requiredVoucherRecycleWorkspaceSnippets,
  ],
  [
    "company information workspace",
    companyInfoWorkspaceSource,
    requiredCompanyInfoWorkspaceSnippets,
  ],
  [
    "audit log workspace",
    auditLogWorkspaceSource,
    requiredAuditLogWorkspaceSnippets,
  ],
  [
    "backup restoration workspace",
    backupRestoreWorkspaceSource,
    requiredBackupRestoreWorkspaceSnippets,
  ],
  [
    "print template workspace",
    printTemplateWorkspaceSource,
    requiredPrintTemplateWorkspaceSnippets,
  ],
  [
    "voucher workspace",
    voucherWorkspaceSource,
    requiredVoucherWorkspaceSnippets,
  ],
  [
    "voucher detail workspace",
    voucherDetailWorkspaceSource,
    requiredVoucherDetailWorkspaceSnippets,
  ],
  [
    "risk check workspace",
    riskCheckWorkspaceSource,
    requiredRiskCheckWorkspaceSnippets,
  ],
  [
    "invoice voucher matching workspace",
    invoiceVoucherMatchingWorkspaceSource,
    requiredInvoiceVoucherMatchingWorkspaceSnippets,
  ],
  ["aging workspace", agingWorkspaceSource, requiredAgingWorkspaceSnippets],
  ["counterparty report workspace", counterpartyReportWorkspaceSource, requiredCounterpartyReportWorkspaceSnippets],
  ["counterparty book workspace", counterpartyBookWorkspaceSource, requiredCounterpartyBookWorkspaceSnippets],
  ["counterparty book API", counterpartyBookApiSource, [["registered native book bridge", "get_counterparty_book_report"]]],
  ["operating analysis workspace", operatingAnalysisWorkspaceSource, requiredOperatingAnalysisWorkspaceSnippets],
  [
    "ledger report workspace",
    ledgerReportWorkspaceSource,
    requiredLedgerReportWorkspaceSnippets,
  ],
  [
    "ledger detail workspace",
    ledgerDetailWorkspaceSource,
    requiredLedgerDetailWorkspaceSnippets,
  ],
  [
    "financial statement workspace",
    financialStatementWorkspaceSource,
    requiredFinancialStatementWorkspaceSnippets,
  ],
  [
    "closing tasks workspace",
    closingTasksWorkspaceSource,
    requiredClosingTasksWorkspaceSnippets,
  ],
  ["period-end data hook", read("src/lib/usePeriodEndData.ts"), [["scoped collection", "useScopedCollection<PeriodEndSnapshot>"], ["actual source loader", "readPeriodEndSnapshot(scope,invoke"]]],
  ["company profile sources", read("src/lib/companyProfileWorkflow.js"), [["actual context ownership", "validateCompanyProfileContext(context,companyId)"], ["complete original", "expected_company:original"], ["initialized policy", "validateCompanyProfileChanges(original,input,locked)"], ["strict saved companies", "readCompanyProfileCompanies(storage)"], ["strict persistence", "storage.setItem(companyProfileStorageKey"], ["receipt quarantine", "CompanyProfileReceiptError"]]],
  ["account settings sources", read('src/pages/operations/AccountCodeWorkspace.tsx')+read('src/lib/accountSettingsWorkflow.js'), [["scoped collection", "useScopedCollection<AccountCode>"], ["actual chart", "'get_account_codes',{companyId}"], ["original compare", "assertAccountOriginal(editor"], ["native original", "expectedAccount:row"], ["read-only document", "title=\"科目原定义\""], ["keyword parent", "VoucherAccountCombobox"], ["strict preview save", "storage.setItem(accountStorageKey"], ["receipt quarantine", "AccountReceiptError"]]],
  ["auxiliary settings sources", read('src/pages/operations/AuxiliaryWorkspace.tsx')+read('src/lib/auxiliarySettingsWorkflow.js'), [["scoped source", "useScopedCollection<Bundle>"], ["actual categories", "invoke('get_auxiliary_categories',{companyId})"], ["actual items", "invoke('get_all_auxiliary_items',{companyId})"], ["actual chart", "invoke('get_account_codes',{companyId})"], ["original compare", "assertAuxiliaryOriginal(kind,original"], ["read-only definition", "titleFor(view.kind)+'原定义'"], ["keyword account", "VoucherAccountCombobox"], ["strict shared storage", "storage.setItem(archivePreviewKey"], ["receipt quarantine", "AuxiliaryReceiptError"]]],
  ["period management workspace", read("src/pages/operations/PeriodManagementWorkspace.tsx"), [["scoped collection", "useScopedCollection<AccountingPeriod>"], ["period source", "'get_accounting_periods',{companyId}"], ["validated periods", "validatePeriodCollection"], ["actual reopen", "'reopen_period',{periodId:id}"], ["complete closing gate", "navigate('/period-closing')"]]],
  ["settlement rule workspace", read("src/pages/operations/SettlementRuleWorkspace.tsx"), [["actual scoped sources", "readSettlementSettings(companyId,invoke)"], ["validated write", "validateSettlementRuleInput"], ["keyword account selection", "VoucherAccountCombobox"], ["historical definition", "ruleHasHistory"], ["native create and update", "existing?'update_settlement_rule':'create_settlement_rule'"], ["native delete", "'delete_settlement_rule'"]]],
  ["settlement settings sources", read("src/lib/settlementRuleWorkflow.js"), [["actual rules", "call('get_settlement_rules', { companyId })"], ["actual accounts", "call('get_account_codes', { companyId })"], ["actual voucher words", "call('get_voucher_words', { companyId })"], ["source validation", "validateAccountSubjects"], ["actual historical association", "rule.has_history"], ["storage failure propagation", "storage.setItem(settlementRulesKey"]]],
  ["tax data scope", read("src/lib/useTaxData.ts"), [["scoped collection", "useScopedCollection<TaxSnapshot>"], ["actual loader", "readTaxSnapshot(scope, automationApi, { calendar })"], ["period ownership", "row.company_id === companyId"]]],
  ["matching rule workspace", read("src/pages/operations/MatchingRuleWorkspace.tsx"), [["scoped collection", "useScopedCollection<RuleData>"], ["actual sources", "readMatchingRuleData(scope, invoke"], ["read-only detail", "<RuleDefinition rule={viewing}"], ["explicit account", "<VoucherAccountCombobox"], ["actual original snapshot", "expected_rule: pending.original"], ["confirmed change", "!ready || !ack"]]],
  ["matching rule sources", read("src/lib/matchingRuleWorkflow.js"), [["actual rules", "call('get_matching_rules'"], ["actual chart", "call('get_account_codes'"], ["actual report items", "call('get_report_items'"], ["actual voucher templates", "call('get_voucher_templates'"], ["scope guard", "validateMatchingRules(rows, scope)"], ["strict preview storage", "storage.setItem(matchingPreviewStorageKey"]]],
  ["template settings workspace", read("src/pages/operations/TemplateSettingsWorkspace.tsx"), [["scoped loading", "readTemplateSettings(companyId, mode, invoke"], ["full entries", "rows.map(row => row.entry)"], ["actual subjects", "VoucherAccountCombobox"], ["read-only document", "<TemplateDocument entries={view.entries}"], ["snapshot conflict", "expectedTemplate: original.template"], ["explicit deletion", "delete_voucher_template"]]],
  ["template settings sources", read("src/lib/templateSettingsWorkflow.js"), [["actual digests", "invoke('get_common_digests'"], ["actual types", "invoke('get_voucher_template_types'"], ["actual templates", "invoke('get_voucher_templates'"], ["actual subjects", "call('get_account_codes'"], ["actual auxiliary links", "call('get_account_auxiliary_links'"], ["complete raw document", "JSON.parse(header.entries_json)"], ["strict persistence", "storage.setItem(templateSettingsStorageKeys[kind]"]]],
  ["report formula workspace", read("src/pages/operations/ReportFormulaWorkspace.tsx"), [["scoped source", "readReportFormulaData(scope, invoke"], ["validated input", "reportItemInput"], ["actual account search", "VoucherAccountCombobox"], ["read-only definition", "<ItemDefinition item={view}"], ["original definition", "expectedItem: original"], ["null-formula mode", "无科目公式"], ["actual activation", "isEnabled: input.is_enabled"], ["read-only source cloning", "expectedTemplate: template, expectedItems: sourceItems"]]],
  ["report formula sources", read("src/lib/reportFormulaWorkflow.js"), [["actual templates", "invoke('get_report_templates'"], ["actual rows", "invoke('get_report_items'"], ["actual subjects", "invoke('get_account_codes'"], ["actual history", "invoke('get_report_formula_notes'"], ["real standard", "row.accounting_system !== scope.accountingSystem"], ["strict persistence", "storage.setItem(reportFormulaKeys.items"], ["company isolation", "row.company_id === scope.companyId"]]],
  ["AI scoped sources", read('src/lib/aiOperationsWorkflow.js'), [["actual task query", "api.getAutomationJobs({ companyId: scope.companyId, period: scope.period })"], ["actual service query", "api.getAiProviderConfigs({ companyId: scope.companyId })"], ["original recognition responses", "invoke('get_ai_recognition_runs'"], ["period validation", "row.period !== scope.period"], ["confidence bounds", "row.confidence > 1"], ["strict browser writes", "storage.setItem(aiPreviewKey"]]],
  ["AI record workflow", read('src/pages/operations/AiRecordWorkspace.tsx'), [["scope isolation", "useScopedCollection<AiData>"], ["full source revalidation", "assertAiCurrent(popup.job, actual)"], ["viewed recognition response", "expectedRun = raw"], ["original job compare", "expectedJob: actual"], ["original service compare", "expectedConfig: provider"], ["keyword subjects", "VoucherAccountCombobox"], ["readonly signed paper", "VoucherSheetTable"], ["explicit disclosure", "已核对本次文件、接收服务，并同意本次外发"]]],
  ["archive profile workspace", read('src/pages/operations/ArchiveProfileWorkspace.tsx'), [["scope isolation", "useScopedCollection<ArchiveData>"], ["actual source", "readArchiveWorkspace(companyId, invoke"], ["read-only definition", "<ArchiveDocument row={viewing}"], ["keyword subjects", "VoucherAccountCombobox"], ["original definition", "expected_item:original"], ["status original", "expectedItem:original"], ["actual native save", "'update_auxiliary_item':'create_auxiliary_item'"], ["actual native state", "'toggle_auxiliary_item'"]]],
  ["archive profile sources", read('src/lib/archiveProfileWorkflow.js'), [["real categories", "invoke('get_auxiliary_categories'"], ["real items", "invoke('get_all_auxiliary_items'"], ["real subjects", "invoke('get_account_codes'"], ["subject scope", "validateAccountSubjects(bundle.accounts,companyId)"], ["strict original remarks", "readArchiveMetadata"], ["strict persistence", "storage.setItem(archivePreviewKey"]]],
  ["tax sources and lifecycle", read("src/lib/taxWorkflow.js"), [["actual tasks", "api.getTaxDeclarationTasks"], ["actual schedules", "api.getTaxDeclarationSchedules"], ["task validation", "validateTaxTasks(response.data, scope)"], ["schedule validation", "validateTaxSchedules(result.data, tasks, scope)"], ["local versus submitted", "confirmed: '本地已确认', submitted: '渠道已提交'"], ["storage write failure", "storage.setItem(key"]]],
  ["tax declaration workspace", read("src/pages/tax/TaxWorkspace.tsx"), [["scoped source", "useTaxData()"], ["actual manual save", "automationApi.upsertTaxDeclarationTask(input)"], ["read-only detail", "<TaxTaskDocument task={viewing}"], ["unchanged review source", "assertTaxSnapshotCurrent"], ["actual local confirmation", "automationApi.confirmTaxDeclarationTask"], ["explicit external action", "if(!external||!ack||!ready"], ["actual channel submit", "automationApi.submitTaxDeclarationTask"], ["actual receipt sync", "automationApi.syncTaxDeclarationReceipt"]]],
  ["period-end domain sources", read("src/lib/periodEndWorkflow.js"), [["all voucher pages", "readAllVoucherPages"], ["scoped vouchers", "{company_id:scope.companyId,period_id:scope.periodId}"], ["scoped invoices", "call('get_invoices',{companyId:scope.companyId,periodId:scope.periodId})"], ["reconciliation", "call('get_accounting_reconciliation',{periodId:scope.periodId})"], ["trial", "call('get_trial_balance',{periodId:scope.periodId})"], ["balance", "call('get_balance_sheet',{periodId:scope.periodId})"], ["preview", "call('preview_settlement_rule'"], ["unknown values", "check.available===false?null:check.source_amount"]]],
  [
    "declaration calendar workspace",
    declarationCalendarWorkspaceSource,
    requiredDeclarationCalendarWorkspaceSnippets,
  ],
  [
    "tax report workspace",
    taxReportWorkspaceSource,
    requiredTaxReportWorkspaceSnippets,
  ],
  [
    "AI operations workspace",
    aiOperationsWorkspaceSource,
    requiredAiOperationsWorkspaceSnippets,
  ],
  [
    "file center workspace",
    fileCenterWorkspaceSource,
    requiredFileCenterWorkspaceSnippets,
  ],
  [
    "document business workspace",
    documentBusinessWorkspaceSource,
    requiredDocumentBusinessWorkspaceSnippets,
  ],
  ['document domain data', documentDataSource, [['native read', 'documentRecordApi.getDocumentRecords({ companyId: companyId!, period: period! })'], ['native create', 'documentRecordApi.createDocumentRecord(input)'], ['native update', 'documentRecordApi.updateDocumentRecord({ ...input, id: editing.id, expectedRecord: editing })'], ['source guard', 'validateDocumentCollection(response.data, { companyId, period })']]],
  ['business tag sources', read('src/lib/businessTagWorkflow.js'), [['strict ownership','validateBusinessTags(rows,companyId)'], ['original snapshot','expected_tag:original||null'], ['exact originals','assertBusinessTagOriginal(original,current)'], ['real preview persistence','saveBrowserPreviewBusinessTags(input.company_id'], ['uncertain receipt','BusinessTagReceiptError']]],
  ['document domain controls', documentControlsSource, [['source draft', 'buildVoucherSourcePath({ kind: \'document_record\', id: row.id })'], ['posting boundary', '不自动生成或过账凭证']]],
  [
    "bill list workspace",
    billListWorkspaceSource,
    requiredBillListWorkspaceSnippets,
  ],
  [
    "initialization workspace",
    initializationWorkspaceSource,
    requiredInitializationWorkspaceSnippets,
  ],
  [
    "history migration workspace",
    historyMigrationWorkspaceSource,
    requiredHistoryMigrationWorkspaceSnippets,
  ],
  [
    "voucher entry workspace",
    voucherEntryWorkspaceSource,
    requiredVoucherEntryWorkspaceSnippets,
  ],
  [
    "system hub workspace",
    systemHubWorkspaceSource,
    requiredSystemHubWorkspaceSnippets,
  ],
];

function normalizeContractSource(value) {
  return value
    .replace(/["']/g, "'")
    .replace(/\s+/g, "")
    .replace(/,([}\]])/g, "$1")
    .replace(/,\)/g, ")");
}

function includesContract(source, contract) {
  return normalizeContractSource(source).includes(
    normalizeContractSource(contract),
  );
}

function verifySnippets(label, source, requirements) {
  if (!source) return [`${label}: source file is missing`];
  return requirements
    .filter(([, snippet]) => !includesContract(source, snippet))
    .map(([name, snippet]) => `${label}: ${name} missing snippet: ${snippet}`);
}

function modulePath(importPath) {
  return importPath.startsWith("./") ? `src/${importPath.slice(2)}.tsx` : "";
}

const lazyWorkspaceFiles = [
  ...new Set(
    [
      ...appSource.matchAll(
        /const\s+\w+\s*=\s*lazy\(\(\)\s*=>\s*import\(['"]([^'"]+)['"]/gs,
      ),
    ]
      .map((match) => modulePath(match[1]))
      .filter((file) => /^src\/pages\/(operations|tax|agency)\//.test(file)),
  ),
].sort();

const delegatedWorkspaceImports = new Map([
  ['src/pages/operations/AiOperationsWorkspace.tsx', "from './AiRecordWorkspace'"],
  ['src/pages/operations/BillListWorkspace.tsx', "from './BankStatementWorkspace'"],
  [
    "src/pages/operations/PayableSettlementWorkspace.tsx",
    "from './SettlementWorkspace'",
  ],
  [
    "src/pages/operations/ReceivableSettlementWorkspace.tsx",
    "from './SettlementWorkspace'",
  ],
  [
    "src/pages/operations/PurchaseManagementWorkspace.tsx",
    "from './BusinessOrderWorkspace'",
  ],
  [
    "src/pages/operations/SalesManagementWorkspace.tsx",
    "from './BusinessOrderWorkspace'",
  ],
]);
const fixedReferenceWorkspaces = new Map([
  [
    "src/pages/operations/PrintTemplateWorkspace.tsx",
    "fixedPrintTemplatePreviews",
  ],
]);
const liveBindingMarkers = [
  "from '../../lib/useDocumentRecords'",
  "from '../../lib/usePeriodEndData'",
  "from '../../lib/api'",
  "from '../../stores/",
  "window.localStorage",
  "recordLocalAttachment",
  "recordLocalImportJob",
  "loadBrowserPreviewOpenPeriod",
];

const workspaceBindingErrors = lazyWorkspaceFiles.flatMap((file) => {
  if (!existsSync(file)) return [`routed workspace source is missing: ${file}`];
  const source = read(file);
  const delegatedImport = delegatedWorkspaceImports.get(file);
  if (delegatedImport)
    return includesContract(source, delegatedImport)
      ? []
      : [`${file}: delegated live workspace import is missing`];
  const fixedReference = fixedReferenceWorkspaces.get(file);
  if (fixedReference)
    return includesContract(source, fixedReference)
      ? []
      : [`${file}: controlled reference data source is missing`];
  return liveBindingMarkers.some((marker) => includesContract(source, marker))
    ? []
    : [
        `${file}: no API, store, persistent preview, or local file registry binding found`,
      ];
});

const invokeSources = sourceFiles("src").map(read);
const invokedCommands = [
  ...new Set(
    invokeSources.flatMap((source) =>
      [...source.matchAll(/invoke[^\(]*\(\s*['"]([^'"]+)['"]/g)].map(
        (match) => match[1],
      ),
    ),
  ),
].sort();
const handlerBlock =
  rustEntrySource.match(/generate_handler!\s*\[([\s\S]*?)\]\);/)?.[1] || "";
const registeredCommands = new Set(
  [...handlerBlock.matchAll(/commands::[\w:]+::(\w+)/g)].map(
    (match) => match[1],
  ),
);
const commandAttributePattern =
  /#\[tauri::command\]\s*(?:(?:\/\/\/[^\n]*|#\[[^\]\n]+\])\s*)*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/g;
const attributedCommands = new Set(
  readdirSync("src-tauri/src/commands")
    .filter((file) => file.endsWith(".rs"))
    .flatMap((file) => [
      ...read(`src-tauri/src/commands/${file}`).matchAll(commandAttributePattern),
    ])
    .map((match) => match[1]),
);
const unregisteredCommands = invokedCommands.filter(
  (command) => !registeredCommands.has(command),
);
const uninvokedRegisteredCommands = [...registeredCommands]
  .filter((command) => !invokedCommands.includes(command))
  .sort();
const unregisteredCommandAnnotations = [...attributedCommands]
  .filter((command) => !registeredCommands.has(command))
  .sort();
const registeredCommandsWithoutAnnotations = [...registeredCommands]
  .filter((command) => !attributedCommands.has(command))
  .sort();

const errors = [
  ...(!rustEntrySource.includes('backup_activation::open_database(app_data_dir).await') || !/async fn open_database[\s\S]*?apply_pending_restore_safely\(&directory\)\.await;[\s\S]*?let opened = Database::new\(directory.clone\(\)\)\.await;/.test(read('src-tauri/src/commands/backup_activation.rs'))
    ? ['backup restoration must apply the pending restore before opening database connections'] : []),
  ...(existsSync("src/pages/operations/BusinessModulePage.tsx")
    ? ["retired generic BusinessModulePage.tsx still exists"]
    : []),
  ...(appSource.includes("BusinessModulePage")
    ? ["application still references the retired generic business page"]
    : []),
  ...(lazyWorkspaceFiles.length !== 63
    ? [
        `routed operational workspace file count must remain 63, received ${lazyWorkspaceFiles.length}`,
      ]
    : []),
  ...(invokedCommands.length < 200
    ? [
        `front-end command coverage unexpectedly dropped to ${invokedCommands.length}`,
      ]
    : []),
  ...dedicatedChecks.flatMap(([label, source, requirements]) =>
    verifySnippets(label, source, requirements),
  ),
  ...dedicatedRouteBindings.flatMap(([kind, component]) => [
    ...(registrySource.includes(`'${kind}',`)
      ? []
      : [`business module kind is missing: ${kind}`]),
    ...(appSource.includes(`<${component} />`)
      ? []
      : [`dedicated route component is missing: ${component}`]),
  ]),
  ...workspaceBindingErrors,
  ...unregisteredCommands.map(
    (command) =>
      `front-end invoke command is not registered in Rust: ${command}`,
  ),
  ...uninvokedRegisteredCommands.map(
    (command) =>
      `registered Rust command is not invoked by the front end: ${command}`,
  ),
  ...unregisteredCommandAnnotations.map(
    (command) => `Rust command attribute is not registered by Tauri: ${command}`,
  ),
  ...registeredCommandsWithoutAnnotations.map(
    (command) => `registered Tauri command has no command attribute: ${command}`,
  ),
];

if (errors.length > 0) {
  console.error("Live data verification failed:");
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

console.log("Live data verification passed:");
console.log(
  JSON.stringify(
    {
      routedWorkspaceFiles: lazyWorkspaceFiles.length,
      dedicatedWorkspaceContracts: dedicatedChecks.length,
      delegatedWorkspaceFiles: delegatedWorkspaceImports.size,
      controlledReferenceWorkspaces: fixedReferenceWorkspaces.size,
      frontendInvokeCommands: invokedCommands.length,
      registeredRustCommands: registeredCommands.size,
      attributedRustCommands: attributedCommands.size,
      unregisteredInvokeCommands: unregisteredCommands.length,
      uninvokedRegisteredCommands: uninvokedRegisteredCommands.length,
      unregisteredCommandAnnotations: unregisteredCommandAnnotations.length,
      registeredCommandsWithoutAnnotations:
        registeredCommandsWithoutAnnotations.length,
      legacyGenericWorkspacePresent: false,
    },
    null,
    2,
  ),
);
