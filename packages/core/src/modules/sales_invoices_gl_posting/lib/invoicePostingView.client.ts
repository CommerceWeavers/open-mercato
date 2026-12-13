import type { TranslateFn } from '@open-mercato/shared/lib/i18n/context'
import { hasFeature } from '@open-mercato/shared/security/features'
import type { InvoiceAttentionReason, InvoicePostingStatus, OrganizationBlocker } from './invoiceReadiness'

export type StatusFilterValue = 'all' | 'posted' | 'unposted' | 'attention'

export type PostingRecord = { journalEntryId: string; postedAt: string }

export type OrganizationPosting = {
  postingEnabled: boolean
  accountsConfigured: boolean
  baseCurrencyCode: string | null
  blockers: OrganizationBlocker[]
}

export type InvoiceCustomer = { name: string }

export type InvoiceRow = {
  id: string
  invoiceNumber: string
  status: string | null
  issueDate: string | null
  dueDate: string | null
  currencyCode: string
  grandTotalNetAmount: string
  taxTotalAmount: string
  grandTotalGrossAmount: string
  postingStatus: InvoicePostingStatus
  posting: PostingRecord | null
  attentionReasons: InvoiceAttentionReason[]
  operationDateRequired: boolean
  customer: InvoiceCustomer | null
}

export type InvoiceListResponse = {
  items: InvoiceRow[]
  total: number
  page: number
  pageSize: number
  totalPages: number
  totalIsCapped: boolean
  organization: OrganizationPosting
}

export type InvoiceDetailLine = {
  id: string
  lineNumber: number
  kind: string
  name: string | null
  description: string | null
  quantity: string
  quantityUnit: string | null
  totalNetAmount: string
  taxAmount: string
  totalGrossAmount: string
  postable: boolean
  revenueAccount: { id: string; number: string; description: string | null } | null
}

export type InvoiceDetailResponse = {
  invoice: Omit<InvoiceRow, 'postingStatus' | 'posting' | 'attentionReasons' | 'operationDateRequired' | 'customer'>
  lines: InvoiceDetailLine[]
  postingStatus: InvoicePostingStatus
  posting: PostingRecord | null
  attentionReasons: InvoiceAttentionReason[]
  operationDateRequired: boolean
  defaultOperationDate: string | null
  organization: OrganizationPosting
  customer: InvoiceCustomer | null
}

export const INVOICE_LIST_PAGE_SIZE = 50

export const POST_FEATURE = 'sales_invoices_gl_posting.invoices.post'
export const ACCOUNTS_VIEW_FEATURE = 'ledger.accounts.view'
export const ENTRIES_VIEW_FEATURE = 'ledger.entries.view'
export const SETTINGS_FEATURE = 'sales_invoices_gl_posting.settings.manage'
export const CUSTOMER_VIEW_FEATURE = 'sales.orders.view'

export type PostingPermissions = {
  canPost: boolean
  canOpenEntry: boolean
  canManageSettings: boolean
  canViewCustomer: boolean
}

export function postingPermissions(grantedFeatures: readonly string[] | null | undefined): PostingPermissions {
  const features = grantedFeatures ? [...grantedFeatures] : undefined
  return {
    canPost: hasFeature(features, POST_FEATURE) && hasFeature(features, ACCOUNTS_VIEW_FEATURE),
    canOpenEntry: hasFeature(features, ENTRIES_VIEW_FEATURE),
    canManageSettings: hasFeature(features, SETTINGS_FEATURE),
    canViewCustomer: hasFeature(features, CUSTOMER_VIEW_FEATURE),
  }
}

export function canOfferPosting(
  permissions: PostingPermissions,
  organization: OrganizationPosting,
  postingStatus: InvoicePostingStatus,
): boolean {
  return (
    permissions.canPost &&
    organization.postingEnabled &&
    organization.blockers.length === 0 &&
    postingStatus === 'ready'
  )
}

export function postingFormComplete(
  lines: ReadonlyArray<Pick<InvoiceDetailLine, 'id' | 'postable'>>,
  accounts: Readonly<Record<string, string>>,
  operationDateRequired: boolean,
  operationDate: string,
): boolean {
  if (lines.length === 0) return false
  if (lines.some((line) => !line.postable || !accounts[line.id])) return false
  if (operationDateRequired && !/^\d{4}-\d{2}-\d{2}$/.test(operationDate)) return false
  return true
}

export function buildPostingBody(
  lines: ReadonlyArray<Pick<InvoiceDetailLine, 'id'>>,
  accounts: Readonly<Record<string, string>>,
  operationDate: string | null,
) {
  return {
    lineAccounts: lines.map((line) => ({ salesInvoiceLineId: line.id, accountId: accounts[line.id] })),
    ...(operationDate ? { operationDate } : {}),
  }
}

