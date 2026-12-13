'use client'

import * as React from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ReceiptText } from 'lucide-react'
import type { LegacyColumnDef as ColumnDef } from '@tanstack/react-table/legacy'
import type { SortingState } from '@tanstack/react-table'
import { Page, PageBody, PageHeader } from '@open-mercato/ui/backend/Page'
import { DataTable } from '@open-mercato/ui/backend/DataTable'
import { ListEmptyState } from '@open-mercato/ui/backend/filters/ListEmptyState'
import { Alert, AlertDescription, AlertTitle } from '@open-mercato/ui/primitives/alert'
import { KeyIcon } from '@open-mercato/ui/primitives/key-icon'
import { StatusBadge } from '@open-mercato/ui/primitives/status-badge'
import { SegmentedControl, SegmentedControlItem } from '@open-mercato/ui/primitives/segmented-control'
import { apiCall } from '@open-mercato/ui/backend/utils/apiCall'
import { useBackendChrome } from '@open-mercato/ui/backend/BackendChromeProvider'
import { useOrganizationScopeVersion } from '@open-mercato/shared/lib/frontend/useOrganizationScope'
import { useLocale, useT } from '@open-mercato/shared/lib/i18n/context'
import {
  attentionReasonLabel,
  buildListQuery,
  formatDay,
  formatMoney,
  INVOICE_LIST_PAGE_SIZE,
  organizationBlockerLabel,
  postingPermissions,
  postingStatusLabel,
  postingStatusVariant,
  readApiErrorMessage,
  type InvoiceListResponse,
  type InvoiceRow,
  type OrganizationPosting,
  type StatusFilterValue,
} from '../../../lib/invoicePostingView.client'

const LIST_PATH = '/api/sales_invoices_gl_posting/invoices'
const DETAIL_HREF = '/backend/sales_invoices_gl_posting/invoices'
const SETTINGS_HREF = '/backend/sales_invoices_gl_posting/settings'
const ENTRY_HREF = '/backend/ledger/journal-entries'

type LoadState = 'loading' | 'ready' | 'error'

