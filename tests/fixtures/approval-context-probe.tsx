import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { ApprovalDrawer } from '../../src/components/operations/ApprovalDrawer'
import type { ApprovalRecord } from '../../src/lib/approvalPolicy'

export function mountApprovalContextProbe(record: ApprovalRecord) {
  const host = document.createElement('div')
  document.body.append(host)
  const probe = createRoot(host)
  const close = () => queueMicrotask(() => { probe.unmount(); host.remove() })
  probe.render(createElement(ApprovalDrawer, {
    record,
    companyName: '审批上下文隔离验收',
    currentCompanyId: 'foreign-company',
    currentPeriod: '2026-12',
    onClose: close,
    onDecided: close,
  }))
}
