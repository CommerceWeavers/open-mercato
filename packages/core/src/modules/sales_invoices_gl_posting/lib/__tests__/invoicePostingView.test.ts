import {
  buildListQuery,
  buildPostingBody,
  canOfferPosting,
  formatAmount,
  postingFormComplete,
  postingPermissions,
} from '../invoicePostingView.client'

const openOrganization = { postingEnabled: true, accountsConfigured: true, baseCurrencyCode: 'PLN', blockers: [] }

describe('postingPermissions', () => {
  it('needs the posting feature and the chart of accounts feature to post', () => {
    expect(postingPermissions(['sales_invoices_gl_posting.invoices.post', 'ledger.accounts.view']).canPost).toBe(true)
    expect(postingPermissions(['sales_invoices_gl_posting.invoices.post']).canPost).toBe(false)
    expect(postingPermissions(['ledger.accounts.view', 'sales_invoices_gl_posting.invoices.view']).canPost).toBe(false)
    expect(postingPermissions(undefined)).toEqual({ canPost: false, canOpenEntry: false, canManageSettings: false, canViewCustomer: false })
  })

  it('honours wildcard grants', () => {
    expect(postingPermissions(['sales_invoices_gl_posting.*', 'ledger.*'])).toEqual({
      canPost: true,
      canOpenEntry: true,
      canManageSettings: true,
      canViewCustomer: false,
    })
  })

  it('lets a user with sales.orders.view, or the sales wildcard, see the customer', () => {
    expect(postingPermissions(['sales.orders.view']).canViewCustomer).toBe(true)
    expect(postingPermissions(['sales.*']).canViewCustomer).toBe(true)
    expect(postingPermissions(['sales_invoices_gl_posting.invoices.view']).canViewCustomer).toBe(false)
  })
})

describe('canOfferPosting', () => {
  const allowed = { canPost: true, canOpenEntry: true, canManageSettings: false, canViewCustomer: false }

  it('offers posting only for a ready invoice in an organization that can post', () => {
    expect(canOfferPosting(allowed, openOrganization, 'ready')).toBe(true)
    expect(canOfferPosting(allowed, openOrganization, 'attention')).toBe(false)
    expect(canOfferPosting(allowed, openOrganization, 'posted')).toBe(false)
    expect(canOfferPosting({ ...allowed, canPost: false }, openOrganization, 'ready')).toBe(false)
    expect(canOfferPosting(allowed, { ...openOrganization, postingEnabled: false }, 'ready')).toBe(false)
    expect(canOfferPosting(allowed, { ...openOrganization, blockers: ['ACCOUNTS_NOT_CONFIGURED'] }, 'ready')).toBe(false)
  })
})

describe('postingFormComplete', () => {
  const lines = [
    { id: 'a', postable: true },
    { id: 'b', postable: true },
  ]

  it('needs an account on every line and, when required, a calendar day', () => {
    expect(postingFormComplete(lines, { a: 'acc' }, false, '')).toBe(false)
    expect(postingFormComplete(lines, { a: 'acc', b: 'acc' }, false, '')).toBe(true)
    expect(postingFormComplete(lines, { a: 'acc', b: 'acc' }, true, '')).toBe(false)
    expect(postingFormComplete(lines, { a: 'acc', b: 'acc' }, true, '2026-12-01')).toBe(true)
    expect(postingFormComplete([{ id: 'a', postable: false }], { a: 'acc' }, false, '')).toBe(false)
    expect(postingFormComplete([], {}, false, '')).toBe(false)
  })

  it('builds the posting body in line order, with the day only when given', () => {
    expect(buildPostingBody(lines, { a: 'acc-1', b: 'acc-2' }, null)).toEqual({
      lineAccounts: [
        { salesInvoiceLineId: 'a', accountId: 'acc-1' },
        { salesInvoiceLineId: 'b', accountId: 'acc-2' },
      ],
    })
    expect(buildPostingBody(lines, { a: 'acc-1', b: 'acc-2' }, '2026-12-01').operationDate).toBe('2026-12-01')
  })
})

describe('buildListQuery', () => {
  it('sends the page, the page size, the sort and a status filter other than all', () => {
    expect(buildListQuery({ page: 2, status: 'all', sortDir: 'desc' })).toBe('page=2&pageSize=50&sortDir=desc')
    expect(buildListQuery({ page: 1, status: 'attention', sortDir: 'asc' })).toBe('page=1&pageSize=50&sortDir=asc&status=attention')
  })
})

describe('formatAmount', () => {
  it('formats exact decimal strings with two to four decimals without float rounding', () => {
    expect(formatAmount('12300.0000', 'en-US')).toBe('12,300.00')
    expect(formatAmount('0.1235', 'en-US')).toBe('0.1235')
    expect(formatAmount('99999999999999999.9900', 'en-US')).toBe('99,999,999,999,999,999.99')
    expect(formatAmount('-5.5000', 'en-US')).toBe('-5.50')
    expect(formatAmount('1234.5', 'pl-PL')).toMatch(/^1\s?234,50$/)
    expect(formatAmount('n/a', 'en-US')).toBe('n/a')
  })
})
