const mockFind = jest.fn()
const mockFindOne = jest.fn()
const mockSettings = jest.fn()

jest.mock('@open-mercato/shared/lib/encryption/find', () => ({
  findWithDecryption: (...args: unknown[]) => mockFind(...args),
  findOneWithDecryption: (...args: unknown[]) => mockFindOne(...args),
}))

jest.mock('../moduleConfig', () => ({
  readSettingsSnapshot: (...args: unknown[]) => mockSettings(...args),
}))

import type { EntityManager } from '@mikro-orm/postgresql'
import type { QueryEngine, QueryOptions } from '@open-mercato/shared/lib/query/types'
import { SalesInvoiceGlPosting, SalesInvoiceLineRevenueAccount } from '../../data/entities'
import { LedgerAccount } from '@open-mercato/core/modules/ledger/data/entities'
import { listInvoicesWithPostingStatus, readInvoiceDetail } from '../invoicePostingQueries'

const SCOPE = { tenantId: 'tenant-1', organizationId: 'org-1' }
const IDS = { invoice: 'sales:sales_invoice', line: 'sales:sales_invoice_line' } as const
const em = {} as EntityManager

function invoiceRow(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    invoice_number: `FS/${id}`,
    status: 'issued',
    issue_date: '2026-11-15T00:00:00.000Z',
    due_date: null,
    currency_code: 'PLN',
    grand_total_net_amount: '100.0000',
    tax_total_amount: '23.0000',
    grand_total_gross_amount: '123.0000',
    ...overrides,
  }
}

function lineRow(invoiceId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `${invoiceId}-line`,
    invoice_id: invoiceId,
    line_number: 1,
    kind: 'product',
    name: 'Usługa',
    description: null,
    quantity: '1',
    quantity_unit: null,
    total_net_amount: '100.0000',
    tax_amount: '23.0000',
    total_gross_amount: '123.0000',
    ...overrides,
  }
}

type Table = { invoices: Record<string, unknown>[]; lines: Record<string, unknown>[] }

function engine(table: Table) {
  const query = jest.fn(async (entity: string, opts: QueryOptions = {}) => {
    const filters = (opts.filters ?? {}) as Record<string, { $in?: string[]; $nin?: string[]; $eq?: string }>
    const pageNumber = opts.page?.page ?? 1
    const pageSize = opts.page?.pageSize ?? 50
    const rows = entity === IDS.invoice ? table.invoices : table.lines
    const key = entity === IDS.invoice ? 'id' : 'invoice_id'
    const filter = entity === IDS.invoice ? filters.id : filters.invoice_id
    const matching = rows.filter((row) => {
      const value = String(row[key])
      if (filter?.$eq !== undefined && value !== filter.$eq) return false
      if (filter?.$in && !filter.$in.includes(value)) return false
      if (filter?.$nin && filter.$nin.includes(value)) return false
      return true
    })
    const start = (pageNumber - 1) * pageSize
    return { items: matching.slice(start, start + pageSize), page: pageNumber, pageSize, total: matching.length }
  })
  return { engine: { query } as unknown as QueryEngine, query }
}

function posting(invoiceId: string) {
  return { salesInvoiceId: invoiceId, journalEntryId: `je-${invoiceId}`, postedAt: new Date('2026-11-20T10:00:00.000Z') }
}

function arrange(postings: ReturnType<typeof posting>[], extra: { assignments?: unknown[]; accounts?: unknown[] } = {}) {
  mockFind.mockImplementation(async (_em: unknown, entity: unknown, where: Record<string, unknown>) => {
    expect(where).toMatchObject({ tenantId: 'tenant-1', organizationId: 'org-1' })
    if (entity === SalesInvoiceGlPosting) {
      const filter = where.salesInvoiceId as { $in?: string[] } | undefined
      return filter?.$in ? postings.filter((row) => filter.$in?.includes(row.salesInvoiceId)) : postings
    }
    if (entity === SalesInvoiceLineRevenueAccount) return extra.assignments ?? []
    if (entity === LedgerAccount) return extra.accounts ?? []
    throw new Error('[internal] unexpected entity')
  })
}

