import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiRequest, getAuthToken } from '@open-mercato/core/helpers/integration/api';
import { acknowledgeGlobalNotices } from '@open-mercato/core/helpers/integration/auth';
import {
  createOrganizationFixture,
  createUserFixture,
  deleteOrganizationIfExists,
  deleteUserIfExists,
} from '@open-mercato/core/helpers/integration/authFixtures';
import { generateUniqueCurrencyCode } from '@open-mercato/core/helpers/integration/currenciesFixtures';
import { withClient } from '@open-mercato/core/helpers/integration/dbFixtures';
import { deleteGeneralEntityIfExists, readJsonSafe } from '@open-mercato/core/helpers/integration/generalFixtures';
import {
  createAccountFixture,
  createAccountTypeFixture,
  createFiscalPeriodFixture,
} from '@open-mercato/core/helpers/integration/ledgerFixtures';

const randomSlug = (prefix: string) => `${prefix}-${randomUUID().slice(0, 8)}`;

type Scope = { tenantId: string; organizationId: string };

function scopedHeaders(scope: Scope): Record<string, string> {
  return {
    Cookie: [
      `om_selected_tenant=${encodeURIComponent(scope.tenantId)}`,
      `om_selected_org=${encodeURIComponent(scope.organizationId)}`,
    ].join('; '),
  };
}

type Fixture = {
  scope: Scope;
  headers: Record<string, string>;
  accountTypeId: string;
  accountIds: string[];
  revenueAccount: { id: string; number: string };
  readyInvoice: { id: string; number: string; lineIds: string[] };
  postedInvoice: { id: string; number: string; lineIds: string[] };
  foreignInvoice: { id: string; number: string; lineIds: string[] };
};

async function createInvoice(
  request: APIRequestContext,
  token: string,
  headers: Record<string, string>,
  input: { currencyCode: string; issueDate: string; invoiceNumber: string },
): Promise<{ id: string; number: string; lineIds: string[] }> {
  const line = (name: string) => ({
    name,
    kind: 'service',
    quantity: 1,
    currencyCode: input.currencyCode,
    unitPriceNet: 1000,
    unitPriceNetExact: '1000.00',
    taxRate: 23,
    taxAmount: 230,
    taxAmountExact: '230.00',
    totalNetAmount: 1000,
    totalNetAmountExact: '1000.00',
    totalGrossAmount: 1230,
    totalGrossAmountExact: '1230.00',
  });
  const response = await apiRequest(request, 'POST', '/api/sales/invoices', {
    token,
    headers,
    data: {
      invoiceNumber: input.invoiceNumber,
      issueDate: input.issueDate,
      currencyCode: input.currencyCode,
      lines: [line('QA implementation'), line('QA support')],
      subtotalNetAmountExact: '2000.00',
      subtotalNetAmount: 2000,
      taxTotalAmountExact: '460.00',
      taxTotalAmount: 460,
      grandTotalNetAmountExact: '2000.00',
      grandTotalNetAmount: 2000,
      grandTotalGrossAmountExact: '2460.00',
      grandTotalGrossAmount: 2460,
    },
  });
  const body = await readJsonSafe<{ invoiceId?: string }>(response);
  expect(response.status(), `Failed to create invoice: ${response.status()} ${JSON.stringify(body)}`).toBe(201);
  const id = body?.invoiceId as string;
  const lineIds = await withClient(async (client) => {
    const result = await client.query<{ id: string }>(
      'select id from sales_invoice_lines where invoice_id = $1 order by line_number asc, id asc',
      [id],
    );
    return result.rows.map((row) => row.id);
  });
  return { id, number: input.invoiceNumber, lineIds };
}

