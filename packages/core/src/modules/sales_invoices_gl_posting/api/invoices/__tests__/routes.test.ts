const mockAuth = jest.fn()
const mockScope = jest.fn()
const mockList = jest.fn()
const mockDetail = jest.fn()
const mockAccounts = jest.fn()
const mockEntityIds = jest.fn()
const mockReportError = jest.fn()
const em = { name: 'em' }
const queryEngine = { name: 'queryEngine' }

jest.mock('@open-mercato/shared/lib/auth/server', () => ({
  getAuthFromRequest: () => mockAuth(),
}))

jest.mock('@open-mercato/shared/lib/di/container', () => ({
  createRequestContainer: async () => ({
    resolve: (name: string) => {
      if (name === 'em') return em
      if (name === 'queryEngine') return queryEngine
      throw new Error(`[internal] unexpected ${name}`)
    },
  }),
}))

jest.mock('@open-mercato/core/modules/directory/utils/organizationScope', () => ({
  resolveOrganizationScopeForRequest: () => mockScope(),
}))

jest.mock('@open-mercato/shared/lib/i18n/server', () => ({
  resolveTranslations: async () => ({ translate: (key: string, fallback: string) => `${key}|${fallback}` }),
}))

jest.mock('@open-mercato/shared/lib/telemetry/runtime', () => ({
  getTelemetryRuntime: () => ({ reportError: (...args: unknown[]) => mockReportError(...args) }),
}))

jest.mock('@open-mercato/shared/lib/encryption/entityIds', () => ({
  getEntityIds: (...args: unknown[]) => mockEntityIds(...args),
}))

jest.mock('../../../lib/invoicePostingQueries', () => ({
  listInvoicesWithPostingStatus: (...args: unknown[]) => mockList(...args),
  readInvoiceDetail: (...args: unknown[]) => mockDetail(...args),
}))

jest.mock('../../../lib/settingsAccounts', () => ({
  listSettingsAccountOptions: (...args: unknown[]) => mockAccounts(...args),
}))

const TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const PARENT_ORG = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const CHILD_ORG = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const OUTSIDE_ORG = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const INVOICE = '11111111-1111-4111-8111-111111111111'
const ENTITY_IDS = { invoice: 'sales:sales_invoice', line: 'sales:sales_invoice_line' }

function request(path: string) {
  return new Request(`http://localhost/api/sales_invoices_gl_posting/${path}`)
}

const params = (salesInvoiceId = INVOICE) => ({ params: Promise.resolve({ salesInvoiceId }) })

beforeEach(() => {
  jest.resetAllMocks()
  mockAuth.mockResolvedValue({ sub: 'user-1', tenantId: TENANT, orgId: PARENT_ORG })
  mockScope.mockResolvedValue({ selectedId: PARENT_ORG, filterIds: [PARENT_ORG, CHILD_ORG], allowedIds: [PARENT_ORG, CHILD_ORG], tenantId: TENANT })
  mockEntityIds.mockReturnValue({ sales: { sales_invoice: ENTITY_IDS.invoice, sales_invoice_line: ENTITY_IDS.line } })
  mockList.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50, totalPages: 1, totalIsCapped: false, organization: {} })
})

describe('access control of the invoice read routes', () => {
  it('requires invoices.view to read invoices and their details', async () => {
    const list = await import('../route')
    const detail = await import('../[salesInvoiceId]/route')
    expect(list.metadata.GET).toEqual({ requireAuth: true, requireFeatures: ['sales_invoices_gl_posting.invoices.view'] })
    expect(detail.metadata.GET).toEqual({ requireAuth: true, requireFeatures: ['sales_invoices_gl_posting.invoices.view'] })
  })

  it('requires the posting feature and the ledger chart feature to offer revenue accounts', async () => {
    const options = await import('../account-options/route')
    expect(options.metadata.GET).toEqual({
      requireAuth: true,
      requireFeatures: ['sales_invoices_gl_posting.invoices.post', 'ledger.accounts.view'],
    })
  })

  it('answers 403 when the selected organization is outside the caller scope', async () => {
    mockScope.mockResolvedValue({ selectedId: OUTSIDE_ORG, filterIds: [PARENT_ORG], allowedIds: [PARENT_ORG], tenantId: TENANT })
    const { GET } = await import('../route')
    const response = await GET(request('invoices'))
    expect(response.status).toBe(403)
    expect(mockList).not.toHaveBeenCalled()
  })

  it('answers 422 ORGANIZATION_REQUIRED without a selected or home organization', async () => {
    mockAuth.mockResolvedValue({ sub: 'user-1', tenantId: TENANT, orgId: null })
    mockScope.mockResolvedValue({ selectedId: null, filterIds: null, allowedIds: null, tenantId: TENANT })
    const { GET } = await import('../[salesInvoiceId]/route')
    const response = await GET(request(`invoices/${INVOICE}`), params())
    expect(response.status).toBe(422)
    await expect(response.json()).resolves.toMatchObject({ code: 'ORGANIZATION_REQUIRED' })
  })
})