export default function SalesInvoicePostingListPage() {
  const t = useT()
  const locale = useLocale()
  const router = useRouter()
  const { payload } = useBackendChrome()
  const scopeVersion = useOrganizationScopeVersion()
  const organizationId = payload ? payload.currentOrganization?.id ?? null : undefined
  const permissions = postingPermissions(payload?.grantedFeatures)

  const [status, setStatus] = React.useState<StatusFilterValue>('all')
  const [sorting, setSorting] = React.useState<SortingState>([{ id: 'issueDate', desc: true }])
  const [page, setPage] = React.useState(1)
  const [result, setResult] = React.useState<InvoiceListResponse | null>(null)
  const [loadState, setLoadState] = React.useState<LoadState>('loading')
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null)

  const sortDir: 'asc' | 'desc' = sorting[0]?.desc === false ? 'asc' : 'desc'

  React.useEffect(() => {
    setPage(1)
    setResult(null)
  }, [scopeVersion, organizationId])

  React.useEffect(() => {
    if (!organizationId) return
    let cancelled = false
    async function load() {
      setLoadState('loading')
      setErrorMessage(null)
      const fallback = t('sales_invoices_gl_posting.invoices.list.error.load', 'Could not load the sales invoices.')
      try {
        const response = await apiCall<InvoiceListResponse>(`${LIST_PATH}?${buildListQuery({ page, status, sortDir })}`)
        if (cancelled) return
        if (response.ok && response.result) {
          setResult(response.result)
          setLoadState('ready')
        } else {
          setErrorMessage(readApiErrorMessage(response.result, fallback))
          setLoadState('error')
        }
      } catch {
        if (!cancelled) {
          setErrorMessage(fallback)
          setLoadState('error')
        }
      }
    }
    load()
    return () => {
      cancelled = true
    }
  }, [organizationId, scopeVersion, page, status, sortDir, t])

  const columns = React.useMemo<ColumnDef<InvoiceRow>[]>(
    () => [
      {
        accessorKey: 'invoiceNumber',
        header: t('sales_invoices_gl_posting.invoices.list.columns.number', 'Invoice'),
        enableSorting: false,
        meta: { truncate: false },
        cell: ({ row }) => (
          <Link className="font-mono underline" href={`${DETAIL_HREF}/${encodeURIComponent(row.original.id)}`}>
            {row.original.invoiceNumber}
          </Link>
        ),
      },
      ...(permissions.canViewCustomer
        ? ([
            {
              id: 'customer',
              header: t('sales_invoices_gl_posting.invoices.list.columns.customer', 'Customer'),
              enableSorting: false,
              cell: ({ row }) => row.original.customer?.name ?? '—',
            },
          ] as ColumnDef<InvoiceRow>[])
        : []),
      {
        id: 'issueDate',
        accessorKey: 'issueDate',
        header: t('sales_invoices_gl_posting.invoices.list.columns.issueDate', 'Issue date'),
        enableSorting: true,
        cell: ({ row }) => formatDay(row.original.issueDate, locale),
      },
      {
        accessorKey: 'grandTotalGrossAmount',
        header: t('sales_invoices_gl_posting.invoices.list.columns.gross', 'Gross amount'),
        enableSorting: false,
        meta: { truncate: false },
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">
            {formatMoney(row.original.grandTotalGrossAmount, row.original.currencyCode, locale)}
          </span>
        ),
      },
      {
        accessorKey: 'postingStatus',
        header: t('sales_invoices_gl_posting.invoices.list.columns.postingStatus', 'Posting status'),
        enableSorting: false,
        meta: { truncate: false },
        cell: ({ row }) => (
          <StatusBadge variant={postingStatusVariant(row.original.postingStatus)} dot>
            {postingStatusLabel(row.original.postingStatus, t)}
          </StatusBadge>
        ),
      },
      {
        id: 'details',
        header: t('sales_invoices_gl_posting.invoices.list.columns.details', 'Details'),
        enableSorting: false,
        cell: ({ row }) => {
          const invoice = row.original
          if (invoice.posting) {
            return permissions.canOpenEntry ? (
              <Link className="underline" href={`${ENTRY_HREF}/${encodeURIComponent(invoice.posting.journalEntryId)}`}>
                {t('sales_invoices_gl_posting.invoices.list.openEntry', 'Open journal entry')}
              </Link>
            ) : (
              <span className="text-muted-foreground">{formatDay(invoice.posting.postedAt, locale)}</span>
            )
          }
          if (invoice.attentionReasons.length > 0) {
            return <span className="text-sm">{attentionReasonLabel(invoice.attentionReasons[0], t)}</span>
          }
          return <span className="text-muted-foreground">—</span>
        },
      },
    ],
    [t, locale, permissions.canOpenEntry, permissions.canViewCustomer],
  )

  const header = (
    <PageHeader
      appearance="page"
      title={t('sales_invoices_gl_posting.invoices.list.title', 'Sales invoice posting')}
      description={t(
        'sales_invoices_gl_posting.invoices.list.subtitle',
        'Sales invoices of the selected organization and their General Ledger posting status',
      )}
      leading={(
        <KeyIcon size={48}>
          <ReceiptText aria-hidden="true" />
        </KeyIcon>
      )}
    />
  )

  if (organizationId === null) {
    return (
      <Page>
        {header}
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

  const organization: OrganizationPosting | null = result?.organization ?? null
  const rows = result?.items ?? []

  return (
    <Page>
      {header}
      <PageBody>
        <div className="space-y-4">
          {organization && organization.blockers.length > 0 ? (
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
                {permissions.canManageSettings ? (
                  <Link className="mt-2 inline-block underline" href={SETTINGS_HREF}>
                    {t('sales_invoices_gl_posting.invoices.blocker.openSettings', 'Open the posting settings')}
                  </Link>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}
          <DataTable<InvoiceRow>
            title={(
              <SegmentedControl
                size="sm"
                value={status}
                onValueChange={(next) => {
                  setStatus(next as StatusFilterValue)
                  setPage(1)
                }}
                aria-label={t('sales_invoices_gl_posting.invoices.list.filter.label', 'Posting status')}
              >
                <SegmentedControlItem value="all">{t('sales_invoices_gl_posting.invoices.list.filter.all', 'All')}</SegmentedControlItem>
                <SegmentedControlItem value="unposted">
                  {t('sales_invoices_gl_posting.invoices.list.filter.unposted', 'Not posted')}
                </SegmentedControlItem>
                <SegmentedControlItem value="posted">{t('sales_invoices_gl_posting.invoices.list.filter.posted', 'Posted')}</SegmentedControlItem>
                <SegmentedControlItem value="attention">
                  {t('sales_invoices_gl_posting.invoices.list.filter.attention', 'Needs attention')}
                </SegmentedControlItem>
              </SegmentedControl>
            )}
            columns={columns}
            data={rows}
            manualSorting
            sorting={sorting}
            onSortingChange={(next) => {
              setSorting(next.length > 0 ? next : [{ id: 'issueDate', desc: true }])
              setPage(1)
            }}
            onRowClick={(row) => router.push(`${DETAIL_HREF}/${encodeURIComponent(row.id)}`)}
            pagination={{
              page,
              pageSize: INVOICE_LIST_PAGE_SIZE,
              total: result?.total ?? 0,
              totalPages: result?.totalPages ?? 1,
              totalIsCapped: result?.totalIsCapped ?? false,
              onPageChange: setPage,
            }}
            isLoading={loadState === 'loading' || organizationId === undefined}
            error={loadState === 'error' ? errorMessage : null}
            emptyState={
              status === 'all' ? (
                <ListEmptyState
                  entityName={t('sales_invoices_gl_posting.invoices.list.entityName', 'sales invoices')}
                  description={t(
                    'sales_invoices_gl_posting.invoices.list.empty',
                    'This organization has no sales invoices yet.',
                  )}
                />
              ) : (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  {t('sales_invoices_gl_posting.invoices.list.emptyFiltered', 'No invoices with this posting status.')}
                </p>
              )
            }
          />
          {result?.totalIsCapped ? (
            <p className="text-sm text-muted-foreground" data-testid="sales-invoice-posting-capped">
              {t(
                'sales_invoices_gl_posting.invoices.list.capped',
                'This filter checks a limited number of invoices, so the list may be incomplete. Narrow it down or post the invoices shown first.',
              )}
            </p>
          ) : null}
        </div>
      </PageBody>
    </Page>
  )
}