beforeEach(() => {
  jest.resetAllMocks()
  mockSettings.mockResolvedValue({ postingEnabled: true, receivableAccountId: 'ar', vatOutputAccountId: 'vat', roundingAccountId: null, updatedAt: null })
  mockFindOne.mockResolvedValue({ code: 'PLN' })
})

const baseOptions = { page: 1, pageSize: 50, sortDir: 'desc' as const }

describe('listInvoicesWithPostingStatus', () => {
  const table: Table = {
    invoices: [
      invoiceRow('inv-posted'),
      invoiceRow('inv-ready'),
      invoiceRow('inv-eur', { currency_code: 'EUR' }),
      invoiceRow('inv-mismatch', { grand_total_gross_amount: '999.0000' }),
    ],
    lines: [lineRow('inv-posted'), lineRow('inv-ready'), lineRow('inv-eur'), lineRow('inv-mismatch')],
  }

  it('returns every invoice with its posting status and the organization state', async () => {
    arrange([posting('inv-posted')])
    const { engine: qe } = engine(table)
    const result = await listInvoicesWithPostingStatus({ em, queryEngine: qe, entityIds: IDS, scope: SCOPE }, { ...baseOptions, status: 'all' })
    expect(result.items.map((item) => [item.id, item.postingStatus, item.attentionReasons])).toEqual([
      ['inv-posted', 'posted', []],
      ['inv-ready', 'ready', []],
      ['inv-eur', 'attention', ['EXCHANGE_RATE_MISSING']],
      ['inv-mismatch', 'attention', ['INVOICE_TOTALS_MISMATCH']],
    ])
    expect(result.items[0].posting).toEqual({ journalEntryId: 'je-inv-posted', postedAt: '2026-11-20T10:00:00.000Z' })
    expect(result).toMatchObject({ total: 4, page: 1, pageSize: 50, totalPages: 1, totalIsCapped: false })
    expect(result.organization).toEqual({ postingEnabled: true, accountsConfigured: true, baseCurrencyCode: 'PLN', blockers: [] })
  })

  it('reads lines only for unposted invoices', async () => {
    arrange([posting('inv-posted')])
    const { engine: qe, query } = engine(table)
    await listInvoicesWithPostingStatus({ em, queryEngine: qe, entityIds: IDS, scope: SCOPE }, { ...baseOptions, status: 'all' })
    const lineCall = query.mock.calls.find(([entity]) => entity === IDS.line)
    expect((lineCall?.[1]?.filters as Record<string, { $in: string[] }>).invoice_id.$in).toEqual(['inv-ready', 'inv-eur', 'inv-mismatch'])
  })

  it('filters posted and unposted invoices by the ids this module posted', async () => {
    arrange([posting('inv-posted')])
    const { engine: qe } = engine(table)
    const deps = { em, queryEngine: qe, entityIds: IDS, scope: SCOPE }
    const posted = await listInvoicesWithPostingStatus(deps, { ...baseOptions, status: 'posted' })
    expect(posted.items.map((item) => item.id)).toEqual(['inv-posted'])
    const unposted = await listInvoicesWithPostingStatus(deps, { ...baseOptions, status: 'unposted' })
    expect(unposted.items.map((item) => item.id)).toEqual(['inv-ready', 'inv-eur', 'inv-mismatch'])
  })

  it('returns an empty posted page without querying invoices when nothing was posted', async () => {
    arrange([])
    const { engine: qe, query } = engine(table)
    const result = await listInvoicesWithPostingStatus({ em, queryEngine: qe, entityIds: IDS, scope: SCOPE }, { ...baseOptions, status: 'posted' })
    expect(result.items).toEqual([])
    expect(result.total).toBe(0)
    expect(query).not.toHaveBeenCalled()
  })

  it('keeps only invoices that need attention, paged after filtering', async () => {
    arrange([posting('inv-posted')])
    const { engine: qe } = engine(table)
    const deps = { em, queryEngine: qe, entityIds: IDS, scope: SCOPE }
    const firstPage = await listInvoicesWithPostingStatus(deps, { page: 1, pageSize: 1, sortDir: 'desc', status: 'attention' })
    expect(firstPage.items.map((item) => item.id)).toEqual(['inv-eur'])
    expect(firstPage).toMatchObject({ total: 2, totalPages: 2, totalIsCapped: false })
    const secondPage = await listInvoicesWithPostingStatus(deps, { page: 2, pageSize: 1, sortDir: 'desc', status: 'attention' })
    expect(secondPage.items.map((item) => item.id)).toEqual(['inv-mismatch'])
  })

  it('reports organization blockers once instead of flagging every invoice', async () => {
    arrange([])
    mockSettings.mockResolvedValue({ postingEnabled: false, receivableAccountId: null, vatOutputAccountId: null, roundingAccountId: null, updatedAt: null })
    const { engine: qe } = engine({ invoices: [invoiceRow('inv-ready')], lines: [lineRow('inv-ready')] })
    const result = await listInvoicesWithPostingStatus({ em, queryEngine: qe, entityIds: IDS, scope: SCOPE }, { ...baseOptions, status: 'all' })
    expect(result.organization.blockers).toEqual(['POSTING_DISABLED', 'ACCOUNTS_NOT_CONFIGURED'])
    expect(result.items[0].postingStatus).toBe('ready')
  })
})

