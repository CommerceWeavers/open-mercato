import { z } from 'zod'
import { isCalendarDate } from '../lib/postingDates'

export const lineRevenueAccountInputSchema = z.object({
  salesInvoiceLineId: z.uuid(),
  accountId: z.uuid(),
})

/**
 * Input shape of `postSalesInvoiceToLedger`. Only the shape is checked here:
 * an empty or duplicated assignment list, a line outside the invoice and an
 * account outside the posting's organization are business rejections the
 * command answers with 422 (`INVALID_LINE_ACCOUNTS`, `ACCOUNT_OUT_OF_SCOPE`),
 * because they need the invoice and the organization's chart to decide.
 * `operationDate` is an optional calendar day (`YYYY-MM-DD`) that becomes both
 * the operation date and the document date of the entry; it is required by the
 * command when the invoice issue date is not exactly midnight UTC.
 */
export const postSalesInvoiceToLedgerSchema = z.object({
  salesInvoiceId: z.uuid(),
  lineAccounts: z.array(lineRevenueAccountInputSchema),
  contractorId: z.uuid().optional(),
  operationDate: z
    .string()
    .refine(isCalendarDate, {
      message: 'operationDate must be a calendar date in YYYY-MM-DD format.',
      params: {
        i18nKey: 'sales_invoices_gl_posting.errors.operationDateInvalid',
        i18nFallback: 'operationDate must be a calendar date in YYYY-MM-DD format.',
      },
    })
    .optional(),
})

/**
 * Body of `POST /api/sales_invoices_gl_posting/postings/:salesInvoiceId/post`.
 * The invoice id comes from the path; tenant and organization from the session.
 */
export const postInvoiceBodySchema = postSalesInvoiceToLedgerSchema.omit({ salesInvoiceId: true })

/**
 * Body of `PUT /api/sales_invoices_gl_posting/settings`. Both required accounts
 * must be sent, so `postingEnabled` cannot be turned on without them. `updatedAt`
 * is the version the client read; `null` is accepted only before the first save.
 */
export const settingsUpdateSchema = z.object({
  receivableAccountId: z.uuid(),
  vatOutputAccountId: z.uuid(),
  roundingAccountId: z.uuid().nullable(),
  postingEnabled: z.boolean(),
  updatedAt: z.string().min(1).nullable(),
})

export type LineRevenueAccountInput = z.infer<typeof lineRevenueAccountInputSchema>
export type PostSalesInvoiceToLedgerInput = z.infer<typeof postSalesInvoiceToLedgerSchema>
export type SettingsUpdateInput = z.infer<typeof settingsUpdateSchema>
export type PostInvoiceBody = z.infer<typeof postInvoiceBodySchema>

export const INVOICE_LIST_MAX_PAGE_SIZE = 100
export const INVOICE_LIST_DEFAULT_PAGE_SIZE = 50
export const INVOICE_STATUS_FILTERS = ['all', 'posted', 'unposted', 'attention'] as const
export const INVOICE_SORT_DIRECTIONS = ['asc', 'desc'] as const

function integerParam(key: string, fallback: string, max: number) {
  return z
    .string()
    .optional()
    .refine((value) => value === undefined || (/^[1-9]\d{0,5}$/.test(value) && Number(value) <= max), {
      message: `[internal] ${fallback}`,
      params: { i18nKey: key, i18nFallback: fallback },
    })
}

function enumParam<const Values extends readonly [string, ...string[]]>(values: Values, key: string, fallback: string) {
  return z
    .string()
    .optional()
    .refine((value): value is Values[number] | undefined => value === undefined || (values as readonly string[]).includes(value), {
      message: `[internal] ${fallback}`,
      params: { i18nKey: key, i18nFallback: fallback },
    })
}

export const invoiceListQuerySchema = z
  .object({
    page: integerParam('sales_invoices_gl_posting.errors.pageInvalid', 'page must be a whole number from 1.', 999999),
    pageSize: integerParam(
      'sales_invoices_gl_posting.errors.pageSizeInvalid',
      `pageSize must be a whole number from 1 to ${INVOICE_LIST_MAX_PAGE_SIZE}.`,
      INVOICE_LIST_MAX_PAGE_SIZE,
    ),
    status: enumParam(
      INVOICE_STATUS_FILTERS,
      'sales_invoices_gl_posting.errors.statusFilterInvalid',
      'status must be one of: all, posted, unposted, attention.',
    ),
    sortDir: enumParam(INVOICE_SORT_DIRECTIONS, 'sales_invoices_gl_posting.errors.sortDirInvalid', 'sortDir must be asc or desc.'),
  })
  .transform((query) => ({
    page: query.page ? Number(query.page) : 1,
    pageSize: query.pageSize ? Number(query.pageSize) : INVOICE_LIST_DEFAULT_PAGE_SIZE,
    status: (query.status ?? 'all') as (typeof INVOICE_STATUS_FILTERS)[number],
    sortDir: (query.sortDir ?? 'desc') as (typeof INVOICE_SORT_DIRECTIONS)[number],
  }))

export const salesInvoiceIdParamSchema = z.string().refine((value) => z.uuid().safeParse(value).success, {
  message: '[internal] salesInvoiceId must be a UUID.',
  params: {
    i18nKey: 'sales_invoices_gl_posting.errors.invoiceIdInvalid',
    i18nFallback: 'The invoice id must be a UUID.',
  },
})

export const invoiceAccountOptionsQuerySchema = z.object({
  search: z
    .string()
    .optional()
    .refine((value) => value === undefined || value.length <= 200, {
      message: '[internal] search must be at most 200 characters.',
      params: {
        i18nKey: 'sales_invoices_gl_posting.errors.searchTooLong',
        i18nFallback: 'search must be at most 200 characters.',
      },
    }),
})

export type InvoiceListQuery = z.infer<typeof invoiceListQuerySchema>
