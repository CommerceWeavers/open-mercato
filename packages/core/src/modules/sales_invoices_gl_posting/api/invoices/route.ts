import { NextResponse } from 'next/server'
import { z } from 'zod'
import type { EntityManager } from '@mikro-orm/postgresql'
import type { QueryEngine } from '@open-mercato/shared/lib/query/types'
import type { OpenApiMethodDoc, OpenApiRouteDoc } from '@open-mercato/shared/lib/openapi'
import { invoiceListQuerySchema } from '../../data/validators'
import { resolveScopedRouteContext } from '../../lib/routeContext'
import { invoiceRouteErrorResponse } from '../../lib/invoiceRouteErrors'
import { resolveSalesEntityIds } from '../../lib/invoiceReadModel'
import { listInvoicesWithPostingStatus } from '../../lib/invoicePostingQueries'
import { INVOICE_ATTENTION_REASONS, ORGANIZATION_BLOCKERS } from '../../lib/invoiceReadiness'
import { readInvoiceCustomersIfAllowed } from '../../lib/invoiceCustomers'

export const metadata = {
  GET: { requireAuth: true, requireFeatures: ['sales_invoices_gl_posting.invoices.view'] },
}

async function GET(req: Request) {
  try {
    const route = await resolveScopedRouteContext(req)
    const url = new URL(req.url)
    const query = invoiceListQuerySchema.parse({
      page: url.searchParams.get('page') ?? undefined,
      pageSize: url.searchParams.get('pageSize') ?? undefined,
      status: url.searchParams.get('status') ?? undefined,
      sortDir: url.searchParams.get('sortDir') ?? undefined,
    })
    const entityIds = resolveSalesEntityIds(route.translate)
    const result = await listInvoicesWithPostingStatus(
      {
        em: route.container.resolve('em') as EntityManager,
        queryEngine: route.container.resolve('queryEngine') as QueryEngine,
        entityIds,
        scope: route.scope,
      },
      query,
    )
    const customers = await readInvoiceCustomersIfAllowed(route, result.items.map((item) => item.id))
    return NextResponse.json({
      ...result,
      items: result.items.map((item) => ({ ...item, customer: customers.get(item.id) ?? null })),
    })
  } catch (err) {
    return invoiceRouteErrorResponse(err, 'sales_invoices_gl_posting.invoices.GET')
  }
}

const listQueryDocSchema = z.object({
  page: z.string().optional().describe('Page number, from 1 (default 1)'),
  pageSize: z.string().optional().describe('Rows per page, 1–100 (default 50)'),
  status: z
    .enum(['all', 'posted', 'unposted', 'attention'])
    .optional()
    .describe('Posting status filter (default all). attention = unposted invoices a posting would refuse'),
  sortDir: z.enum(['asc', 'desc']).optional().describe('Issue date order (default desc)'),
})

const organizationSchema = z.object({
  postingEnabled: z.boolean(),
  accountsConfigured: z.boolean(),
  baseCurrencyCode: z.string().nullable(),
  blockers: z.array(z.enum(ORGANIZATION_BLOCKERS)),
})

const listItemSchema = z.object({
  id: z.uuid(),
  invoiceNumber: z.string(),
  status: z.string().nullable(),
  issueDate: z.string().nullable(),
  dueDate: z.string().nullable(),
  currencyCode: z.string(),
  grandTotalNetAmount: z.string(),
  taxTotalAmount: z.string(),
  grandTotalGrossAmount: z.string(),
  postingStatus: z.enum(['posted', 'ready', 'attention']),
  posting: z.object({ journalEntryId: z.uuid(), postedAt: z.string() }).nullable(),
  attentionReasons: z.array(z.enum(INVOICE_ATTENTION_REASONS)),
  operationDateRequired: z.boolean(),
  customer: z.object({ name: z.string() }).nullable().describe('Customer name from the sales order behind the invoice; null without sales.orders.view, for an invoice without an order, or when the order is deleted'),
})

const listResponseSchema = z.object({
  items: z.array(listItemSchema),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
  totalPages: z.number(),
  totalIsCapped: z.boolean(),
  organization: organizationSchema,
})

const getDoc: OpenApiMethodDoc = {
  summary: 'List the sales invoices of the selected organization with their General Ledger posting status',
  description:
    'Reads invoices of exactly the selected organization (child organizations are not included), ordered by issue date. Invoices are read from the sales module through the query engine.',
  tags: ['Sales Invoice GL Posting'],
  query: listQueryDocSchema,
  responses: [{ status: 200, description: 'One page of invoices', schema: listResponseSchema }],
  errors: [
    { status: 400, description: 'Invalid query (INVALID_REQUEST)' },
    { status: 403, description: 'Missing sales_invoices_gl_posting.invoices.view, or organization outside the caller scope' },
    { status: 422, description: 'No organization selected (ORGANIZATION_REQUIRED)' },
    { status: 503, description: 'The sales module is not enabled (SALES_MODULE_UNAVAILABLE)' },
  ],
}

export const openApi: OpenApiRouteDoc = {
  tag: 'Sales Invoice GL Posting',
  summary: 'Sales invoices with posting status',
  methods: { GET: getDoc },
}

export { GET }
