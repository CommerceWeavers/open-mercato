import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { apiRequest, getAuthToken } from '@open-mercato/core/helpers/integration/api'
import { acknowledgeGlobalNotices } from '@open-mercato/core/helpers/integration/auth'
import {
  createOrganizationFixture, createUserFixture, deleteOrganizationIfExists, deleteUserIfExists,
} from '@open-mercato/core/helpers/integration/authFixtures'
import {
  createAccountFixture, createAccountTypeFixture, createFiscalPeriodFixture, seedJournalEntryInDb,
} from '@open-mercato/core/helpers/integration/ledgerFixtures'
import { createLedgerBrowserFixture } from './ledgerBrowserFixture'

test('the entry detail shows the period of the entry organization only', async ({ page, request, baseURL }) => {
  test.setTimeout(120_000)
  const fixture = await createLedgerBrowserFixture(request, baseURL)
  const { scope, token } = fixture
  const tenantId = scope.tenantId
  const organizationA = scope.organizationId
  let organizationB: string | null = null
  let userId: string | null = null
  try {
    organizationB = await createOrganizationFixture(request, token, { tenantId, parentId: organizationA, name: `Ledger child organization ${randomUUID()}` })
    const headersFor = (organizationId: string) => ({ Cookie: `om_selected_tenant=${tenantId}; om_selected_org=${organizationId}` })
    const headersA = headersFor(organizationA)
    const headersB = headersFor(organizationB)

    const lockedA = await createFiscalPeriodFixture(request, token, { tenantId, organizationId: organizationA, startDate: '2025-03-01', endDate: '2025-03-31' }, { headers: headersA })
    const lock = await apiRequest(request, 'POST', `/api/ledger/fiscal-periods/${lockedA}/lock`, { token, headers: headersA, data: {} })
    expect(lock.status()).toBe(200)
    await createFiscalPeriodFixture(request, token, { tenantId, organizationId: organizationB, startDate: '2025-03-15', endDate: '2025-03-31' }, { headers: headersB })

    const typeB = await createAccountTypeFixture(request, token, { tenantId, organizationId: organizationB, number: '402', name: 'QA services', normalBalance: 'DEBIT' }, { headers: headersB })
    const debitB = await createAccountFixture(request, token, { tenantId, organizationId: organizationB, number: '402-1', accountTypeId: typeB, description: 'QA services B' }, { headers: headersB })
    const creditB = await createAccountFixture(request, token, { tenantId, organizationId: organizationB, number: '402-2', accountTypeId: typeB, description: 'QA settlements B' }, { headers: headersB })
    const entryId = await seedJournalEntryInDb({
      tenantId, organizationId: organizationB, currencyId: randomUUID(), operationDate: '2025-03-20', sequenceNumber: 1,
      description: 'QA entry of organization B',
      lines: [
        { accountId: debitB, debit: '10.0000', credit: '0' },
        { accountId: creditB, debit: '0', credit: '10.0000' },
      ],
    })

    const stamp = randomUUID()
    const email = `ledger-two-orgs-${stamp}@example.com`
    const password = `Test-${stamp}!`
    userId = await createUserFixture(request, token, { email, password, organizationId: organizationA, roles: [] })
    const acl = await apiRequest(request, 'PUT', '/api/auth/users/acl', {
      token, data: { userId, tenantId, organizations: [organizationA, organizationB], features: ['ledger.entries.view', 'ledger.periods.view'] },
    })
    expect(acl.status()).toBe(200)
    await getAuthToken(page.request, email, password)
    await acknowledgeGlobalNotices(page)
    const cookieUrl = new URL('/', baseURL).href
    await page.context().addCookies([
      { name: 'om_selected_tenant', value: tenantId, url: cookieUrl },
      { name: 'om_selected_org', value: organizationA, url: cookieUrl },
    ])

    const periods = page.waitForResponse((response) => response.url().includes('/api/ledger/fiscal-periods') && response.request().method() === 'GET')
    await page.goto(`/backend/ledger/journal-entries/${entryId}`)
    const main = page.getByRole('main')
    await expect(main.getByRole('heading', { name: 'Journal entry #1' })).toBeVisible()
    const listed = (await (await periods).json() as { items: Array<{ id: string; organizationId: string }> }).items
    expect(listed.map((period) => period.organizationId).sort()).toEqual([organizationA, organizationB].sort())
    expect(listed[0].id).toBe(lockedA)
    await expect(main.getByText('Period open', { exact: true })).toBeVisible()
    await expect(main.getByText('Period locked', { exact: true })).toHaveCount(0)

    const typeA = await createAccountTypeFixture(request, token, { tenantId, organizationId: organizationA, number: '401', name: 'QA services A', normalBalance: 'DEBIT' }, { headers: headersA })
    const debitA = await createAccountFixture(request, token, { tenantId, organizationId: organizationA, number: '401-1', accountTypeId: typeA, description: 'QA services A' }, { headers: headersA })
    const creditA = await createAccountFixture(request, token, { tenantId, organizationId: organizationA, number: '401-2', accountTypeId: typeA, description: 'QA settlements A' }, { headers: headersA })
    await seedJournalEntryInDb({
      tenantId, organizationId: organizationA, currencyId: randomUUID(), operationDate: '2025-03-10', sequenceNumber: 1,
      description: 'QA entry of organization A',
      lines: [
        { accountId: debitA, debit: '20.0000', credit: '0' },
        { accountId: creditA, debit: '0', credit: '20.0000' },
      ],
    })
    await page.goto('/backend/ledger/journal-entries')
    await expect(main.getByRole('row', { name: /QA entry of organization A/ })).toBeVisible()
    await expect(main.getByRole('row', { name: /QA entry of organization B/ })).toHaveCount(0)
  } finally {
    if (userId) await deleteUserIfExists(request, token, userId)
    if (organizationB) await deleteOrganizationIfExists(request, token, organizationB)
    await fixture.cleanup()
  }
})
