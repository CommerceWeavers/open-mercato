import { NextResponse } from 'next/server'
import { z } from 'zod'
import { resolveTranslations } from '@open-mercato/shared/lib/i18n/server'
import { routeErrorResponse, type RouteErrorMessages } from './routeContext'

export const INVOICE_READ_ERRORS: RouteErrorMessages = {
  busy: {
    key: 'sales_invoices_gl_posting.errors.postingBusy',
    fallback: 'This invoice is being posted by another request. Try again.',
  },
  invalid: {
    key: 'sales_invoices_gl_posting.errors.invalidInvoiceRequest',
    fallback: 'The invoice request is invalid.',
  },
  failureCode: 'sales_invoices_gl_posting.invoice_read_route_failed',
}

type TranslateFn = (key: string, fallback: string) => string

export function translateIssues(issues: z.core.$ZodIssue[], translate: TranslateFn) {
  return issues.map((issue) => {
    const params = (issue as { params?: Record<string, unknown> }).params
    const key = typeof params?.i18nKey === 'string' ? params.i18nKey : null
    const fallback = typeof params?.i18nFallback === 'string' ? params.i18nFallback : issue.message
    return { path: issue.path, message: key ? translate(key, fallback) : issue.message }
  })
}

export async function invoiceRouteErrorResponse(err: unknown, label: string) {
  if (err instanceof z.ZodError) {
    const { translate } = await resolveTranslations()
    return NextResponse.json(
      {
        error: translate(INVOICE_READ_ERRORS.invalid.key, INVOICE_READ_ERRORS.invalid.fallback),
        code: 'INVALID_REQUEST',
        details: translateIssues(err.issues, translate),
      },
      { status: 400 },
    )
  }
  return routeErrorResponse(err, label, INVOICE_READ_ERRORS)
}
