import { useEffect, useState } from 'react'
import { DocumentActions, DocumentCompactRows, DocumentFeedback, DocumentHeader, DocumentIdentity, DocumentRules, DocumentSearch, DocumentSummary, DocumentWindows, documentCell, documentInput, documentMoney, documentStateText } from '../../components/operations/DocumentWorkspaceParts'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { documentLinked, documentMaterialsComplete, documentTaxRateLabel, sumDocumentMoney } from '../../lib/documentRecordWorkflow.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { useDocumentRecords } from '../../lib/useDocumentRecords'

export function DocumentRegisterWorkspace() {
  const state = useDocumentRecords('register')
  const [keyword, setKeyword] = useState(''); const [type, setType] = useState('all'); const [status, setStatus] = useState('all')
  const [page, setPage] = useState(1); const [pageSize, setPageSize] = useState(20)
  useEffect(() => { setKeyword(''); setType('all'); setStatus('all'); setPage(1) }, [state.scope])
  const types = [...new Set(state.records.map(row => row.businessType))].sort()
  const filtered = state.records.filter(row => (type === 'all' || row.businessType === type) && (status === 'all' || (status === 'linked' ? documentLinked(row) : status === 'materials' ? !documentMaterialsComplete(row) : !documentLinked(row))) && [row.documentCode, row.businessType, row.partner, row.owner].join(' ').toLowerCase().includes(keyword.trim().toLowerCase()))
  const pagination = paginateOperationalRows(filtered, page, pageSize)
  const total = sumDocumentMoney(filtered.map(row => row.amount))
  const headers = ['业务日期', '单据编号', '业务类型', '往来单位/部门', '经办人登记', '金额', '资料状态登记', '印花税税目', '登记印花税率', '登记状态', '凭证号']
  const exports = filtered.map(row => [row.businessDate, row.documentCode, row.businessType, row.partner || '', row.owner || '', row.amount, row.attachmentStatus, row.stampTaxItem || '未登记', row.stampTaxRate ?? '未登记', documentStateText(row), row.voucherNumber || ''])
  return <main className="min-h-full min-w-0 bg-slate-50 p-3 text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <section data-operational-export-root className="min-w-0 border border-slate-200 bg-white dark:border-[#26303d] dark:bg-[#141b23]">
      <DocumentHeader state={state} title="单据登记" exportHeaders={headers} exportRows={exports} exportColumnFormats={{ '登记印花税率': '0.########%' }} />
      <DocumentSummary state={state} items={[["筛选金额", documentMoney(total)], ["筛选单据", filtered.length], ["待补资料", filtered.filter(row => !documentMaterialsComplete(row)).length], ["已关联凭证", filtered.filter(documentLinked).length]]} />
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-3 dark:border-[#26303d]"><DocumentSearch value={keyword} onChange={value => { setKeyword(value); setPage(1) }} /><select aria-label="单据业务类型" value={type} onChange={event => { setType(event.target.value); setPage(1) }} className={documentInput + ' max-w-32'}><option value="all">全部业务类型</option>{types.map(value => <option key={value}>{value}</option>)}</select><select aria-label="单据范围" value={status} onChange={event => { setStatus(event.target.value); setPage(1) }} className={documentInput + ' max-w-32'}><option value="all">全部记录</option><option value="pending">未制证</option><option value="materials">待补资料</option><option value="linked">已关联凭证</option></select><span className="text-xs">单位：元</span></div>
      <DocumentFeedback state={state} />
      {state.ready && <div className="grid min-w-0 xl:grid-cols-[10rem_minmax(0,1fr)]">
        <aside aria-label="业务类型目录" className="hidden border-r border-slate-200 p-3 text-xs xl:block dark:border-[#26303d]"><h2 className="mb-3 font-medium">业务类型</h2>{['all', ...types].map(value => <button key={value} type="button" onClick={() => { setType(value); setPage(1) }} className={'flex w-full items-start justify-between gap-2 px-2 py-2 text-left ' + (type === value ? 'bg-[#e9f3f6] font-medium text-[#145369] dark:bg-[#1e2936] dark:text-[#67c6df]' : '')}><span className="break-words">{value === 'all' ? '全部单据' : value}</span><span>{value === 'all' ? state.records.length : state.records.filter(row => row.businessType === value).length}</span></button>)}</aside>
        <div className="@container min-w-0">
          <table aria-label="原始单据登记台账" className="hidden w-full table-fixed text-left text-xs @[55rem]:table"><colgroup>{[16, 12, 18, 12, 12, 12, 18].map((width, index) => <col key={index} style={{ width: width + '%' }} />)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['编号 / 日期', '业务类型', '往来方 / 经办人', '金额', '资料状态登记', '税务登记', '操作'].map(label => <th scope="col" key={label} className={documentCell + (label === '金额' ? ' text-right' : '')}>{label}</th>)}</tr></thead><tbody>{pagination.rows.map(row => <tr key={row.id}><th scope="row" className={documentCell + ' font-normal'}><DocumentIdentity row={row} state={state} /></th><td className={documentCell}>{row.businessType}</td><td className={documentCell}>{row.partner || '未登记'}<p className="mt-1 text-slate-600 dark:text-slate-400">{row.owner || '未登记经办人'}</p></td><td className={documentCell + ' break-all text-right tabular-nums'}>{documentMoney(row.amount)}</td><td className={documentCell}>{row.attachmentStatus}<p className="mt-1">{documentStateText(row)}</p></td><td className={documentCell}>{row.stampTaxItem || '税目未登记'}<p className="mt-1 text-slate-600 dark:text-slate-400">{documentTaxRateLabel(row.stampTaxRate)}</p></td><td className={documentCell}><DocumentActions row={row} state={state} /></td></tr>)}</tbody><tfoot className="bg-slate-50 font-semibold dark:bg-[#18202a]"><tr><th colSpan={3} className={documentCell}>筛选合计 · {filtered.length} 笔</th><td className={documentCell + ' break-all text-right tabular-nums'}>{documentMoney(total)}</td><td colSpan={3} /></tr></tfoot></table>
          <DocumentCompactRows rows={pagination.rows} state={state} />
          {!filtered.length && <p className="p-6 text-center text-sm">当前范围没有单据记录。</p>}
          <OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={value => { setPageSize(value); setPage(1) }} />
        </div>
      </div>}
      <DocumentRules state={state} />
    </section>
    <DocumentWindows state={state} />
  </main>
}
