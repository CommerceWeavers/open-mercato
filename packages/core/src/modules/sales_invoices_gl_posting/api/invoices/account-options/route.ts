import { NextResponse } from 'next/server'
import { z } from 'zod'
import type { EntityManager } from '@mikro-orm/postgresql'
import type { OpenApiMethodDoc, OpenApiRouteDoc } from '@open-mercato/shared/lib/openapi'
import { invoiceAccountOptionsQuerySchema } from '../../../data/validators'
import { listSettingsAccountOptions } from '../../../lib/settingsAccounts'
import { resolveScopedRouteContext } from '../../../lib/routeContext'
import { invoiceRouteErrorResponse } from '../../../lib/invoiceRouteErrors'

export const metadata = {
  GET: {
    requireAuth: true,
    requireFeatures: ['sales_invoices_gl_posting.invoices.post', 'ledger.accounts.view'],
  },
}

async function GET(req: Request) {
  try {
    const route = await resolveScopedRouteContext(req)
    const url = new URL(req.url)
    const { search } = invoiceAccountOptionsQuerySchema.parse({ search: url.searchParams.get('search') ?? undefined })
    const em = route.container.resolve('em') as EntityManager
    const items = await listSettingsAccountOptions(em, route.scope, search)
    return NextResponse.json({ items })
  } catch (err) {
    return invoiceRouteErrorResponse(err, 'sales_invoices_gl_posting.invoices.account-options.GET')
  }
}

const getDoc: OpenApiMethodDoc = {
  summary: 'List the ledger accounts an invoice line of the selected organization can be posted to',
  description:
    'Active ledger accounts of exactly the selected organization, at most 50, ordered by number. The same accounts the posting accepts (ACCOUNT_OUT_OF_SCOPE otherwise).',
  tags: ['Sales Invoice GL Posting'],
  query: z.object({ search: z.string().optional().describe('Matches the account number or description') }),
  responses: [
    {
      status: 200,
      description: 'Account options',
      schema: z.object({
        items: z.array(z.object({ id: z.uuid(), number: z.string(), description: z.string().nullable() })),
      }),
    },
  ],
  errors: [
    { status: 400, description: 'Invalid query (INVALID_REQUEST)' },
    {
      status: 403,
      description: 'Missing sales_invoices_gl_posting.invoices.post or ledger.accounts.view, or organization outside the caller scope',
    },
    { status: 422, description: 'No organization selected (ORGANIZATION_REQUIRED)' },
  ],
}

export const openApi: OpenApiRouteDoc = {
  tag: 'Sales Invoice GL Posting',
  summary: 'Revenue account options for invoice posting',
  methods: { GET: getDoc },
}

export { GET }
