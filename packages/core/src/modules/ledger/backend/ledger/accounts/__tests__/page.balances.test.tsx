/**
 * @jest-environment jsdom
 */
import * as React from 'react'
import { act, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@open-mercato/shared/lib/testing/renderWithProviders'

const apiCallMock = jest.fn()
type TableProps = {
  columns: Array<{ id?: string }>
  data: Array<{ id?: string; balance?: unknown; subRows?: Array<{ balance?: unknown }> }>
  expanded?: unknown
  onExpandedChange?: (updater: unknown) => void
}
const tableProps: TableProps[] = []

jest.mock('@open-mercato/ui/backend/utils/apiCall', () => ({
  apiCall: (...args: unknown[]) => apiCallMock(...args),
  withScopedApiRequestHeaders: (_headers: unknown, run: () => unknown) => run(),
}))
jest.mock('@open-mercato/ui/backend/injection/useGuardedMutation', () => ({
  useGuardedMutation: () => ({ runMutation: jest.fn(), retryLastMutation: jest.fn() }),
}))
jest.mock('@open-mercato/ui/backend/FlashMessages', () => ({ flash: jest.fn() }))
let grantedFeatures = ['ledger.accounts.view', 'ledger.reports.view']
jest.mock('@open-mercato/ui/backend/BackendChromeProvider', () => ({
  useBackendChrome: () => ({ payload: { grantedFeatures } }),
}))
jest.mock('@open-mercato/ui/backend/Page', () => ({
  Page: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PageBody: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PageHeader: () => null,
}))
jest.mock('@open-mercato/ui/backend/DataTable', () => ({
  DataTable: (props: TableProps) => {
    tableProps.push(props)
    return null
  },
}))

import LedgerAccountsPage from '../page'

const page = (items: unknown[]) => ({ ok: true, status: 200, result: { items, total: items.length, page: 1, totalPages: 1 } })

function mockChart(balance: (accountId: string) => { ok: boolean; status: number; result: unknown }) {
  apiCallMock.mockImplementation(async (url: string) => {
    if (url.startsWith('/api/ledger/accounts?')) {
      return page([
        { id: 'a1', number: '101-1', accountTypeId: 't1', description: 'Kasa', organizationId: 'o', tenantId: 't', updatedAt: null },
        { id: 'a2', number: '101-2', accountTypeId: 't1', description: 'Bank', organizationId: 'o', tenantId: 't', updatedAt: null },
      ])
    }
    if (url.startsWith('/api/ledger/account-types?')) return page([{ id: 't1', number: '101', name: 'Środki', normalBalance: 'DEBIT', accountGroupId: null }])
    if (url.startsWith('/api/ledger/account-groups?')) return page([])
    const match = /\/api\/ledger\/accounts\/([^/]+)\/balance/.exec(url)
    if (match) return balance(match[1])
    if (url.startsWith('/api/currencies/currencies')) return page([{ id: 'pln', code: 'PLN' }])
    return { ok: false, status: 404, result: null }
  })
}

const lastTable = () => tableProps[tableProps.length - 1]

beforeEach(() => {
  apiCallMock.mockReset()
  tableProps.length = 0
  grantedFeatures = ['ledger.accounts.view', 'ledger.reports.view']
})

it('shows the balance column and exact group sums when reports are activated', async () => {
  mockChart((id) => ({ ok: true, status: 200, result: { accountId: id, asOf: '2026-11-30', balance: id === 'a1' ? '10.5000' : '0.2500', currencyId: 'pln' } }))
  renderWithProviders(<LedgerAccountsPage />)
  await waitFor(() => expect(lastTable().data[0]?.balance).toBe('10.7500'))
  expect(lastTable().columns.map((column) => column.id)).toContain('balance')
  expect(lastTable().data[0].subRows?.map((row) => row.balance)).toEqual(['10.5000', '0.2500'])
  expect(lastTable().expanded).toEqual({ 'type:t1': true })
  await waitFor(() => expect(apiCallMock).toHaveBeenCalledWith('/api/currencies/currencies?id=pln'))
})

it('hides the balance column on 503 reporting_not_activated and stops asking', async () => {
  mockChart(() => ({ ok: false, status: 503, result: { error: 'reporting_not_activated', message: 'not enabled' } }))
  renderWithProviders(<LedgerAccountsPage />)
  await waitFor(() => expect(lastTable().columns.map((column) => column.id)).not.toContain('balance'))
  expect(lastTable().columns.map((column) => column.id)).toEqual(['account', 'accountType', 'normalBalance', 'status', 'edit'])
  const balanceCalls = apiCallMock.mock.calls.filter(([url]) => String(url).includes('/balance'))
  expect(balanceCalls.length).toBeLessThanOrEqual(2)
})

it('shows "unavailable" for an account whose balance cannot be read, without a partial group sum', async () => {
  mockChart((id) => (id === 'a1'
    ? { ok: true, status: 200, result: { accountId: id, asOf: '2026-11-30', balance: '1.0000', currencyId: 'pln' } }
    : { ok: false, status: 422, result: { error: 'accounting_policy_unavailable' } }))
  renderWithProviders(<LedgerAccountsPage />)
  await waitFor(() => expect(lastTable().data[0]?.subRows?.map((row) => row.balance)).toEqual(['1.0000', null]))
  expect(lastTable().data[0].balance).toBeNull()
  expect(lastTable().columns.map((column) => column.id)).toContain('balance')
})

it('keeps groups expanded through TanStack resets and remembers groups the user collapsed', async () => {
  mockChart((id) => ({ ok: true, status: 200, result: { accountId: id, asOf: '2026-11-30', balance: '1.0000', currencyId: 'pln' } }))
  renderWithProviders(<LedgerAccountsPage />)
  await waitFor(() => expect(lastTable().expanded).toEqual({ 'type:t1': true }))
  act(() => lastTable().onExpandedChange?.({}))
  expect(lastTable().expanded).toEqual({ 'type:t1': true })
  act(() => lastTable().onExpandedChange?.({ 'type:t1': false }))
  await waitFor(() => expect(lastTable().expanded).toEqual({ 'type:t1': false }))
})

it('sends no balance request and hides the column without ledger.reports.view', async () => {
  grantedFeatures = ['ledger.accounts.view', 'ledger.accounts.manage']
  mockChart(() => ({ ok: true, status: 200, result: { balance: '1.0000', currencyId: 'pln' } }))
  renderWithProviders(<LedgerAccountsPage />)
  await waitFor(() => expect(lastTable().data.length).toBe(1))
  expect(lastTable().columns.map((column) => column.id)).not.toContain('balance')
  expect(apiCallMock.mock.calls.filter(([url]) => String(url).includes('/balance'))).toHaveLength(0)
})
