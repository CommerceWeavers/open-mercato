'use client'

import * as React from 'react'
import Link from 'next/link'
import { FileText, ReceiptText } from 'lucide-react'
import { Page, PageBody, PageHeader } from '@open-mercato/ui/backend/Page'
import { Alert, AlertDescription, AlertTitle } from '@open-mercato/ui/primitives/alert'
import { Button } from '@open-mercato/ui/primitives/button'
import { Input } from '@open-mercato/ui/primitives/input'
import { KeyIcon } from '@open-mercato/ui/primitives/key-icon'
import { StatusBadge } from '@open-mercato/ui/primitives/status-badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@open-mercato/ui/primitives/table'
import { ComboboxInput, type ComboboxOption } from '@open-mercato/ui/backend/inputs/ComboboxInput'
import { ErrorMessage, LoadingMessage, RecordNotFoundState } from '@open-mercato/ui/backend/detail'
import { apiCall } from '@open-mercato/ui/backend/utils/apiCall'
import { flash } from '@open-mercato/ui/backend/FlashMessages'
import { useConfirmDialog } from '@open-mercato/ui/backend/confirm-dialog'
import { useGuardedMutation } from '@open-mercato/ui/backend/injection/useGuardedMutation'
import { useBackendChrome } from '@open-mercato/ui/backend/BackendChromeProvider'
import { useOrganizationScopeVersion } from '@open-mercato/shared/lib/frontend/useOrganizationScope'
import { useLocale, useT } from '@open-mercato/shared/lib/i18n/context'
import {
  attentionReasonLabel,
  buildPostingBody,
  canOfferPosting,
  formatAmount,
  formatDay,
  formatMoney,
  organizationBlockerLabel,
  postingFormComplete,
  postingPermissions,
  postingStatusLabel,
  postingStatusVariant,
  readApiErrorCode,
  readApiErrorMessage,
  type InvoiceDetailResponse,
} from '../../../../lib/invoicePostingView.client'

const DETAIL_PATH = '/api/sales_invoices_gl_posting/invoices'
const ACCOUNT_OPTIONS_PATH = '/api/sales_invoices_gl_posting/invoices/account-options'
const POSTINGS_PATH = '/api/sales_invoices_gl_posting/postings'
const LIST_HREF = '/backend/sales_invoices_gl_posting/invoices'
const ENTRY_HREF = '/backend/ledger/journal-entries'

type AccountOptionItem = { id?: unknown; number?: unknown; description?: unknown }

async function loadRevenueAccountOptions(query?: string): Promise<ComboboxOption[]> {
  const params = new URLSearchParams()
  const trimmed = query?.trim()
  if (trimmed) params.set('search', trimmed)
  const suffix = params.toString()
  const response = await apiCall<{ items?: AccountOptionItem[] }>(
    suffix ? `${ACCOUNT_OPTIONS_PATH}?${suffix}` : ACCOUNT_OPTIONS_PATH,
    undefined,
    { fallback: { items: [] } },
  )
  const items = Array.isArray(response.result?.items) ? response.result.items : []
  return items.flatMap((item) => {
    const id = typeof item.id === 'string' ? item.id : null
    const number = typeof item.number === 'string' ? item.number : null
    if (!id || !number) return []
    const description = typeof item.description === 'string' && item.description.length > 0 ? item.description : null
    return [{ value: id, label: description ? `${number} — ${description}` : number }]
  })
}

function ReadOnlyField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="mb-1 text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="flex min-h-10 items-center rounded-md border border-input bg-muted/40 px-3 py-2 text-sm text-foreground">
        {children}
      </dd>
    </div>
  )
}

function SectionCard({ title, children, testId }: { title: string; children: React.ReactNode; testId?: string }) {
  return (
    <section className="space-y-4 rounded-xl border bg-card p-6 text-card-foreground" aria-label={title} data-testid={testId}>
      <h2 className="flex items-center gap-3 text-lg font-medium">
        <FileText className="size-5 text-muted-foreground" aria-hidden="true" />
        {title}
      </h2>
      {children}
    </section>
  )
}

