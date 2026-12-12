import type { EntityManager } from '@mikro-orm/postgresql'
import type { QueryEngine } from '@open-mercato/shared/lib/query/types'
import { findOneWithDecryption, findWithDecryption } from '@open-mercato/shared/lib/encryption/find'
import { Currency } from '@open-mercato/core/modules/currencies/data/entities'
import { LedgerAccount } from '@open-mercato/core/modules/ledger/data/entities'
import { SalesInvoiceGlPosting, SalesInvoiceLineRevenueAccount } from '../data/entities'
import { readSettingsSnapshot } from './moduleConfig'
import {
  INVOICE_READ_BATCH_SIZE,
  findInvoice,
  groupLinesByInvoice,
  listInvoiceLines,
  listInvoicePage,
  type InvoiceReadScope,
  type InvoiceSortDirection,
  type SalesEntityIds,
  type SalesInvoiceLineView,
  type SalesInvoiceSummary,
} from './invoiceReadModel'
import {
  assessInvoiceReadiness,
  organizationBlockers,
  type InvoiceAttentionReason,
  type InvoicePostingStatus,
  type OrganizationBlocker,
  type OrganizationPostingState,
} from './invoiceReadiness'
import { isPostableLineKind } from './postingAmounts'

export const POSTED_FILTER_CAP = 5000

export const ATTENTION_SCAN_CAP = 2000

export type InvoiceStatusFilter = 'all' | 'posted' | 'unposted' | 'attention'

export type PostingRecordView = { journalEntryId: string; postedAt: string }

export type InvoiceListItem = SalesInvoiceSummary & {
  postingStatus: InvoicePostingStatus
  posting: PostingRecordView | null
  attentionReasons: InvoiceAttentionReason[]
  operationDateRequired: boolean
}

export type OrganizationPostingView = {
  postingEnabled: boolean
  accountsConfigured: boolean
  baseCurrencyCode: string | null
  blockers: OrganizationBlocker[]
}

export type InvoiceListResult = {
  items: InvoiceListItem[]
  total: number
  page: number
  pageSize: number
  totalPages: number
  totalIsCapped: boolean
  organization: OrganizationPostingView
}

export type RevenueAccountView = { id: string; number: string; description: string | null }

export type InvoiceDetailLine = SalesInvoiceLineView & {
  postable: boolean
  revenueAccount: RevenueAccountView | null
}

export type InvoiceDetailResult = {
  invoice: SalesInvoiceSummary
  lines: InvoiceDetailLine[]
  postingStatus: InvoicePostingStatus
  posting: PostingRecordView | null
  attentionReasons: InvoiceAttentionReason[]
  operationDateRequired: boolean
  defaultOperationDate: string | null
  organization: OrganizationPostingView
}

export type InvoiceQueryDeps = {
  em: EntityManager
  queryEngine: QueryEngine
  entityIds: SalesEntityIds
  scope: InvoiceReadScope
}

function scopeWhere(scope: InvoiceReadScope) {
  return { tenantId: scope.tenantId, organizationId: scope.organizationId }
}

export async function readOrganizationPostingState(
  em: EntityManager,
  scope: InvoiceReadScope,
): Promise<OrganizationPostingState> {
  const settings = await readSettingsSnapshot(em, scope)
  const base = await findOneWithDecryption(
    em,
    Currency,
    { ...scopeWhere(scope), isBase: true, deletedAt: null },
    undefined,
    scope,
  )
  return {
    postingEnabled: settings.postingEnabled,
    receivableAccountId: settings.receivableAccountId,
    vatOutputAccountId: settings.vatOutputAccountId,
    baseCurrencyCode: base ? String(base.code) : null,
  }
}

export function toOrganizationView(state: OrganizationPostingState): OrganizationPostingView {
  return {
    postingEnabled: state.postingEnabled,
    accountsConfigured: Boolean(state.receivableAccountId && state.vatOutputAccountId),
    baseCurrencyCode: state.baseCurrencyCode,
    blockers: organizationBlockers(state),
  }
}

