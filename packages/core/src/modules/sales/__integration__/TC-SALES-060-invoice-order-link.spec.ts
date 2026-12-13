import { expect, test, type APIRequestContext } from '@playwright/test'
import { apiRequest, getAuthToken } from '@open-mercato/core/helpers/integration/api'
import {
  deleteGeneralEntityIfExists,
  expectId,
  readJsonSafe,
} from '@open-mercato/core/helpers/integration/generalFixtures'

type JsonRecord = Record<string, unknown>

async function createOrder(request: APIRequestContext, token: string) {
  const response = await apiRequest(request, 'POST', '/api/sales/orders', {
    token,
    data: {
      currencyCode: 'USD',
      lines: [{ currencyCode: 'USD', quantity: 1, name: 'TC-SALES-060 line', unitPriceNet: 50, unitPriceGross: 50 }],
    },
  })
  expect(response.status(), 'create order').toBe(201)
  return expectId((await readJsonSafe<JsonRecord>(response))?.id, 'order id')
}

async function createInvoice(request: APIRequestContext, token: string, orderId?: string) {
  const response = await apiRequest(request, 'POST', '/api/sales/invoices', {
    token,
    data: {
      currencyCode: 'USD',
      ...(orderId ? { orderId } : {}),
      lines: [{ currencyCode: 'USD', quantity: 1, name: 'TC-SALES-060 invoice line', unitPriceNet: 50, unitPriceGross: 50 }],
    },
  })
  expect(response.status(), `create invoice: ${JSON.stringify(await readJsonSafe(response))}`).toBe(201)
  const body = await readJsonSafe<JsonRecord>(response)
  return expectId(body?.invoiceId ?? body?.id, 'invoice id')
}

async function readInvoices(request: APIRequestContext, token: string, query: string) {
  const response = await apiRequest(request, 'GET', `/api/sales/invoices?${query}`, { token })
  expect(response.status()).toBe(200)
  const body = await readJsonSafe<JsonRecord>(response)
  return (Array.isArray(body?.items) ? body.items : []) as JsonRecord[]
}

function orderIdOf(item: JsonRecord | undefined) {
  return item?.orderId ?? item?.order_id ?? null
}

test.describe('TC-SALES-060: an invoice created for an order stays linked to it', () => {
  test('POST /api/sales/invoices with orderId stores the order and the list finds the invoice by order', async ({ request }) => {
    const token = await getAuthToken(request, 'admin')
    const invoiceIds: string[] = []
    let orderId: string | null = null
    try {
      orderId = await createOrder(request, token)
      const linkedId = await createInvoice(request, token, orderId)
      invoiceIds.push(linkedId)
      const unlinkedId = await createInvoice(request, token)
      invoiceIds.push(unlinkedId)

      const [linked] = await readInvoices(request, token, `id=${encodeURIComponent(linkedId)}`)
      expect(orderIdOf(linked)).toBe(orderId)

      const [unlinked] = await readInvoices(request, token, `id=${encodeURIComponent(unlinkedId)}`)
      expect(orderIdOf(unlinked)).toBeNull()

      const byOrder = await readInvoices(request, token, `orderId=${encodeURIComponent(orderId)}`)
      expect(byOrder.map((item) => item.id)).toEqual([linkedId])
    } finally {
      for (const id of invoiceIds) {
        await deleteGeneralEntityIfExists(request, token, '/api/sales/invoices', id)
      }
      await deleteGeneralEntityIfExists(request, token, '/api/sales/orders', orderId)
    }
  })
})