export default function SalesInvoicePostingDetailPage({ params }: { params?: { id?: string } }) {
  const t = useT()
  const locale = useLocale()
  const id = params?.id
  const { payload } = useBackendChrome()
  const scopeVersion = useOrganizationScopeVersion()
  const organizationId = payload ? payload.currentOrganization?.id ?? null : undefined
  const permissions = postingPermissions(payload?.grantedFeatures)
  const { confirm, ConfirmDialogElement } = useConfirmDialog()
  const mutationContextId = 'sales-invoice-posting-detail:mutation'
  const { runMutation, retryLastMutation } = useGuardedMutation<{
    formId: string
    resourceKind: string
    resourceId: string
    retryLastMutation: () => Promise<boolean>
  }>({
    contextId: mutationContextId,
    blockedMessage: t('ui.forms.flash.saveBlocked', 'Save blocked by validation'),
  })

  const [detail, setDetail] = React.useState<InvoiceDetailResponse | null>(null)
  const [isLoading, setIsLoading] = React.useState(true)
  const [isNotFound, setIsNotFound] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [reloadToken, setReloadToken] = React.useState(0)
  const [accounts, setAccounts] = React.useState<Record<string, string>>({})
  const accountLabels = React.useRef(new Map<string, string>())
  const loadAccountOptions = React.useCallback(async (query?: string): Promise<ComboboxOption[]> => {
    const options = await loadRevenueAccountOptions(query)
    for (const option of options) accountLabels.current.set(option.value, option.label)
    return options
  }, [])
  const resolveAccountLabel = React.useCallback((value: string) => accountLabels.current.get(value) ?? value, [])
  const [operationDate, setOperationDate] = React.useState('')
  const [isPosting, setIsPosting] = React.useState(false)
  const [postError, setPostError] = React.useState<string | null>(null)
  const postingInFlight = React.useRef(false)

  React.useEffect(() => {
    if (!id || !organizationId) return
    let cancelled = false
    async function load() {
      setIsLoading(true)
      setIsNotFound(false)
      setError(null)
      const fallback = t('sales_invoices_gl_posting.invoices.detail.error.load', 'Could not load the sales invoice.')
      try {
        const response = await apiCall<InvoiceDetailResponse>(`${DETAIL_PATH}/${encodeURIComponent(id as string)}`)
        if (cancelled) return
        if (response.ok && response.result) {
          setDetail(response.result)
        } else if (response.status === 404) {
          setDetail(null)
          setIsNotFound(true)
        } else {
          setDetail(null)
          setError(readApiErrorMessage(response.result, fallback))
        }
      } catch {
        if (!cancelled) setError(fallback)
      } finally {
        if (!cancelled) setIsLoading(false)
      }
    }
    load()
    return () => {
      cancelled = true
    }
  }, [id, organizationId, scopeVersion, reloadToken, t])

  React.useEffect(() => {
    setAccounts({})
    setOperationDate('')
    setPostError(null)
  }, [id, organizationId, scopeVersion])

  const handlePost = React.useCallback(async () => {
    if (!detail || !id || postingInFlight.current) return
    postingInFlight.current = true
    const confirmed = await confirm({
      title: t('sales_invoices_gl_posting.invoices.post.confirmTitle', 'Post invoice {{number}}?', {
        number: detail.invoice.invoiceNumber,
      }),
      description: t(
        'sales_invoices_gl_posting.invoices.post.confirmDescription',
        'This creates a journal entry in the General Ledger. A posted invoice cannot be posted again.',
      ),
      confirmText: t('sales_invoices_gl_posting.invoices.post.confirm', 'Post'),
    })
    if (!confirmed) {
      postingInFlight.current = false
      return
    }
    setIsPosting(true)
    setPostError(null)
    try {
      const body = buildPostingBody(detail.lines, accounts, detail.operationDateRequired ? operationDate : null)
      await runMutation({
        operation: async () => {
          const call = await apiCall<{ journalEntryId: string }>(
            `${POSTINGS_PATH}/${encodeURIComponent(id)}/post`,
            { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
          )
          if (!call.ok) {
            throw Object.assign(new Error('[internal] sales_invoices_gl_posting.post failed'), {
              status: call.status,
              body: call.result,
            })
          }
          return call.result
        },
        context: {
          formId: mutationContextId,
          resourceKind: 'sales_invoices_gl_posting.posting',
          resourceId: id,
          retryLastMutation,
        },
      })
      flash(t('sales_invoices_gl_posting.invoices.post.success', 'The invoice was posted to the General Ledger.'), 'success')
    } catch (err) {
      const failure = err as { status?: number; body?: unknown } | null
      const fallback = t('sales_invoices_gl_posting.invoices.post.error', 'Could not post the invoice.')
      const message = readApiErrorMessage(failure?.body, fallback)
      const code = readApiErrorCode(failure?.body)
      setPostError(
        code === 'ALREADY_POSTED'
          ? t('sales_invoices_gl_posting.invoices.post.alreadyPosted', 'This invoice has already been posted. The status was refreshed.')
          : message,
      )
    } finally {
      postingInFlight.current = false
      setIsPosting(false)
      setReloadToken((token) => token + 1)
    }
  }, [detail, id, confirm, t, accounts, operationDate, runMutation, retryLastMutation])

  if (organizationId === null) {
    return (
      <Page>
        <PageBody>
          <Alert status="information" data-testid="sales-invoice-posting-organization-required">
            <AlertTitle>{t('sales_invoices_gl_posting.invoices.organizationRequired.title', 'Choose one organization')}</AlertTitle>
            <AlertDescription>
              {t(
                'sales_invoices_gl_posting.invoices.organizationRequired.description',
                'Sales invoice posting covers one organization. Choose it in the organization switcher.',
              )}
            </AlertDescription>
          </Alert>
        </PageBody>
      </Page>
    )
  }

  if (isLoading && !detail) {
    return (
      <Page>
        <PageBody>
          <LoadingMessage label={t('sales_invoices_gl_posting.invoices.detail.loading', 'Loading the sales invoice…')} />
        </PageBody>
      </Page>
    )
  }

  if (isNotFound) {
    return (
      <Page>
        <PageBody>
          <RecordNotFoundState
            label={t('sales_invoices_gl_posting.invoices.detail.notFound', 'Sales invoice not found in this organization.')}
            backHref={LIST_HREF}
            backLabel={t('sales_invoices_gl_posting.invoices.detail.backToList', 'Back to sales invoice posting')}
          />
        </PageBody>
      </Page>
    )
  }

  if (error || !detail) {
    return (
      <Page>
        <PageBody>
          <ErrorMessage label={error ?? t('sales_invoices_gl_posting.invoices.detail.error.load', 'Could not load the sales invoice.')} />
        </PageBody>
      </Page>
    )
  }

  const { invoice, lines, organization, posting } = detail
  const offerPosting = canOfferPosting(permissions, organization, detail.postingStatus)
  const formComplete = postingFormComplete(lines, accounts, detail.operationDateRequired, operationDate)

  return (
    <Page>
      <PageHeader
        appearance="page"
        title={t('sales_invoices_gl_posting.invoices.detail.title', 'Sales invoice {{number}}', { number: invoice.invoiceNumber })}
        description={formatMoney(invoice.grandTotalGrossAmount, invoice.currencyCode, locale)}
        leading={(
          <KeyIcon size={48}>
            <ReceiptText aria-hidden="true" />
          </KeyIcon>
        )}
        actions={
          offerPosting ? (
            <Button
              onClick={handlePost}
              disabled={!formComplete || isPosting}
              data-testid="sales-invoice-post-button"
            >
              {isPosting
                ? t('sales_invoices_gl_posting.invoices.post.inProgress', 'Posting…')
                : t('sales_invoices_gl_posting.invoices.post.action', 'Post to ledger')}
            </Button>
          ) : undefined
        }
      />
      <PageBody>
        <div className="space-y-4">
          {organization.blockers.length > 0 && !posting ? (
            <Alert status="warning" data-testid="sales-invoice-posting-blockers">
              <AlertTitle>
                {t('sales_invoices_gl_posting.invoices.blocker.title', 'Invoices cannot be posted in this organization yet')}
              </AlertTitle>
              <AlertDescription>
                <ul className="list-disc pl-5">
                  {organization.blockers.map((blocker) => (
                    <li key={blocker}>{organizationBlockerLabel(blocker, t)}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}
          {detail.attentionReasons.length > 0 ? (
            <Alert status="warning" data-testid="sales-invoice-attention">
              <AlertTitle>{t('sales_invoices_gl_posting.invoices.attention.title', 'This invoice cannot be posted')}</AlertTitle>
              <AlertDescription>
                <ul className="list-disc pl-5">
                  {detail.attentionReasons.map((reason) => (
                    <li key={reason}>{attentionReasonLabel(reason, t)}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}
          {postError ? (
            <Alert status="error" data-testid="sales-invoice-post-error">
              <AlertDescription>{postError}</AlertDescription>
            </Alert>
          ) : null}

          <SectionCard title={t('sales_invoices_gl_posting.invoices.detail.document.title', 'Invoice details')} testId="sales-invoice-document">
            <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <ReadOnlyField label={t('sales_invoices_gl_posting.invoices.detail.field.number', 'Invoice number')}>
                {invoice.invoiceNumber}
              </ReadOnlyField>
              {permissions.canViewCustomer ? (
                <ReadOnlyField label={t('sales_invoices_gl_posting.invoices.detail.field.customer', 'Customer')}>
                  {detail.customer?.name ?? '—'}
                </ReadOnlyField>
              ) : null}
              <ReadOnlyField label={t('sales_invoices_gl_posting.invoices.detail.field.issueDate', 'Issue date')}>
                {formatDay(invoice.issueDate, locale)}
              </ReadOnlyField>
              <ReadOnlyField label={t('sales_invoices_gl_posting.invoices.detail.field.dueDate', 'Due date')}>
                {formatDay(invoice.dueDate, locale)}
              </ReadOnlyField>
              <ReadOnlyField label={t('sales_invoices_gl_posting.invoices.detail.field.currency', 'Currency')}>
                {invoice.currencyCode}
              </ReadOnlyField>
              <ReadOnlyField label={t('sales_invoices_gl_posting.invoices.detail.field.net', 'Net amount')}>
                <span className="font-mono tabular-nums">{formatAmount(invoice.grandTotalNetAmount, locale)}</span>
              </ReadOnlyField>
              <ReadOnlyField label={t('sales_invoices_gl_posting.invoices.detail.field.tax', 'VAT')}>
                <span className="font-mono tabular-nums">{formatAmount(invoice.taxTotalAmount, locale)}</span>
              </ReadOnlyField>
              <ReadOnlyField label={t('sales_invoices_gl_posting.invoices.detail.field.gross', 'Gross amount')}>
                <span className="font-mono tabular-nums">{formatAmount(invoice.grandTotalGrossAmount, locale)}</span>
              </ReadOnlyField>
              <ReadOnlyField label={t('sales_invoices_gl_posting.invoices.detail.field.postingStatus', 'Posting status')}>
                <StatusBadge variant={postingStatusVariant(detail.postingStatus)} dot>
                  {postingStatusLabel(detail.postingStatus, t)}
                </StatusBadge>
              </ReadOnlyField>
            </dl>
            {posting ? (
              <div className="flex flex-wrap items-center gap-3 text-sm" data-testid="sales-invoice-posting-record">
                <span>
                  {t('sales_invoices_gl_posting.invoices.detail.postedAt', 'Posted on {{date}}', {
                    date: formatDay(posting.postedAt, locale),
                  })}
                </span>
                {permissions.canOpenEntry ? (
                  <Link
                    className="underline"
                    href={`${ENTRY_HREF}/${encodeURIComponent(posting.journalEntryId)}`}
                    data-testid="sales-invoice-entry-link"
                  >
                    {t('sales_invoices_gl_posting.invoices.list.openEntry', 'Open journal entry')}
                  </Link>
                ) : null}
              </div>
            ) : null}
            {offerPosting && detail.operationDateRequired ? (
              <div className="max-w-xs space-y-1">
                <label className="text-xs font-medium text-muted-foreground" htmlFor="sales-invoice-operation-date">
                  {t('sales_invoices_gl_posting.invoices.detail.field.operationDate', 'Posting date')}
                </label>
                <Input
                  id="sales-invoice-operation-date"
                  type="date"
                  value={operationDate}
                  onChange={(event) => setOperationDate(event.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  {t(
                    'sales_invoices_gl_posting.invoices.detail.operationDateHelp',
                    'The issue date has a time of day, so choose the calendar day to post the invoice on.',
                  )}
                </p>
              </div>
            ) : null}
          </SectionCard>

          <SectionCard title={t('sales_invoices_gl_posting.invoices.detail.lines.title', 'Invoice lines')} testId="sales-invoice-lines">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader className="text-xs">
                  <TableRow>
                    <TableHead className="w-8 px-2">#</TableHead>
                    <TableHead className="px-3">{t('sales_invoices_gl_posting.invoices.detail.lines.columns.name', 'Item')}</TableHead>
                    <TableHead className="px-3 text-right">{t('sales_invoices_gl_posting.invoices.detail.lines.columns.net', 'Net')}</TableHead>
                    <TableHead className="px-3 text-right">{t('sales_invoices_gl_posting.invoices.detail.lines.columns.tax', 'VAT')}</TableHead>
                    <TableHead className="min-w-64 px-3">
                      {t('sales_invoices_gl_posting.invoices.detail.lines.columns.revenueAccount', 'Revenue account')}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {lines.map((line, index) => (
                    <TableRow key={line.id} data-testid="sales-invoice-line">
                      <TableCell className="px-2 py-3 text-xs text-muted-foreground">{index + 1}</TableCell>
                      <TableCell className="px-3 py-3">{line.name || line.description || '—'}</TableCell>
                      <TableCell className="px-3 py-3 text-right font-mono tabular-nums">{formatAmount(line.totalNetAmount, locale)}</TableCell>
                      <TableCell className="px-3 py-3 text-right font-mono tabular-nums">{formatAmount(line.taxAmount, locale)}</TableCell>
                      <TableCell className="px-3 py-3">
                        {line.revenueAccount ? (
                          <span data-testid="sales-invoice-line-account">
                            <span className="font-mono">{line.revenueAccount.number}</span>
                            {line.revenueAccount.description ? <span> {line.revenueAccount.description}</span> : null}
                          </span>
                        ) : offerPosting && line.postable ? (
                          <ComboboxInput
                            value={accounts[line.id] ?? ''}
                            onChange={(next) => setAccounts((current) => ({ ...current, [line.id]: next }))}
                            loadSuggestions={loadAccountOptions}
                            resolveLabel={resolveAccountLabel}
                            allowCustomValues={false}
                            placeholder={t('sales_invoices_gl_posting.invoices.detail.lines.chooseAccount', 'Choose a revenue account')}
                            disabled={isPosting}
                            aria-required
                          />
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </SectionCard>
        </div>
      </PageBody>
      {ConfirmDialogElement}
    </Page>
  )
}
