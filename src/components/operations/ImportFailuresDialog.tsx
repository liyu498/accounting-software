import { useMemo, useState } from 'react'
import type { LocalImportJob } from '../../lib/localFileRegistry'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { DocumentDialog } from './DocumentDialog'
import { OperationalPagination } from './OperationalPagination'

export function ImportFailuresDialog({ job, onClose }: { job: LocalImportJob; onClose: () => void }) {
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const sorted = useMemo(() => [...(job.failureRows || [])].sort((a, b) => a.rowNumber - b.rowNumber), [job.failureRows])
  const failures = paginateOperationalRows(sorted, page, pageSize)
  return <DocumentDialog title="导入失败行" width="max-w-2xl" onClose={onClose}>
    <p className="px-4 py-2 text-xs tabular-nums [overflow-wrap:anywhere]">{job.fileName} · 失败 {job.failedRowCount} 行</p>
    <table className="w-full table-fixed border-collapse text-xs">
      <thead className="bg-slate-50 dark:bg-[#18202a]"><tr>
        <th scope="col" className="w-20 px-4 py-2 text-left font-medium">源行</th>
        <th scope="col" className="px-4 py-2 text-left font-medium">失败原因</th>
      </tr></thead>
      <tbody>{failures.rows.map(row => <tr key={row.rowNumber} className="border-t border-slate-200 dark:border-[#26303d]">
        <td className="px-4 py-2 tabular-nums">{row.rowNumber}</td>
        <td className="px-4 py-2 [overflow-wrap:anywhere]">{row.message}</td>
      </tr>)}</tbody>
    </table>
    <OperationalPagination page={failures} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1) }} />
  </DocumentDialog>
}
