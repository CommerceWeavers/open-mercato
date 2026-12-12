/**
 * @jest-environment jsdom
 */
import * as React from 'react'
import { act, fireEvent, screen } from '@testing-library/react'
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
const ACCOUNT = { id: '909b976e-4975-4062-8bfa-2a613882ec7a', number: '700-1', description: 'Przychody ze sprzedaży produktów' }
const ACCOUNT_LABEL = '700-1 — Przychody ze sprzedaży produktów'

const readyInvoice = {
  invoice: {
    id: 'inv-1',
    invoiceNumber: 'DEMO-FV-005',
    status: 'issued',
    issueDate: '2026-12-08T00:00:00.000Z',
    dueDate: null,
    currencyCode: 'PLN',
    grandTotalNetAmount: '10000.0000',
    taxTotalAmount: '2300.0000',
    grandTotalGrossAmount: '12300.0000',
  },
  lines: [
    {
      id: 'line-1', lineNumber: 1, kind: 'product', name: 'Licencja', description: null, quantity: '1', quantityUnit: null,
      totalNetAmount: '10000.0000', taxAmount: '2300.0000', totalGrossAmount: '12300.0000', postable: true, revenueAccount: null,
    },
  ],
  postingStatus: 'ready',
  posting: null,
  attentionReasons: [],
  operationDateRequired: false,
  defaultOperationDate: '2026-12-08',
  organization: { postingEnabled: true, accountsConfigured: true, baseCurrencyCode: 'PLN', blockers: [] as string[] },
}

function accountOptionsFor(url: string) {
  const query = new URL(url, 'http://localhost').searchParams.get('search') ?? ''
  const matches = query === '' || ACCOUNT.number.includes(query) || ACCOUNT.description.toLowerCase().includes(query.toLowerCase())
  return { items: matches ? [ACCOUNT] : [] }
}

beforeEach(() => {
  jest.useFakeTimers()
  apiCallMock.mockReset()
  confirmMock.mockReset()
  confirmMock.mockResolvedValue(true)
  chromePayload = { grantedFeatures: POSTER, currentOrganization: { id: 'org-a' } }
  apiCallMock.mockImplementation(async (url: string, init?: { method?: string }) => {
    if (init?.method === 'POST') return { ok: true, status: 200, result: { journalEntryId: 'je-1' } }
    if (url.startsWith('/api/sales_invoices_gl_posting/invoices/account-options')) {
      return { ok: true, status: 200, result: accountOptionsFor(url) }
    }
    if (url.startsWith('/api/sales_invoices_gl_posting/invoices/inv-1')) return { ok: true, status: 200, result: readyInvoice }
    return { ok: false, status: 404, result: null }
  })
})

afterEach(() => {
  act(() => {
    jest.runOnlyPendingTimers()
  })
  jest.useRealTimers()
})

async function flush(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms)
  })
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

it('posts the chosen account id when the field loses focus right after an account is picked', async () => {
  renderWithProviders(<SalesInvoicePostingDetailPage params={{ id: 'inv-1' }} />)
  await act(async () => {
    await jest.runOnlyPendingTimersAsync()
  })
  const input = screen.getByRole('combobox')
  act(() => {
    fireEvent.focus(input)
  })
  act(() => {
    fireEvent.change(input, { target: { value: '700-1' } })
  })
  await flush(250)
  const option = await screen.findByRole('option', { name: new RegExp(ACCOUNT.number) })
  act(() => {
    fireEvent.mouseDown(option)
    fireEvent.click(option)
  })
  act(() => {
    fireEvent.blur(input)
  })
  await flush(200)
  await flush(50)
  await flush(1000)
  const postButton = screen.getByTestId('sales-invoice-post-button')
  act(() => {
    fireEvent.click(postButton)
  })
  await flush(0)
  await flush(0)
  const postCall = apiCallMock.mock.calls.find(([, init]) => (init as { method?: string } | undefined)?.method === 'POST')
  expect(postCall).toBeDefined()
  const body = JSON.parse(String((postCall![1] as { body?: string }).body))
  expect(body.lineAccounts).toEqual([{ salesInvoiceLineId: 'line-1', accountId: ACCOUNT.id }])
  expect(body.lineAccounts[0].accountId).not.toBe(ACCOUNT_LABEL)
})
