/**
 * @jest-environment jsdom
 */
import * as React from 'react'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@open-mercato/shared/lib/testing/renderWithProviders'

const apiCallMock = jest.fn()
const confirmMock = jest.fn()
let chromePayload: Record<string, unknown> | null = null

jest.mock('@open-mercato/ui/backend/utils/apiCall', () => ({
  apiCall: (...args: unknown[]) => apiCallMock(...args),
}))
jest.mock('@open-mercato/ui/backend/BackendChromeProvider', () => ({
  useBackendChrome: () => ({ payload: chromePayload }),
}))
jest.mock('@open-mercato/ui/backend/FlashMessages', () => ({ flash: jest.fn() }))
jest.mock('@open-mercato/ui/backend/confirm-dialog', () => ({
  useConfirmDialog: () => ({ confirm: (...args: unknown[]) => confirmMock(...args), ConfirmDialogElement: null }),
}))
jest.mock('@open-mercato/ui/backend/injection/useGuardedMutation', () => ({
  useGuardedMutation: () => ({
    runMutation: ({ operation }: { operation: () => Promise<unknown> }) => operation(),
    retryLastMutation: jest.fn(),
  }),
}))
type ComboProps = {
  value: string
  onChange: (next: string) => void
  placeholder?: string
  loadSuggestions?: (query?: string) => Promise<Array<{ value: string; label: string }>>
  resolveLabel?: (value: string) => string | Promise<string>
}
const comboProps: ComboProps[] = []
jest.mock('@open-mercato/ui/backend/inputs/ComboboxInput', () => ({
  ComboboxInput: (props: ComboProps) => {
    comboProps.push(props)
    return <input aria-label={props.placeholder} value={props.value} onChange={(event) => props.onChange(event.target.value)} />
  },
}))
jest.mock('@open-mercato/ui/backend/Page', () => ({
  Page: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PageBody: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PageHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) => (
    <header>
      <h1>{title}</h1>
      {actions}
    </header>
  ),
}))

import SalesInvoicePostingDetailPage from '../page'

const POSTER = ['sales_invoices_gl_posting.invoices.view', 'sales_invoices_gl_posting.invoices.post', 'ledger.accounts.view', 'ledger.entries.view']

const organization = { postingEnabled: true, accountsConfigured: true, baseCurrencyCode: 'PLN', blockers: [] as string[] }

function detail(extra: Record<string, unknown> = {}) {
  return {
    invoice: {
      id: 'inv-1',
      invoiceNumber: 'FS/2026/12/0001',
      status: 'issued',
      issueDate: '2026-12-01T00:00:00.000Z',
      dueDate: '2026-12-15T00:00:00.000Z',
      currencyCode: 'PLN',
      grandTotalNetAmount: '1000.0000',
      taxTotalAmount: '230.0000',
      grandTotalGrossAmount: '1230.0000',
    },
    lines: [
      {
        id: 'line-1', lineNumber: 1, kind: 'service', name: 'Wdrożenie', description: null, quantity: '1', quantityUnit: null,
        totalNetAmount: '1000.0000', taxAmount: '230.0000', totalGrossAmount: '1230.0000', postable: true, revenueAccount: null,
      },
    ],
    postingStatus: 'ready',
    posting: null,
    attentionReasons: [],
    operationDateRequired: false,
    defaultOperationDate: '2026-12-01',
    organization,
    customer: null,
    ...extra,
  }
}

const posted = detail({
  postingStatus: 'posted',
  posting: { journalEntryId: 'je-1', postedAt: '2026-12-02T10:00:00.000Z' },
  defaultOperationDate: null,
  lines: [{ ...detail().lines[0], revenueAccount: { id: 'acc-700', number: '700', description: 'Przychody ze sprzedaży' } }],
})

function serve(sequence: unknown[]) {
  const queue = [...sequence]
  apiCallMock.mockImplementation(async (url: string, init?: { method?: string }) => {
    if (init?.method === 'POST') return { ok: true, status: 200, result: { journalEntryId: 'je-1' } }
    if (url.startsWith('/api/sales_invoices_gl_posting/invoices/inv-1')) {
      const next = queue.length > 1 ? queue.shift() : queue[0]
      return { ok: true, status: 200, result: next }
    }
    return { ok: false, status: 404, result: null }
  })
}

