import { buildInvoiceJournalLines, invoiceTotalsBalance, isPostableLineKind } from './postingAmounts'
import { isUtcMidnight } from './postingDates'
import type { SalesInvoiceLineView, SalesInvoiceSummary } from './invoiceReadModel'

export const INVOICE_ATTENTION_REASONS = [
  'NO_LINES',
  'ISSUE_DATE_MISSING',
  'INVOICE_TOTALS_MISMATCH',
  'UNSUPPORTED_LINE_KIND',
  'EXCHANGE_RATE_MISSING',
  'UNPOSTABLE_INVOICE_AMOUNTS',
] as const

export type InvoiceAttentionReason = (typeof INVOICE_ATTENTION_REASONS)[number]

export const ORGANIZATION_BLOCKERS = ['POSTING_DISABLED', 'ACCOUNTS_NOT_CONFIGURED', 'BASE_CURRENCY_UNRESOLVED'] as const

export type OrganizationBlocker = (typeof ORGANIZATION_BLOCKERS)[number]

export type InvoicePostingStatus = 'posted' | 'ready' | 'attention'

export type InvoiceReadiness = {
  status: Exclude<InvoicePostingStatus, 'posted'>
  reasons: InvoiceAttentionReason[]
  operationDateRequired: boolean
  defaultOperationDate: string | null
}

export type OrganizationPostingState = {
  postingEnabled: boolean
  receivableAccountId: string | null
  vatOutputAccountId: string | null
  baseCurrencyCode: string | null
}

const PLACEHOLDER_ACCOUNT = 'placeholder-account'

export function organizationBlockers(state: OrganizationPostingState): OrganizationBlocker[] {
  const blockers: OrganizationBlocker[] = []
  if (!state.postingEnabled) blockers.push('POSTING_DISABLED')
  if (!state.receivableAccountId || !state.vatOutputAccountId) blockers.push('ACCOUNTS_NOT_CONFIGURED')
  if (!state.baseCurrencyCode) blockers.push('BASE_CURRENCY_UNRESOLVED')
  return blockers
}

function calendarDayOf(issueDate: Date): string {
  return issueDate.toISOString().slice(0, 10)
}

export function assessInvoiceReadiness(
  invoice: Pick<SalesInvoiceSummary, 'issueDate' | 'currencyCode' | 'grandTotalGrossAmount'>,
  lines: ReadonlyArray<Pick<SalesInvoiceLineView, 'id' | 'kind' | 'totalNetAmount' | 'taxAmount'>>,
  baseCurrencyCode: string | null,
): InvoiceReadiness {
  const reasons: InvoiceAttentionReason[] = []
  const issueDate = invoice.issueDate ? new Date(invoice.issueDate) : null
  const validIssueDate = issueDate && Number.isFinite(issueDate.getTime()) ? issueDate : null

  if (lines.length === 0) reasons.push('NO_LINES')
  if (!validIssueDate) reasons.push('ISSUE_DATE_MISSING')
  const totalsBalance = lines.length > 0 && invoiceTotalsBalance(invoice, lines)
  if (lines.length > 0 && !totalsBalance) reasons.push('INVOICE_TOTALS_MISMATCH')
  const allPostable = lines.every((line) => isPostableLineKind(line.kind))
  if (!allPostable) reasons.push('UNSUPPORTED_LINE_KIND')
  if (baseCurrencyCode && invoice.currencyCode !== baseCurrencyCode) reasons.push('EXCHANGE_RATE_MISSING')
  if (lines.length > 0 && totalsBalance && allPostable) {
    const accountByLineId = new Map(lines.map((line) => [line.id, PLACEHOLDER_ACCOUNT]))
    const journal = buildInvoiceJournalLines(invoice, lines, accountByLineId, {
      receivableAccountId: PLACEHOLDER_ACCOUNT,
      vatOutputAccountId: PLACEHOLDER_ACCOUNT,
    })
    if (!journal.ok) reasons.push('UNPOSTABLE_INVOICE_AMOUNTS')
  }

  const operationDateRequired = validIssueDate ? !isUtcMidnight(validIssueDate) : false
  return {
    status: reasons.length > 0 ? 'attention' : 'ready',
    reasons,
    operationDateRequired,
    defaultOperationDate: validIssueDate && !operationDateRequired ? calendarDayOf(validIssueDate) : null,
  }
}