async function setUp(request: APIRequestContext, token: string, label: string): Promise<Fixture> {
  const stamp = randomUUID();
  const tenantResponse = await apiRequest(request, 'POST', '/api/directory/tenants', {
    token,
    data: { name: `QA TC-SIGP-005 ${label} Tenant ${stamp}` },
  });
  expect(tenantResponse.status()).toBe(201);
  const tenantId = (await readJsonSafe<{ id?: string }>(tenantResponse))?.id as string;
  const organizationId = await createOrganizationFixture(request, token, {
    name: `QA TC-SIGP-005 ${label} Organization ${stamp}`,
    tenantId,
  });
  const scope = { tenantId, organizationId };
  const headers = scopedHeaders(scope);

  const currency = async (isBase: boolean) => {
    const code = generateUniqueCurrencyCode();
    const response = await apiRequest(request, 'POST', '/api/currencies/currencies', {
      token,
      headers,
      data: { ...scope, code, name: `QA TC-SIGP-005 ${code}`, symbol: null, isBase },
    });
    expect(response.ok(), `currency ${code}: ${response.status()}`).toBeTruthy();
    return code;
  };
  const baseCode = await currency(true);
  const foreignCode = await currency(false);
  await createFiscalPeriodFixture(request, token, { ...scope, startDate: '2026-12-01', endDate: '2026-12-31' }, { headers });
  const accountTypeId = await createAccountTypeFixture(
    request,
    token,
    { ...scope, number: randomSlug('qa-sigp-005-type'), name: 'QA Type', normalBalance: 'DEBIT' },
    { headers },
  );
  const accountIds: string[] = [];
  const numbers: string[] = [];
  for (const name of ['receivable', 'vat', 'revenue']) {
    const number = randomSlug(`qa-sigp-005-${name}`);
    numbers.push(number);
    accountIds.push(await createAccountFixture(request, token, { ...scope, number, accountTypeId }, { headers }));
  }
  const [receivableId, vatId, revenueId] = accountIds;
  const settings = await apiRequest(request, 'PUT', '/api/sales_invoices_gl_posting/settings', {
    token,
    headers,
    data: { receivableAccountId: receivableId, vatOutputAccountId: vatId, roundingAccountId: null, postingEnabled: true, updatedAt: null },
  });
  expect(settings.status(), `PUT settings: ${JSON.stringify(await readJsonSafe(settings))}`).toBe(200);

  const readyInvoice = await createInvoice(request, token, headers, {
    currencyCode: baseCode,
    issueDate: '2026-12-03T00:00:00.000Z',
    invoiceNumber: `FS/2026/12/${stamp.slice(0, 6)}-A`,
  });
  const postedInvoice = await createInvoice(request, token, headers, {
    currencyCode: baseCode,
    issueDate: '2026-12-02T00:00:00.000Z',
    invoiceNumber: `FS/2026/12/${stamp.slice(0, 6)}-B`,
  });
  const foreignInvoice = await createInvoice(request, token, headers, {
    currencyCode: foreignCode,
    issueDate: '2026-12-01T00:00:00.000Z',
    invoiceNumber: `FS/2026/12/${stamp.slice(0, 6)}-C`,
  });
  const post = await apiRequest(request, 'POST', `/api/sales_invoices_gl_posting/postings/${postedInvoice.id}/post`, {
    token,
    headers,
    data: { lineAccounts: postedInvoice.lineIds.map((salesInvoiceLineId) => ({ salesInvoiceLineId, accountId: revenueId })) },
  });
  expect(post.status(), `post: ${JSON.stringify(await readJsonSafe(post))}`).toBe(200);

  return {
    scope,
    headers,
    accountTypeId,
    accountIds,
    revenueAccount: { id: revenueId, number: numbers[2] },
    readyInvoice,
    postedInvoice,
    foreignInvoice,
  };
}

async function tearDown(request: APIRequestContext, token: string, fixture: Fixture | null, userIds: string[]) {
  for (const userId of userIds) await deleteUserIfExists(request, token, userId);
  if (!fixture) return;
  const { tenantId, organizationId } = fixture.scope;
  await withClient(async (client) => {
    await client.query('delete from sales_invoice_line_revenue_accounts where tenant_id = $1', [tenantId]);
    await client.query('delete from sales_invoice_gl_postings where tenant_id = $1', [tenantId]);
    await client.query('delete from sales_invoice_lines where tenant_id = $1', [tenantId]);
    await client.query('delete from sales_invoices where tenant_id = $1', [tenantId]);
    await client.query('delete from module_configs where module_id = $1 and tenant_id = $2', ['sales_invoices_gl_posting', tenantId]);
  });
  for (const accountId of fixture.accountIds) {
    await deleteGeneralEntityIfExists(request, token, '/api/ledger/accounts', accountId, { headers: fixture.headers });
  }
  await deleteGeneralEntityIfExists(request, token, '/api/ledger/account-types', fixture.accountTypeId, { headers: fixture.headers });
  await deleteOrganizationIfExists(request, token, organizationId);
  await deleteGeneralEntityIfExists(request, token, '/api/directory/tenants', tenantId);
}

