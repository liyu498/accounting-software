import { invoke } from './tauri'
import type { AuxiliaryBalanceRow, AuxiliaryLedgerRow, AuxiliaryOpeningIssue } from '../stores/auxiliaryStore'

export interface CounterpartyBookInput {
  company_id: string; period_id: string; account_code: string; category_id: string
  item_id?: string | null; start_date?: string; end_date?: string
}
export interface CounterpartyBookReport {
  company_id: string; period_id: string; category_id: string; selected_item_id: string | null
  account_code: string; account_name: string; category_name: string
  start_date: string; end_date: string; opening_period_id: string
  ledger_opening: number; ledger_ending: number; unassigned_entry_count: number
  rows: AuxiliaryBalanceRow[]; entries: AuxiliaryLedgerRow[]; opening_issues: AuxiliaryOpeningIssue[]
}
export const readCounterpartyBook = (input: CounterpartyBookInput) => invoke<CounterpartyBookReport>('get_counterparty_book_report', { input })