export function buildListQuery(options: { page: number; status: StatusFilterValue; sortDir: 'asc' | 'desc' }): string {
  const params = new URLSearchParams()
  params.set('page', String(options.page))
  params.set('pageSize', String(INVOICE_LIST_PAGE_SIZE))
  params.set('sortDir', options.sortDir)
  if (options.status !== 'all') params.set('status', options.status)
  return params.toString()
}

const AMOUNT_PATTERN = /^(-?)(\d+)(?:\.(\d+))?$/

export function formatAmount(value: string, locale?: string): string {
  const match = AMOUNT_PATTERN.exec(value.trim())
  if (!match) return value
  const [, sign, wholeDigits, fractionDigits = ''] = match
  const fraction = fractionDigits.slice(0, 4).replace(/0+$/, '').padEnd(2, '0')
  const whole = BigInt(wholeDigits).toLocaleString(locale)
  const separator = (1.5).toLocaleString(locale).charAt(1)
  const negative = sign === '-' && (BigInt(wholeDigits) !== BigInt(0) || /[1-9]/.test(fraction))
  return `${negative ? '-' : ''}${whole}${separator}${fraction}`
}

export function formatMoney(value: string, currencyCode: string, locale?: string): string {
  return `${formatAmount(value, locale)} ${currencyCode}`
}

export function formatDay(value: string | null, locale?: string): string {
  if (!value) return '—'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '—'
  return date.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })
}

export function postingStatusVariant(status: InvoicePostingStatus): 'success' | 'info' | 'warning' {
  if (status === 'posted') return 'success'
  if (status === 'ready') return 'info'
  return 'warning'
}

export function postingStatusLabel(status: InvoicePostingStatus, t: TranslateFn): string {
  switch (status) {
    case 'posted':
      return t('sales_invoices_gl_posting.invoices.status.posted', 'Posted')
    case 'ready':
      return t('sales_invoices_gl_posting.invoices.status.ready', 'Ready to post')
    case 'attention':
      return t('sales_invoices_gl_posting.invoices.status.attention', 'Needs attention')
    default:
      return status
  }
}

export function attentionReasonLabel(reason: InvoiceAttentionReason, t: TranslateFn): string {
  switch (reason) {
    case 'NO_LINES':
      return t('sales_invoices_gl_posting.invoices.reason.noLines', 'The invoice has no lines.')
    case 'ISSUE_DATE_MISSING':
      return t('sales_invoices_gl_posting.invoices.reason.issueDateMissing', 'The invoice has no issue date.')
    case 'INVOICE_TOTALS_MISMATCH':
      return t(
        'sales_invoices_gl_posting.invoices.reason.totalsMismatch',
        'The gross total differs from the sum of the line net totals and taxes.',
      )
    case 'UNSUPPORTED_LINE_KIND':
      return t(
        'sales_invoices_gl_posting.invoices.reason.unsupportedLineKind',
        'Only product, service and shipping lines can be posted.',
      )
    case 'EXCHANGE_RATE_MISSING':
      return t(
        'sales_invoices_gl_posting.invoices.reason.exchangeRateMissing',
        'Invoices in a currency other than the base currency cannot be posted yet.',
      )
    case 'UNPOSTABLE_INVOICE_AMOUNTS':
      return t(
        'sales_invoices_gl_posting.invoices.reason.unpostableAmounts',
        'The invoice amounts cannot be posted as a journal entry.',
      )
    default:
      return reason
  }
}

export function organizationBlockerLabel(blocker: OrganizationBlocker, t: TranslateFn): string {
  switch (blocker) {
    case 'POSTING_DISABLED':
      return t('sales_invoices_gl_posting.invoices.blocker.postingDisabled', 'Sales invoice posting is turned off for this organization.')
    case 'ACCOUNTS_NOT_CONFIGURED':
      return t(
        'sales_invoices_gl_posting.invoices.blocker.accountsNotConfigured',
        'The receivable and output VAT accounts are not set in the posting settings.',
      )
    case 'BASE_CURRENCY_UNRESOLVED':
      return t('sales_invoices_gl_posting.invoices.blocker.baseCurrencyUnresolved', 'This organization has no base currency.')
    default:
      return blocker
  }
}

export function readApiErrorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === 'object') {
    const message = (body as { error?: unknown }).error
    if (typeof message === 'string' && message.length > 0) return message
  }
  return fallback
}

export function readApiErrorCode(body: unknown): string | null {
  if (body && typeof body === 'object') {
    const code = (body as { code?: unknown }).code
    if (typeof code === 'string' && code.length > 0) return code
  }
  return null
}