async function createScopedUser(
  request: APIRequestContext,
  token: string,
  scope: Scope,
  features: string[],
): Promise<{ id: string; email: string; password: string }> {
  const stamp = randomUUID();
  const email = `qa-sigp-005-${stamp}@example.com`;
  const password = `Test-${stamp}!`;
  const id = await createUserFixture(request, token, { email, password, organizationId: scope.organizationId, roles: [] });
  const acl = await apiRequest(request, 'PUT', '/api/auth/users/acl', {
    token,
    data: { userId: id, tenantId: scope.tenantId, organizations: [scope.organizationId], features },
  });
  expect(acl.status(), `PUT /api/auth/users/acl: ${JSON.stringify(await readJsonSafe(acl))}`).toBe(200);
  return { id, email, password };
}

const POSTER_FEATURES = [
  'sales_invoices_gl_posting.invoices.view',
  'sales_invoices_gl_posting.invoices.post',
  'ledger.accounts.view',
  'ledger.entries.view',
];

type ListBody = {
  items: Array<{ id: string; postingStatus: string; attentionReasons: string[]; posting: { journalEntryId: string } | null }>;
  total: number;
  organization: { postingEnabled: boolean; blockers: string[] };
};

test.describe('TC-SIGP-005: sales invoice posting screens', () => {
  test('read routes return real invoices with statuses and refuse callers without the features', async ({ request }) => {
    const superadminToken = await getAuthToken(request, 'superadmin');
    let fixture: Fixture | null = null;
    const userIds: string[] = [];
    try {
      fixture = await setUp(request, superadminToken, 'API');
      const { headers, readyInvoice, postedInvoice, foreignInvoice } = fixture;
      const list = async (query: string, token = superadminToken) =>
        apiRequest(request, 'GET', `/api/sales_invoices_gl_posting/invoices${query}`, { token, headers });

      const all = await list('');
      const allBody = (await readJsonSafe<ListBody>(all)) as ListBody;
      expect(all.status(), JSON.stringify(allBody)).toBe(200);
      expect(allBody.items.map((item) => item.id)).toEqual([readyInvoice.id, postedInvoice.id, foreignInvoice.id]);
      const byId = new Map(allBody.items.map((item) => [item.id, item]));
      expect(byId.get(readyInvoice.id)).toMatchObject({ postingStatus: 'ready', attentionReasons: [], posting: null });
      expect(byId.get(postedInvoice.id)?.postingStatus).toBe('posted');
      expect(byId.get(postedInvoice.id)?.posting?.journalEntryId).toBeTruthy();
      expect(byId.get(foreignInvoice.id)).toMatchObject({ postingStatus: 'attention', attentionReasons: ['EXCHANGE_RATE_MISSING'] });
      expect(allBody.organization).toMatchObject({ postingEnabled: true, blockers: [] });

      const ids = async (query: string) => ((await readJsonSafe<ListBody>(await list(query))) as ListBody).items.map((item) => item.id);
      expect(await ids('?status=posted')).toEqual([postedInvoice.id]);
      expect(await ids('?status=unposted')).toEqual([readyInvoice.id, foreignInvoice.id]);
      expect(await ids('?status=attention')).toEqual([foreignInvoice.id]);
      expect(await ids('?sortDir=asc')).toEqual([foreignInvoice.id, postedInvoice.id, readyInvoice.id]);
      expect(await ids('?pageSize=1&page=2')).toEqual([postedInvoice.id]);
      expect((await list('?pageSize=101')).status()).toBe(400);

      const detail = await apiRequest(request, 'GET', `/api/sales_invoices_gl_posting/invoices/${postedInvoice.id}`, { token: superadminToken, headers });
      const detailBody = await readJsonSafe<{ lines: Array<{ id: string; postable: boolean; revenueAccount: { id: string } | null }> }>(detail);
      expect(detail.status()).toBe(200);
      expect(detailBody?.lines.map((line) => line.id)).toEqual(postedInvoice.lineIds);
      expect(detailBody?.lines.every((line) => line.postable && line.revenueAccount?.id === fixture?.revenueAccount.id)).toBe(true);
      const missing = await apiRequest(request, 'GET', `/api/sales_invoices_gl_posting/invoices/${randomUUID()}`, { token: superadminToken, headers });
      expect(missing.status()).toBe(404);

      const options = await apiRequest(request, 'GET', `/api/sales_invoices_gl_posting/invoices/account-options?search=${encodeURIComponent(fixture.revenueAccount.number)}`, {
        token: superadminToken,
        headers,
      });
      expect(options.status()).toBe(200);
      expect((await readJsonSafe<{ items: Array<{ id: string }> }>(options))?.items.map((item) => item.id)).toEqual([fixture.revenueAccount.id]);

      const noView = await createScopedUser(request, superadminToken, fixture.scope, ['sales_invoices_gl_posting.invoices.post', 'ledger.accounts.view']);
      userIds.push(noView.id);
      const noViewToken = await getAuthToken(request, noView.email, noView.password);
      expect((await list('', noViewToken)).status()).toBe(403);
      expect(
        (await apiRequest(request, 'GET', `/api/sales_invoices_gl_posting/invoices/${readyInvoice.id}`, { token: noViewToken, headers })).status(),
      ).toBe(403);

      const viewOnly = await createScopedUser(request, superadminToken, fixture.scope, ['sales_invoices_gl_posting.invoices.view']);
      userIds.push(viewOnly.id);
      const viewOnlyToken = await getAuthToken(request, viewOnly.email, viewOnly.password);
      expect((await list('', viewOnlyToken)).status()).toBe(200);
      expect(
        (await apiRequest(request, 'GET', '/api/sales_invoices_gl_posting/invoices/account-options', { token: viewOnlyToken, headers })).status(),
      ).toBe(403);
    } finally {
      await tearDown(request, superadminToken, fixture, userIds);
    }
  });

  test('a poster chooses revenue accounts and posts an invoice from the detail screen', async ({ page, request, baseURL }) => {
    const superadminToken = await getAuthToken(request, 'superadmin');
    let fixture: Fixture | null = null;
    const userIds: string[] = [];
    try {
      fixture = await setUp(request, superadminToken, 'UI');
      const { scope, readyInvoice, revenueAccount } = fixture;
      const poster = await createScopedUser(request, superadminToken, scope, POSTER_FEATURES);
      userIds.push(poster.id);
      await getAuthToken(page.request, poster.email, poster.password);
      const cookieUrl = new URL('/', baseURL).href;
      await page.context().addCookies([
        { name: 'om_selected_tenant', value: scope.tenantId, url: cookieUrl },
        { name: 'om_selected_org', value: scope.organizationId, url: cookieUrl },
      ]);
      await acknowledgeGlobalNotices(page);

      await page.goto('/backend/sales_invoices_gl_posting/invoices');
      const main = page.getByRole('main');
      await expect(main.getByRole('link', { name: readyInvoice.number })).toBeVisible();
      await expect(main.getByText('Needs attention').first()).toBeVisible();

      await main.getByRole('link', { name: readyInvoice.number }).click();
      await expect(main.getByRole('heading', { name: `Sales invoice ${readyInvoice.number}` })).toBeVisible();
      const postButton = main.getByTestId('sales-invoice-post-button');
      await expect(postButton).toBeDisabled();
      const pickers = main.getByRole('combobox');
      await expect(pickers).toHaveCount(2);
      for (let index = 0; index < 2; index += 1) {
        await pickers.nth(index).fill(revenueAccount.number);
        await page.getByRole('option').filter({ hasText: revenueAccount.number }).first().click();
      }
      await expect(postButton).toBeEnabled();
      await postButton.click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Post', exact: true }).click();

      const entryLink = main.getByTestId('sales-invoice-entry-link');
      await expect(entryLink).toBeVisible();
      await expect(main.getByText('Posted').first()).toBeVisible();
      await expect(postButton).toHaveCount(0);
      await expect(main.getByTestId('sales-invoice-line-account')).toHaveCount(2);

      await entryLink.click();
      await expect(page).toHaveURL(/\/backend\/ledger\/journal-entries\//);
      await expect(page.getByTestId('journal-entry-totals')).toContainText('Balanced');

      const viewer = await createScopedUser(request, superadminToken, scope, ['sales_invoices_gl_posting.invoices.view']);
      userIds.push(viewer.id);
      await page.context().clearCookies();
      await getAuthToken(page.request, viewer.email, viewer.password);
      await page.context().addCookies([
        { name: 'om_selected_tenant', value: scope.tenantId, url: cookieUrl },
        { name: 'om_selected_org', value: scope.organizationId, url: cookieUrl },
      ]);
      await page.goto(`/backend/sales_invoices_gl_posting/invoices/${fixture.foreignInvoice.id}`);
      await expect(main.getByRole('heading', { name: `Sales invoice ${fixture.foreignInvoice.number}` })).toBeVisible();
      await expect(main.getByTestId('sales-invoice-post-button')).toHaveCount(0);
    } finally {
      await tearDown(request, superadminToken, fixture, userIds);
    }
  });
});
