import {
  canViewInvoiceCustomers,
  customerNameFromSnapshot,
  readInvoiceCustomers,
  readInvoiceCustomersIfAllowed,
} from '../invoiceCustomers'
import type { QueryEngine } from '@open-mercato/shared/lib/query/types'
import { CrudHttpError } from '@open-mercato/shared/lib/crud/errors'
import { registerEntityIds } from '@open-mercato/shared/lib/encryption/entityIds'

const SCOPE = { tenantId: 'tenant-1', organizationId: 'org-1' }
const SALES_IDS = { sales: { sales_invoice: 'sales:sales_invoice', sales_order: 'sales:sales_order' } }
const translate = (_key: string, fallback?: string) => fallback ?? _key

type Row = Record<string, unknown>

function engineWith(invoices: Row[], orders: Row[]) {
  const query = jest.fn(async (entityId: string, options: { filters: { id: { $in: string[] } } }) => {
    const wanted = new Set(options.filters.id.$in)
    const rows = entityId === 'sales:sales_invoice' ? invoices : orders
    return { items: rows.filter((row) => wanted.has(String(row.id))) }
  })
  return { engine: { query } as unknown as QueryEngine, query }
}

beforeEach(() => {
  jest.resetAllMocks()
  registerEntityIds(SALES_IDS)
})

describe('customerNameFromSnapshot', () => {
  it('prefers the customer display name', () => {
    expect(customerNameFromSnapshot({ customer: { displayName: ' Acme ' }, contact: { firstName: 'Jan' } })).toBe('Acme')
  })

  it('falls back to the contact name, preferred name first', () => {
    expect(customerNameFromSnapshot({ contact: { firstName: 'Jan', lastName: 'Kowalski' } })).toBe('Jan Kowalski')
    expect(customerNameFromSnapshot({ contact: { preferredName: 'Janek', firstName: 'Jan', lastName: 'Kowalski' } })).toBe('Janek Kowalski')
  })

  it('reads a snapshot stored as a JSON string', () => {
    expect(customerNameFromSnapshot(JSON.stringify({ customer: { displayName: 'Acme' } }))).toBe('Acme')
  })

  it('returns null for an empty, unreadable or nameless snapshot', () => {
    expect(customerNameFromSnapshot(null)).toBeNull()
    expect(customerNameFromSnapshot('not json')).toBeNull()
    expect(customerNameFromSnapshot({ customer: { displayName: '  ' } })).toBeNull()
  })
})

describe('readInvoiceCustomers', () => {
  it('reads the order of each invoice and the customer name of each order in the scope', async () => {
    const { engine, query } = engineWith(
      [
        { id: 'inv-1', order_id: 'ord-1' },
        { id: 'inv-2', order_id: 'ord-1' },
        { id: 'inv-3', order_id: null },
        { id: 'inv-4', order_id: 'ord-gone' },
      ],
      [{ id: 'ord-1', customer_snapshot: { customer: { displayName: 'Acme' } } }],
    )
    const customers = await readInvoiceCustomers(engine, SCOPE, ['inv-1', 'inv-2', 'inv-3', 'inv-4'], translate)
    expect(Object.fromEntries(customers)).toEqual({
      'inv-1': { name: 'Acme' },
      'inv-2': { name: 'Acme' },
      'inv-3': null,
      'inv-4': null,
    })
    expect(query).toHaveBeenCalledTimes(2)
    expect(query).toHaveBeenNthCalledWith(1, 'sales:sales_invoice', expect.objectContaining({
      tenantId: 'tenant-1',
      organizationId: 'org-1',
      organizationIds: ['org-1'],
      fields: ['id', 'order_id'],
    }))
    expect(query).toHaveBeenNthCalledWith(2, 'sales:sales_order', expect.objectContaining({
      tenantId: 'tenant-1',
      organizationId: 'org-1',
      organizationIds: ['org-1'],
      fields: ['id', 'customer_snapshot'],
      filters: { id: { $in: ['ord-1', 'ord-gone'] } },
    }))
  })

  it('reads more than one hundred invoices in batches of one hundred', async () => {
    const ids = Array.from({ length: 150 }, (_, index) => `inv-${index}`)
    const { engine, query } = engineWith(ids.map((id) => ({ id, order_id: null })), [])
    const customers = await readInvoiceCustomers(engine, SCOPE, ids, translate)
    expect(customers.size).toBe(150)
    expect(query).toHaveBeenCalledTimes(2)
    expect(query.mock.calls.map(([, options]) => options.filters.id.$in.length)).toEqual([100, 50])
  })

  it('answers 503 when the registered entity ids have no sales order', async () => {
    registerEntityIds({ sales: { sales_invoice: 'sales:sales_invoice' } })
    const { engine, query } = engineWith([], [])
    const read = readInvoiceCustomers(engine, SCOPE, ['inv-1'], translate)
    await expect(read).rejects.toBeInstanceOf(CrudHttpError)
    await expect(read).rejects.toMatchObject({ status: 503, body: { code: 'SALES_MODULE_UNAVAILABLE' } })
    expect(query).not.toHaveBeenCalled()
  })

  it('answers 503 when no sales entity ids are registered', async () => {
    registerEntityIds({})
    const { engine } = engineWith([], [])
    await expect(readInvoiceCustomers(engine, SCOPE, ['inv-1'], translate)).rejects.toMatchObject({ status: 503 })
  })

  it('reads nothing and checks no entity ids for an empty invoice list', async () => {
    registerEntityIds({})
    const { engine, query } = engineWith([], [])
    expect((await readInvoiceCustomers(engine, SCOPE, [], translate)).size).toBe(0)
    expect(query).not.toHaveBeenCalled()
  })
})

describe('reading customers only with sales.orders.view', () => {
  function context(allowed: boolean, sub: unknown = 'user-1') {
    const { engine, query } = engineWith(
      [{ id: 'inv-1', order_id: 'ord-1' }],
      [{ id: 'ord-1', customer_snapshot: { customer: { displayName: 'Acme' } } }],
    )
    const userHasAllFeatures = jest.fn(async () => allowed)
    const container = {
      resolve: (name: string) => (name === 'rbacService' ? { userHasAllFeatures } : engine),
    }
    return { context: { container, auth: { sub }, scope: SCOPE, translate }, query, userHasAllFeatures }
  }

  it('checks sales.orders.view in the selected organization', async () => {
    const { context: ctx, userHasAllFeatures } = context(true)
    await expect(canViewInvoiceCustomers(ctx)).resolves.toBe(true)
    expect(userHasAllFeatures).toHaveBeenCalledWith('user-1', ['sales.orders.view'], SCOPE)
  })

  it('denies a caller without a user id', async () => {
    const { context: ctx, userHasAllFeatures } = context(true, null)
    await expect(canViewInvoiceCustomers(ctx)).resolves.toBe(false)
    expect(userHasAllFeatures).not.toHaveBeenCalled()
  })

  it('reads the customers when allowed', async () => {
    const { context: ctx } = context(true)
    const customers = await readInvoiceCustomersIfAllowed(ctx, ['inv-1'])
    expect(customers.get('inv-1')).toEqual({ name: 'Acme' })
  })

  it('reads no sales data when not allowed', async () => {
    const { context: ctx, query } = context(false)
    const customers = await readInvoiceCustomersIfAllowed(ctx, ['inv-1'])
    expect(customers.size).toBe(0)
    expect(query).not.toHaveBeenCalled()
  })
})