beforeEach(() => {
  comboProps.length = 0
  apiCallMock.mockReset()
  confirmMock.mockReset()
  chromePayload = { grantedFeatures: POSTER, currentOrganization: { id: 'org-a' } }
})

it('offers posting for a ready invoice and enables it once every line has an account', async () => {
  serve([detail()])
  renderWithProviders(<SalesInvoicePostingDetailPage params={{ id: 'inv-1' }} />)
  const button = (await screen.findByTestId('sales-invoice-post-button')) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Choose a revenue account'), { target: { value: 'acc-700' } })
  expect(button.disabled).toBe(false)
})

it('shows the account number and name, not the account id, once an account is chosen on every line', async () => {
  const twoLines = detail({ lines: [detail().lines[0], { ...detail().lines[0], id: 'line-2', lineNumber: 2, name: 'Szkolenie' }] })
  serve([twoLines])
  const invoiceRoute = apiCallMock.getMockImplementation()!
  apiCallMock.mockImplementation(async (url: string, init?: { method?: string }) => {
    if (url.startsWith('/api/sales_invoices_gl_posting/invoices/account-options')) {
      return { ok: true, status: 200, result: { items: [{ id: 'acc-700', number: '700-1', description: 'Przychody ze sprzedaży usług' }] } }
    }
    return invoiceRoute(url, init)
  })
  renderWithProviders(<SalesInvoicePostingDetailPage params={{ id: 'inv-1' }} />)
  await screen.findByTestId('sales-invoice-post-button')
  const [first, second] = comboProps.slice(-2)
  expect(first.resolveLabel).toBeDefined()
  expect(await first.resolveLabel!('acc-700')).toBe('acc-700')
  await first.loadSuggestions!('700')
  expect(await first.resolveLabel!('acc-700')).toBe('700-1 — Przychody ze sprzedaży usług')
  expect(await second.resolveLabel!('acc-700')).toBe('700-1 — Przychody ze sprzedaży usług')
})

it.each([
  ['without invoices.post', ['sales_invoices_gl_posting.invoices.view', 'ledger.accounts.view']],
  ['without ledger.accounts.view', ['sales_invoices_gl_posting.invoices.view', 'sales_invoices_gl_posting.invoices.post']],
])('hides the post button %s', async (_label, features) => {
  chromePayload = { grantedFeatures: features, currentOrganization: { id: 'org-a' } }
  serve([detail()])
  renderWithProviders(<SalesInvoicePostingDetailPage params={{ id: 'inv-1' }} />)
  await screen.findByText('Sales invoice FS/2026/12/0001')
  expect(screen.queryByTestId('sales-invoice-post-button')).toBeNull()
  expect(screen.queryByLabelText('Choose a revenue account')).toBeNull()
})

it('hides the post button when posting is turned off or the invoice needs attention', async () => {
  serve([detail({ organization: { ...organization, postingEnabled: false, blockers: ['POSTING_DISABLED'] } })])
  const first = renderWithProviders(<SalesInvoicePostingDetailPage params={{ id: 'inv-1' }} />)
  await screen.findByText('Sales invoice posting is turned off for this organization.')
  expect(screen.queryByTestId('sales-invoice-post-button')).toBeNull()
  first.unmount()

  serve([detail({ postingStatus: 'attention', attentionReasons: ['INVOICE_TOTALS_MISMATCH'] })])
  renderWithProviders(<SalesInvoicePostingDetailPage params={{ id: 'inv-1' }} />)
  await screen.findByText('The gross total differs from the sum of the line net totals and taxes.')
  expect(screen.queryByTestId('sales-invoice-post-button')).toBeNull()
})

