/**
 * @jest-environment jsdom
 */
import * as React from 'react'
import { screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@open-mercato/shared/lib/testing/renderWithProviders'

const apiCallMock = jest.fn()
let chromePayload: Record<string, unknown> | null = null

jest.mock('@open-mercato/ui/backend/utils/apiCall', () => ({
  apiCall: (...args: unknown[]) => apiCallMock(...args),
}))
jest.mock('@open-mercato/ui/backend/BackendChromeProvider', () => ({
  useBackendChrome: () => ({ payload: chromePayload }),
}))
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
}))
jest.mock('@open-mercato/ui/backend/Page', () => ({
  Page: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PageBody: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}))
jest.mock('@open-mercato/ui/backend/DataTable', () => ({
  DataTable: ({
    data,
    columns,
    error,
    emptyState,
    isLoading,
    title,
  }: {
    data: Array<Record<string, unknown>>
    columns: Array<{ cell?: (ctx: { row: { original: Record<string, unknown> } }) => React.ReactNode; accessorKey?: string }>
    error?: React.ReactNode
    emptyState?: React.ReactNode
    isLoading?: boolean
    title?: React.ReactNode
  }) => (
    <div>
      {title}
      {isLoading ? <p>loading</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {!isLoading && !error && data.length === 0 ? emptyState : null}
      {data.map((row) => (
        <div key={String(row.id)} data-testid="row">
          {columns.map((column, index) => (
            <span key={index}>{column.cell ? column.cell({ row: { original: row } }) : String(row[column.accessorKey ?? ''])}</span>
          ))}
        </div>
      ))}
    </div>
  ),
}))

import SalesInvoicePostingListPage from '../page'

const organization = { postingEnabled: true, accountsConfigured: true, baseCurrencyCode: 'PLN', blockers: [] as string[] }

function invoice(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    invoiceNumber: `FS/2026/12/${id}`,
    status: 'issued',
    issueDate: '2026-12-01T00:00:00.000Z',
    dueDate: null,
    currencyCode: 'PLN',
    grandTotalNetAmount: '1000.0000',
    taxTotalAmount: '230.0000',
    grandTotalGrossAmount: '1230.0000',
    postingStatus: 'ready',
    posting: null,
    attentionReasons: [],
    operationDateRequired: false,
    customer: null,
    ...extra,
  }
}

function respond(body: Record<string, unknown>) {
  apiCallMock.mockResolvedValue({
    ok: true,
    status: 200,
    result: { items: [], total: 0, page: 1, pageSize: 50, totalPages: 1, totalIsCapped: false, organization, ...body },
  })
}

beforeEach(() => {
  apiCallMock.mockReset()
  chromePayload = {
    grantedFeatures: ['sales_invoices_gl_posting.invoices.view', 'ledger.entries.view'],
    currentOrganization: { id: 'org-a' },
  }
})

it('asks to choose one organization under "All organizations" and calls no route', async () => {
  chromePayload = { grantedFeatures: ['sales_invoices_gl_posting.invoices.view'], currentOrganization: null }
  renderWithProviders(<SalesInvoicePostingListPage />)
  expect(await screen.findByTestId('sales-invoice-posting-organization-required')).toBeTruthy()
  expect(screen.getByText('Choose one organization')).toBeTruthy()
  expect(apiCallMock).not.toHaveBeenCalled()
})

it('lists invoices with their status and links a posted one to its journal entry', async () => {
  respond({
    items: [
      invoice('1'),
      invoice('2', { postingStatus: 'posted', posting: { journalEntryId: 'je-2', postedAt: '2026-12-02T10:00:00.000Z' } }),
      invoice('3', { postingStatus: 'attention', attentionReasons: ['EXCHANGE_RATE_MISSING'], currencyCode: 'EUR' }),
    ],
    total: 3,
  })
  renderWithProviders(<SalesInvoicePostingListPage />)
  expect(await screen.findByText('FS/2026/12/1')).toBeTruthy()
  expect(apiCallMock.mock.calls[0][0]).toBe('/api/sales_invoices_gl_posting/invoices?page=1&pageSize=50&sortDir=desc')
  expect(screen.getAllByText('Ready to post').length).toBeGreaterThan(0)
  expect(screen.getAllByText('Posted').length).toBeGreaterThan(0)
  expect(screen.getAllByText('Needs attention').length).toBeGreaterThan(0)
  expect(screen.getByRole('link', { name: 'Open journal entry' }).getAttribute('href')).toBe('/backend/ledger/journal-entries/je-2')
  expect(screen.getByText('Invoices in a currency other than the base currency cannot be posted yet.')).toBeTruthy()
})

it('does not link to the journal entry without ledger.entries.view', async () => {
  chromePayload = { grantedFeatures: ['sales_invoices_gl_posting.invoices.view'], currentOrganization: { id: 'org-a' } }
  respond({ items: [invoice('2', { postingStatus: 'posted', posting: { journalEntryId: 'je-2', postedAt: '2026-12-02T10:00:00.000Z' } })], total: 1 })
  renderWithProviders(<SalesInvoicePostingListPage />)
  await screen.findByText('FS/2026/12/2')
  expect(screen.queryByRole('link', { name: 'Open journal entry' })).toBeNull()
})

it('shows organization blockers once above the list and the limit note when the list is capped', async () => {
  respond({
    items: [invoice('1'), invoice('4')],
    total: 2,
    totalIsCapped: true,
    organization: { ...organization, postingEnabled: false, blockers: ['POSTING_DISABLED'] },
  })
  renderWithProviders(<SalesInvoicePostingListPage />)
  expect(await screen.findByTestId('sales-invoice-posting-blockers')).toBeTruthy()
  expect(screen.getAllByText('Sales invoice posting is turned off for this organization.')).toHaveLength(1)
  expect(screen.getByTestId('sales-invoice-posting-capped')).toBeTruthy()
})

it('shows the empty state and the server error', async () => {
  respond({ items: [], total: 0 })
  const { unmount } = renderWithProviders(<SalesInvoicePostingListPage />)
  expect(await screen.findByText('This organization has no sales invoices yet.')).toBeTruthy()
  unmount()

  apiCallMock.mockReset()
  apiCallMock.mockResolvedValue({ ok: false, status: 503, result: { error: 'Sales module disabled', code: 'SALES_MODULE_UNAVAILABLE' } })
  renderWithProviders(<SalesInvoicePostingListPage />)
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Sales module disabled'))
})

it('shows the customer column with sales.orders.view, with a dash for an invoice without a customer', async () => {
  chromePayload = { grantedFeatures: ['sales_invoices_gl_posting.invoices.view', 'sales.orders.view'], currentOrganization: { id: 'org-a' } }
  respond({ items: [invoice('1', { customer: { name: 'Acme Sp. z o.o.' } }), invoice('2')], total: 2 })
  renderWithProviders(<SalesInvoicePostingListPage />)
  await screen.findByText('FS/2026/12/1')
  const rows = screen.getAllByTestId('row')
  expect(rows[0].children[1].textContent).toBe('Acme Sp. z o.o.')
  expect(rows[1].children[1].textContent).toBe('—')
})

it('hides the customer column without sales.orders.view', async () => {
  respond({ items: [invoice('1', { customer: { name: 'Acme Sp. z o.o.' } }), invoice('2')], total: 2 })
  renderWithProviders(<SalesInvoicePostingListPage />)
  await screen.findByText('FS/2026/12/1')
  expect(screen.queryByText('Acme Sp. z o.o.')).toBeNull()
  expect(screen.getAllByTestId('row')[1].children[1].textContent).not.toBe('—')
})