describe('GET /api/sales_invoices_gl_posting/invoices', () => {
  it('lists the selected organization only, with repo default paging and newest first', async () => {
    const { GET } = await import('../route')
    const response = await GET(request('invoices'))
    expect(response.status).toBe(200)
    expect(mockList).toHaveBeenCalledWith(
      { em, queryEngine, entityIds: ENTITY_IDS, scope: { tenantId: TENANT, organizationId: PARENT_ORG } },
      { page: 1, pageSize: 50, status: 'all', sortDir: 'desc' },
    )
  })

  it('passes the status filter, page and sort direction', async () => {
    const { GET } = await import('../route')
    await GET(request('invoices?status=attention&page=3&pageSize=100&sortDir=asc'))
    expect(mockList.mock.calls[0][1]).toEqual({ page: 3, pageSize: 100, status: 'attention', sortDir: 'asc' })
  })

  it.each([
    ['pageSize=101', 'sales_invoices_gl_posting.errors.pageSizeInvalid'],
    ['page=0', 'sales_invoices_gl_posting.errors.pageInvalid'],
    ['status=failed', 'sales_invoices_gl_posting.errors.statusFilterInvalid'],
    ['sortDir=up', 'sales_invoices_gl_posting.errors.sortDirInvalid'],
  ])('answers 400 INVALID_REQUEST with a translated message for %s', async (query, key) => {
    const { GET } = await import('../route')
    const response = await GET(request(`invoices?${query}`))
    expect(response.status).toBe(400)
    const body = await response.json()
    expect(body.code).toBe('INVALID_REQUEST')
    expect(body.error).toContain('sales_invoices_gl_posting.errors.invalidInvoiceRequest')
    expect(body.details[0].message.startsWith(`${key}|`)).toBe(true)
    expect(mockList).not.toHaveBeenCalled()
  })

  it('answers 503 SALES_MODULE_UNAVAILABLE when the sales module is disabled', async () => {
    mockEntityIds.mockReturnValue({})
    const { GET } = await import('../route')
    const response = await GET(request('invoices'))
    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({ code: 'SALES_MODULE_UNAVAILABLE' })
  })

  it('reports an unexpected failure and answers a translated 500', async () => {
    mockList.mockRejectedValue(new Error('boom'))
    const { GET } = await import('../route')
    const response = await GET(request('invoices'))
    expect(response.status).toBe(500)
    expect(mockReportError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ code: 'sales_invoices_gl_posting.invoice_read_route_failed' }))
  })
})

describe('GET /api/sales_invoices_gl_posting/invoices/:salesInvoiceId', () => {
  it('reads the invoice in the selected organization', async () => {
    mockDetail.mockResolvedValue({ invoice: { id: INVOICE } })
    const { GET } = await import('../[salesInvoiceId]/route')
    const response = await GET(request(`invoices/${INVOICE}`), params())
    expect(response.status).toBe(200)
    expect(mockDetail).toHaveBeenCalledWith(
      { em, queryEngine, entityIds: ENTITY_IDS, scope: { tenantId: TENANT, organizationId: PARENT_ORG } },
      INVOICE,
    )
  })

  it('answers 404 INVOICE_NOT_FOUND for an invoice of another organization or a deleted one', async () => {
    mockDetail.mockResolvedValue(null)
    const { GET } = await import('../[salesInvoiceId]/route')
    const response = await GET(request(`invoices/${INVOICE}`), params())
    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toMatchObject({ code: 'INVOICE_NOT_FOUND' })
  })

  it('answers 400 with a translated message for an id that is not a UUID', async () => {
    const { GET } = await import('../[salesInvoiceId]/route')
    const response = await GET(request('invoices/abc'), params('abc'))
    expect(response.status).toBe(400)
    const body = await response.json()
    expect(body.details[0].message.startsWith('sales_invoices_gl_posting.errors.invoiceIdInvalid|')).toBe(true)
    expect(mockDetail).not.toHaveBeenCalled()
  })
})

describe('GET /api/sales_invoices_gl_posting/invoices/account-options', () => {
  it('lists the accounts of exactly the selected organization', async () => {
    mockAccounts.mockResolvedValue([{ id: 'acc', number: '700', description: 'Przychody' }])
    const { GET } = await import('../account-options/route')
    const response = await GET(request('invoices/account-options?search=70'))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ items: [{ id: 'acc', number: '700', description: 'Przychody' }] })
    expect(mockAccounts).toHaveBeenCalledWith(em, { tenantId: TENANT, organizationId: PARENT_ORG }, '70')
  })

  it('answers 400 for a search longer than 200 characters', async () => {
    const { GET } = await import('../account-options/route')
    const response = await GET(request(`invoices/account-options?search=${'x'.repeat(201)}`))
    expect(response.status).toBe(400)
    const body = await response.json()
    expect(body.details[0].message.startsWith('sales_invoices_gl_posting.errors.searchTooLong|')).toBe(true)
  })
})