function toPostingView(posting: SalesInvoiceGlPosting): PostingRecordView {
  return { journalEntryId: String(posting.journalEntryId), postedAt: posting.postedAt.toISOString() }
}

async function postingsForInvoices(
  em: EntityManager,
  scope: InvoiceReadScope,
  invoiceIds: readonly string[],
): Promise<Map<string, PostingRecordView>> {
  if (invoiceIds.length === 0) return new Map()
  const postings = await findWithDecryption(
    em,
    SalesInvoiceGlPosting,
    { ...scopeWhere(scope), salesInvoiceId: { $in: [...invoiceIds] } },
    undefined,
    scope,
  )
  return new Map(postings.map((posting) => [String(posting.salesInvoiceId), toPostingView(posting)]))
}

async function postedInvoiceIds(em: EntityManager, scope: InvoiceReadScope): Promise<{ ids: string[]; capped: boolean }> {
  const postings = await findWithDecryption(
    em,
    SalesInvoiceGlPosting,
    scopeWhere(scope),
    { fields: ['id', 'salesInvoiceId'], orderBy: { salesInvoiceId: 'ASC' }, limit: POSTED_FILTER_CAP + 1 },
    scope,
  )
  const ids = postings.map((posting) => String(posting.salesInvoiceId))
  return { ids: ids.slice(0, POSTED_FILTER_CAP), capped: ids.length > POSTED_FILTER_CAP }
}

function totalPagesOf(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize))
}

async function decorate(
  deps: InvoiceQueryDeps,
  invoices: readonly SalesInvoiceSummary[],
  baseCurrencyCode: string | null,
): Promise<InvoiceListItem[]> {
  const postings = await postingsForInvoices(deps.em, deps.scope, invoices.map((invoice) => invoice.id))
  const unpostedIds = invoices.filter((invoice) => !postings.has(invoice.id)).map((invoice) => invoice.id)
  const lines = groupLinesByInvoice(await listInvoiceLines(deps.queryEngine, deps.entityIds, deps.scope, unpostedIds))
  return invoices.map((invoice) => {
    const posting = postings.get(invoice.id) ?? null
    if (posting) {
      return { ...invoice, postingStatus: 'posted', posting, attentionReasons: [], operationDateRequired: false }
    }
    const readiness = assessInvoiceReadiness(invoice, lines.get(invoice.id) ?? [], baseCurrencyCode)
    return {
      ...invoice,
      postingStatus: readiness.status,
      posting: null,
      attentionReasons: readiness.reasons,
      operationDateRequired: readiness.operationDateRequired,
    }
  })
}

async function listAttentionInvoices(
  deps: InvoiceQueryDeps,
  options: { page: number; pageSize: number; sortDir: InvoiceSortDirection },
  baseCurrencyCode: string | null,
): Promise<{ items: InvoiceListItem[]; total: number; capped: boolean }> {
  const posted = await postedInvoiceIds(deps.em, deps.scope)
  const matches: InvoiceListItem[] = []
  let scanned = 0
  let capped = posted.capped
  for (let batch = 1; ; batch += 1) {
    const page = await listInvoicePage(deps.queryEngine, deps.entityIds, deps.scope, {
      page: batch,
      pageSize: INVOICE_READ_BATCH_SIZE,
      sortDir: options.sortDir,
      ids: { notIn: posted.ids },
    })
    const decorated = await decorate(deps, page.items, baseCurrencyCode)
    matches.push(...decorated.filter((item) => item.postingStatus === 'attention'))
    scanned += page.items.length
    if (page.items.length < INVOICE_READ_BATCH_SIZE) break
    if (scanned >= ATTENTION_SCAN_CAP) {
      capped = true
      break
    }
  }
  const start = (options.page - 1) * options.pageSize
  return { items: matches.slice(start, start + options.pageSize), total: matches.length, capped }
}