it('posts after confirmation through the existing route and refreshes the status', async () => {
  serve([detail(), posted])
  confirmMock.mockResolvedValue(true)
  renderWithProviders(<SalesInvoicePostingDetailPage params={{ id: 'inv-1' }} />)
  const button = await screen.findByTestId('sales-invoice-post-button')
  fireEvent.change(screen.getByLabelText('Choose a revenue account'), { target: { value: 'acc-700' } })
  fireEvent.click(button)
  fireEvent.click(button)
  await waitFor(() => expect(screen.getByTestId('sales-invoice-entry-link').getAttribute('href')).toBe('/backend/ledger/journal-entries/je-1'))
  const posts = apiCallMock.mock.calls.filter(([, init]) => (init as { method?: string } | undefined)?.method === 'POST')
  expect(posts).toHaveLength(1)
  expect(posts[0][0]).toBe('/api/sales_invoices_gl_posting/postings/inv-1/post')
  expect(JSON.parse((posts[0][1] as { body: string }).body)).toEqual({ lineAccounts: [{ salesInvoiceLineId: 'line-1', accountId: 'acc-700' }] })
  expect(screen.getByTestId('sales-invoice-line-account').textContent).toContain('700')
  expect(screen.queryByTestId('sales-invoice-post-button')).toBeNull()
})

it('sends nothing when the confirmation is cancelled', async () => {
  serve([detail()])
  confirmMock.mockResolvedValue(false)
  renderWithProviders(<SalesInvoicePostingDetailPage params={{ id: 'inv-1' }} />)
  const button = await screen.findByTestId('sales-invoice-post-button')
  fireEvent.change(screen.getByLabelText('Choose a revenue account'), { target: { value: 'acc-700' } })
  fireEvent.click(button)
  await waitFor(() => expect(confirmMock).toHaveBeenCalled())
  expect(apiCallMock.mock.calls.some(([, init]) => (init as { method?: string } | undefined)?.method === 'POST')).toBe(false)
})

it('shows the revenue account of each posted line and links the entry only with ledger.entries.view', async () => {
  chromePayload = { grantedFeatures: ['sales_invoices_gl_posting.invoices.view'], currentOrganization: { id: 'org-a' } }
  serve([posted])
  renderWithProviders(<SalesInvoicePostingDetailPage params={{ id: 'inv-1' }} />)
  expect((await screen.findByTestId('sales-invoice-line-account')).textContent).toContain('700 Przychody ze sprzedaży')
  expect(screen.getByTestId('sales-invoice-posting-record')).toBeTruthy()
  expect(screen.queryByTestId('sales-invoice-entry-link')).toBeNull()
})

it('asks to choose one organization under "All organizations"', async () => {
  chromePayload = { grantedFeatures: POSTER, currentOrganization: null }
  renderWithProviders(<SalesInvoicePostingDetailPage params={{ id: 'inv-1' }} />)
  expect(await screen.findByTestId('sales-invoice-posting-organization-required')).toBeTruthy()
  expect(apiCallMock).not.toHaveBeenCalled()
})

it('shows not found for an invoice of another organization', async () => {
  apiCallMock.mockResolvedValue({ ok: false, status: 404, result: { code: 'INVOICE_NOT_FOUND' } })
  renderWithProviders(<SalesInvoicePostingDetailPage params={{ id: 'inv-1' }} />)
  expect(await screen.findByText('Sales invoice not found in this organization.')).toBeTruthy()
})

it('shows the customer with sales.orders.view, with a dash when the invoice has none', async () => {
  chromePayload = { grantedFeatures: [...POSTER, 'sales.orders.view'], currentOrganization: { id: 'org-a' } }
  serve([detail({ customer: { name: 'Acme Sp. z o.o.' } })])
  const first = renderWithProviders(<SalesInvoicePostingDetailPage params={{ id: 'inv-1' }} />)
  expect(await screen.findByText('Acme Sp. z o.o.')).toBeTruthy()
  expect(screen.getByText('Customer')).toBeTruthy()
  first.unmount()
  serve([detail()])
  renderWithProviders(<SalesInvoicePostingDetailPage params={{ id: 'inv-1' }} />)
  await screen.findByText('Sales invoice FS/2026/12/0001')
  expect(screen.getByText('Customer').nextElementSibling?.textContent).toBe('—')
})

it('hides the customer without sales.orders.view', async () => {
  serve([detail({ customer: { name: 'Acme Sp. z o.o.' } })])
  renderWithProviders(<SalesInvoicePostingDetailPage params={{ id: 'inv-1' }} />)
  await screen.findByText('Sales invoice FS/2026/12/0001')
  expect(screen.queryByText('Customer')).toBeNull()
  expect(screen.queryByText('Acme Sp. z o.o.')).toBeNull()
})