describe('readInvoiceDetail', () => {
  it('returns null for an invoice outside the selected organization', async () => {
    arrange([])
    const { engine: qe } = engine({ invoices: [], lines: [] })
    await expect(readInvoiceDetail({ em, queryEngine: qe, entityIds: IDS, scope: SCOPE }, 'inv-other')).resolves.toBeNull()
  })

  it('describes an unposted invoice with its lines and default operation date', async () => {
    arrange([])
    const { engine: qe } = engine({ invoices: [invoiceRow('inv-ready')], lines: [lineRow('inv-ready'), lineRow('inv-ready', { id: 'disc', kind: 'discount', total_net_amount: '0', tax_amount: '0' })] })
    const detail = await readInvoiceDetail({ em, queryEngine: qe, entityIds: IDS, scope: SCOPE }, 'inv-ready')
    expect(detail).toMatchObject({
      postingStatus: 'attention',
      attentionReasons: ['UNSUPPORTED_LINE_KIND'],
      posting: null,
      operationDateRequired: false,
      defaultOperationDate: '2026-11-15',
    })
    expect(detail?.lines.map((line) => [line.id, line.postable, line.revenueAccount])).toEqual([
      ['inv-ready-line', true, null],
      ['disc', false, null],
    ])
  })

  it('shows the revenue account each line of a posted invoice went to', async () => {
    arrange([posting('inv-posted')], {
      assignments: [{ salesInvoiceLineId: 'inv-posted-line', accountId: 'acc-700' }],
      accounts: [{ id: 'acc-700', number: '700', description: 'Przychody ze sprzedaży' }],
    })
    const { engine: qe } = engine({ invoices: [invoiceRow('inv-posted')], lines: [lineRow('inv-posted')] })
    const detail = await readInvoiceDetail({ em, queryEngine: qe, entityIds: IDS, scope: SCOPE }, 'inv-posted')
    expect(detail).toMatchObject({
      postingStatus: 'posted',
      posting: { journalEntryId: 'je-inv-posted' },
      attentionReasons: [],
      defaultOperationDate: null,
    })
    expect(detail?.lines[0].revenueAccount).toEqual({ id: 'acc-700', number: '700', description: 'Przychody ze sprzedaży' })
  })
})