export async function listInvoicesWithPostingStatus(
  deps: InvoiceQueryDeps,
  options: { page: number; pageSize: number; sortDir: InvoiceSortDirection; status: InvoiceStatusFilter },
): Promise<InvoiceListResult> {
  const state = await readOrganizationPostingState(deps.em, deps.scope)
  const organization = toOrganizationView(state)
  const respond = (items: InvoiceListItem[], total: number, capped: boolean): InvoiceListResult => ({
    items,
    total,
    page: options.page,
    pageSize: options.pageSize,
    totalPages: totalPagesOf(total, options.pageSize),
    totalIsCapped: capped,
    organization,
  })

  if (options.status === 'attention') {
    const result = await listAttentionInvoices(deps, options, state.baseCurrencyCode)
    return respond(result.items, result.total, result.capped)
  }

  let capped = false
  let ids: { in?: string[]; notIn?: string[] } | undefined
  if (options.status === 'posted' || options.status === 'unposted') {
    const posted = await postedInvoiceIds(deps.em, deps.scope)
    capped = posted.capped
    ids = options.status === 'posted' ? { in: posted.ids } : { notIn: posted.ids }
  }
  const page = await listInvoicePage(deps.queryEngine, deps.entityIds, deps.scope, {
    page: options.page,
    pageSize: options.pageSize,
    sortDir: options.sortDir,
    ids,
  })
  const items = await decorate(deps, page.items, state.baseCurrencyCode)
  return respond(items, page.total, capped)
}

async function revenueAccountsForLines(
  em: EntityManager,
  scope: InvoiceReadScope,
  lineIds: readonly string[],
): Promise<Map<string, RevenueAccountView>> {
  if (lineIds.length === 0) return new Map()
  const assignments = await findWithDecryption(
    em,
    SalesInvoiceLineRevenueAccount,
    { ...scopeWhere(scope), salesInvoiceLineId: { $in: [...lineIds] } },
    undefined,
    scope,
  )
  if (assignments.length === 0) return new Map()
  const accountIds = Array.from(new Set(assignments.map((assignment) => String(assignment.accountId))))
  const accounts = await findWithDecryption(
    em,
    LedgerAccount,
    { ...scopeWhere(scope), id: { $in: accountIds } },
    undefined,
    scope,
  )
  const accountById = new Map(
    accounts.map((account) => [
      String(account.id),
      { id: String(account.id), number: String(account.number), description: account.description ?? null },
    ]),
  )
  const result = new Map<string, RevenueAccountView>()
  for (const assignment of assignments) {
    const account = accountById.get(String(assignment.accountId))
    if (account) result.set(String(assignment.salesInvoiceLineId), account)
  }
  return result
}

export async function readInvoiceDetail(deps: InvoiceQueryDeps, invoiceId: string): Promise<InvoiceDetailResult | null> {
  const invoice = await findInvoice(deps.queryEngine, deps.entityIds, deps.scope, invoiceId)
  if (!invoice) return null
  const state = await readOrganizationPostingState(deps.em, deps.scope)
  const lines = await listInvoiceLines(deps.queryEngine, deps.entityIds, deps.scope, [invoice.id])
  const postings = await postingsForInvoices(deps.em, deps.scope, [invoice.id])
  const posting = postings.get(invoice.id) ?? null
  const revenueAccounts = posting
    ? await revenueAccountsForLines(deps.em, deps.scope, lines.map((line) => line.id))
    : new Map<string, RevenueAccountView>()
  const readiness = assessInvoiceReadiness(invoice, lines, state.baseCurrencyCode)
  return {
    invoice,
    lines: lines.map((line) => ({
      ...line,
      postable: isPostableLineKind(line.kind),
      revenueAccount: revenueAccounts.get(line.id) ?? null,
    })),
    postingStatus: posting ? 'posted' : readiness.status,
    posting,
    attentionReasons: posting ? [] : readiness.reasons,
    operationDateRequired: posting ? false : readiness.operationDateRequired,
    defaultOperationDate: posting ? null : readiness.defaultOperationDate,
    organization: toOrganizationView(state),
  }
}
