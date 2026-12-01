import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { apiRequest, getAuthToken } from '@open-mercato/core/helpers/integration/api'
import { acknowledgeGlobalNotices } from '@open-mercato/core/helpers/integration/auth'
import {
  createOrganizationFixture, createUserFixture, deleteOrganizationIfExists, deleteUserIfExists,
} from '@open-mercato/core/helpers/integration/authFixtures'
import { createFiscalPeriodFixture } from '@open-mercato/core/helpers/integration/ledgerFixtures'
import { createLedgerBrowserFixture } from './ledgerBrowserFixture'

test('the trial balance period picker lists the selected organization only', async ({ page, browser, request, baseURL }) => {
  test.setTimeout(120_000)
  const fixture = await createLedgerBrowserFixture(request, baseURL)
  const { scope, token } = fixture
  const tenantId = scope.tenantId
  const organizationA = scope.organizationId
  let organizationB: string | null = null
  let userId: string | null = null
  let unrestrictedUserId: string | null = null
  try {
    organizationB = await createOrganizationFixture(request, token, { tenantId, parentId: organizationA, name: `Ledger child organization ${randomUUID()}` })
    const headersFor = (organizationId: string) => ({ Cookie: `om_selected_tenant=${tenantId}; om_selected_org=${organizationId}` })
    await createFiscalPeriodFixture(request, token, { tenantId, organizationId: organizationA, startDate: '2025-01-01', endDate: '2025-01-31' }, { headers: headersFor(organizationA) })
    const marchA = await createFiscalPeriodFixture(request, token, { tenantId, organizationId: organizationA, startDate: '2025-03-01', endDate: '2025-03-31' }, { headers: headersFor(organizationA) })
    const lock = await apiRequest(request, 'POST', `/api/ledger/fiscal-periods/${marchA}/lock`, { token, headers: headersFor(organizationA), data: {} })
    expect(lock.status()).toBe(200)
    await createFiscalPeriodFixture(request, token, { tenantId, organizationId: organizationB, startDate: '2025-03-15', endDate: '2025-03-31' }, { headers: headersFor(organizationB) })

    const stamp = randomUUID()
    const email = `ledger-tb-two-orgs-${stamp}@example.com`
    const password = `Test-${stamp}!`
    userId = await createUserFixture(request, token, { email, password, organizationId: organizationA, roles: [] })
    const acl = await apiRequest(request, 'PUT', '/api/auth/users/acl', {
      token, data: { userId, tenantId, organizations: [organizationA, organizationB], features: ['ledger.reports.view', 'ledger.periods.view'] },
    })
    expect(acl.status()).toBe(200)
    await getAuthToken(page.request, email, password)
    await acknowledgeGlobalNotices(page)
    const cookieUrl = new URL('/', baseURL).href
    const select = async (target: Page, organization: string) => {
      await target.context().addCookies([
        { name: 'om_selected_tenant', value: tenantId, url: cookieUrl },
        { name: 'om_selected_org', value: organization, url: cookieUrl },
      ])
    }
    const reportCalls: string[] = []
    page.on('request', (req) => {
      if (req.url().includes('/api/ledger/reports/trial-balance')) reportCalls.push(req.url())
    })
    const main = page.getByRole('main')
    const picker = main.getByRole('combobox', { name: 'Period' })

    const periodsListed = page.waitForResponse((response) => response.url().includes('/api/ledger/fiscal-periods') && response.request().method() === 'GET')
    await select(page, organizationA)
    await page.goto('/backend/ledger/reports/trial-balance')
    const listed = (await (await periodsListed).json() as { items: Array<{ organizationId: string }> }).items
    expect(new Set(listed.map((period) => period.organizationId))).toEqual(new Set([organizationA, organizationB]))
    await expect(picker).toHaveText('March 2025')
    await picker.click()
    await expect(page.getByRole('option')).toHaveText(['March 2025', 'January 2025'])
    await page.keyboard.press('Escape')
    await expect.poll(() => reportCalls.length).toBeGreaterThan(0)
    expect(reportCalls.every((url) => url.includes(marchA))).toBe(true)

    await select(page, organizationB)
    await page.goto('/backend/ledger/reports/trial-balance')
    await expect(picker).toHaveText('March 15, 2025 – March 31, 2025')
    await picker.click()
    await expect(page.getByRole('option')).toHaveText(['March 15, 2025 – March 31, 2025'])
    await page.keyboard.press('Escape')

    await select(page, '__all__')
    await page.goto('/backend/ledger/reports/trial-balance')
    await expect(picker).toHaveText('March 2025')
    await picker.click()
    await expect(page.getByRole('option')).toHaveText(['March 2025', 'January 2025'])
    await page.keyboard.press('Escape')

    const unrestricted = await browser.newPage({ baseURL })
    try {
      const unrestrictedStamp = randomUUID()
      const unrestrictedEmail = `ledger-tb-all-orgs-${unrestrictedStamp}@example.com`
      const unrestrictedPassword = `Test-${unrestrictedStamp}!`
      unrestrictedUserId = await createUserFixture(request, token, { email: unrestrictedEmail, password: unrestrictedPassword, organizationId: organizationA, roles: [] })
      const unrestrictedAcl = await apiRequest(request, 'PUT', '/api/auth/users/acl', {
        token, data: { userId: unrestrictedUserId, tenantId, organizations: null, features: ['ledger.reports.view', 'ledger.periods.view'] },
      })
      expect(unrestrictedAcl.status()).toBe(200)
      await getAuthToken(unrestricted.request, unrestrictedEmail, unrestrictedPassword)
      await acknowledgeGlobalNotices(unrestricted)
      await select(unrestricted, '__all__')
      const unrestrictedReportCalls: string[] = []
      unrestricted.on('request', (req) => {
        if (req.url().includes('/api/ledger/reports/trial-balance')) unrestrictedReportCalls.push(req.url())
      })
      await unrestricted.goto('/backend/ledger/reports/trial-balance')
      const unrestrictedMain = unrestricted.getByRole('main')
      await expect(unrestrictedMain.getByTestId('trial-balance-problem-organization_required')).toBeVisible()
      await expect(unrestrictedMain.getByRole('combobox', { name: 'Period' })).toHaveCount(0)
      expect(unrestrictedReportCalls).toEqual([])
    } finally {
      await unrestricted.close()
    }
  } finally {
    if (unrestrictedUserId) await deleteUserIfExists(request, token, unrestrictedUserId)
    if (userId) await deleteUserIfExists(request, token, userId)
    if (organizationB) await deleteOrganizationIfExists(request, token, organizationB)
    await fixture.cleanup()
  }
})
