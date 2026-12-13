import { NextResponse } from 'next/server'
import { z } from 'zod'
import type { EntityManager } from '@mikro-orm/postgresql'
import type { QueryEngine } from '@open-mercato/shared/lib/query/types'
import { CrudHttpError } from '@open-mercato/shared/lib/crud/errors'
import type { OpenApiMethodDoc, OpenApiRouteDoc } from '@open-mercato/shared/lib/openapi'
import { salesInvoiceIdParamSchema } from '../../../data/validators'
import { resolveScopedRouteContext } from '../../../lib/routeContext'
import { invoiceRouteErrorResponse } from '../../../lib/invoiceRouteErrors'
import { resolveSalesEntityIds } from '../../../lib/invoiceReadModel'
import { readInvoiceDetail } from '../../../lib/invoicePostingQueries'
import { INVOICE_ATTENTION_REASONS, ORGANIZATION_BLOCKERS } from '../../../lib/invoiceReadiness'
import { readInvoiceCustomersIfAllowed } from '../../../lib/invoiceCustomers'

export const metadata = {
  GET: { requireAuth: true, requireFeatures: ['sales_invoices_gl_posting.invoices.view'] },
}

type RouteParams = { params: Promise<{ salesInvoiceId: string }> }

async function GET(req: Request, context: RouteParams) {
  try {
    const params = await context.params
    const salesInvoiceId = salesInvoiceIdParamSchema.parse(params.salesInvoiceId)
    const route = await resolveScopedRouteContext(req)
    const entityIds = resolveSalesEntityIds(route.translate)
    const detail = await readInvoiceDetail(
      {
        em: route.container.resolve('em') as EntityManager,
        queryEngine: route.container.resolve('queryEngine') as QueryEngine,
        entityIds,
        scope: route.scope,
      },
      salesInvoiceId,
    )
    if (!detail) {
      throw new CrudHttpError(404, {
        error: route.translate('sales_invoices_gl_posting.errors.invoiceNotFound', 'Sales invoice not found.'),
        code: 'INVOICE_NOT_FOUND',
      })
    }
    const customers = await readInvoiceCustomersIfAllowed(route, [detail.invoice.id])
    return NextResponse.json({ ...detail, customer: customers.get(detail.invoice.id) ?? null })
  } catch (err) {
    return invoiceRouteErrorResponse(err, 'sales_invoices_gl_posting.invoices.detail.GET')
  }
}

const accountSchema = z.object({ id: z.uuid(), number: z.string(), description: z.string().nullable() })

const detailResponseSchema = z.object({
  invoice: z.object({
    id: z.uuid(),
    invoiceNumber: z.string(),
    status: z.string().nullable(),
    issueDate: z.string().nullable(),
    dueDate: z.string().nullable(),
    currencyCode: z.string(),
    grandTotalNetAmount: z.string(),
    taxTotalAmount: z.string(),
    grandTotalGrossAmount: z.string(),
  }),
  lines: z.array(
    z.object({
      id: z.uuid(),
      invoiceId: z.uuid(),
      lineNumber: z.number(),
      kind: z.string(),
      name: z.string().nullable(),
      description: z.string().nullable(),
      quantity: z.string(),
      quantityUnit: z.string().nullable(),
      totalNetAmount: z.string(),
      taxAmount: z.string(),
      totalGrossAmount: z.string(),
      postable: z.boolean(),
      revenueAccount: accountSchema.nullable().describe('The revenue account the line was posted to; null until posted'),
    }),
  ),
  postingStatus: z.enum(['posted', 'ready', 'attention']),
  posting: z.object({ journalEntryId: z.uuid(), postedAt: z.string() }).nullable(),
  attentionReasons: z.array(z.enum(INVOICE_ATTENTION_REASONS)),
  operationDateRequired: z.boolean(),
  defaultOperationDate: z.string().nullable().describe('The calendar day (YYYY-MM-DD) the invoice posts on when no operationDate is sent'),
  organization: z.object({
    postingEnabled: z.boolean(),
    accountsConfigured: z.boolean(),
    baseCurrencyCode: z.string().nullable(),
    blockers: z.array(z.enum(ORGANIZATION_BLOCKERS)),
  }),
  customer: z.object({ name: z.string() }).nullable().describe('Customer name from the sales order behind the invoice; null without sales.orders.view, for an invoice without an order, or when the order is deleted'),
})

const getDoc: OpenApiMethodDoc = {
  summary: 'Read a sales invoice of the selected organization with its lines and General Ledger posting state',
  tags: ['Sales Invoice GL Posting'],
  responses: [{ status: 200, description: 'The invoice, its lines and its posting state', schema: detailResponseSchema }],
  errors: [
    { status: 400, description: 'Invalid invoice id (INVALID_REQUEST)' },
    { status: 403, description: 'Missing sales_invoices_gl_posting.invoices.view, or organization outside the caller scope' },
    { status: 404, description: 'No such invoice in the selected organization, or it is deleted (INVOICE_NOT_FOUND)' },
    { status: 422, description: 'No organization selected (ORGANIZATION_REQUIRED)' },
    { status: 503, description: 'The sales module is not enabled (SALES_MODULE_UNAVAILABLE)' },
  ],
}

export const openApi: OpenApiRouteDoc = {
  tag: 'Sales Invoice GL Posting',
  summary: 'Sales invoice with posting state',
  methods: { GET: getDoc },
}

export { GET }
