import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Browser } from '@playwright/test';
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


type Scope = { tenantId: string; organizationId: string };

type Fixture = {
  scope: Scope;
  headers: Record<string, string>;
  customerName: string;
  orderIds: string[];
  withOrder: { id: string; number: string };
  withoutOrder: { id: string; number: string };
  deletedOrder: { id: string; number: string };
};

const VIEWER = ['sales_invoices_gl_posting.invoices.view'];
const VIEWER_WITH_ORDERS = ['sales_invoices_gl_posting.invoices.view', 'sales.orders.view'];

function scopedHeaders(scope: Scope): Record<string, string> {
  return {
    Cookie: [
      `om_selected_tenant=${encodeURIComponent(scope.tenantId)}`,
      `om_selected_org=${encodeURIComponent(scope.organizationId)}`,
    ].join('; '),
  };
}

async function createOrder(
  request: APIRequestContext,
  token: string,
  headers: Record<string, string>,
  currencyCode: string,
  customerName: string,
): Promise<string> {
  const response = await apiRequest(request, 'POST', '/api/sales/orders', {
    token,
    headers,
    data: {
      currencyCode,
      customerSnapshot: { customer: { displayName: customerName } },
      lines: [{ currencyCode, quantity: 1, name: 'QA TC-SIGP-009 line', unitPriceNet: 0, unitPriceGross: 0 }],
    },
  });
  const body = await readJsonSafe<{ id?: string; orderId?: string }>(response);
  expect(response.status(), `Failed to create order: ${response.status()} ${JSON.stringify(body)}`).toBe(201);
  return (body?.orderId ?? body?.id) as string;
}

async function createInvoice(
  request: APIRequestContext,
  token: string,
  headers: Record<string, string>,
  input: { currencyCode: string; invoiceNumber: string; orderId?: string },
): Promise<{ id: string; number: string }> {
  const response = await apiRequest(request, 'POST', '/api/sales/invoices', {
    token,
    headers,
    data: {
      ...(input.orderId ? { orderId: input.orderId } : {}),
      invoiceNumber: input.invoiceNumber,
      issueDate: '2026-12-01',
      currencyCode: input.currencyCode,
      lines: [
        {
          name: 'QA service',
          kind: 'service',
          quantity: 1,
          currencyCode: input.currencyCode,
          unitPriceNet: 100,
          unitPriceNetExact: '100.00',
          taxRate: 23,
          taxAmount: 23,
          taxAmountExact: '23.00',
          totalNetAmount: 100,
          totalNetAmountExact: '100.00',
          totalGrossAmount: 123,
          totalGrossAmountExact: '123.00',
        },
      ],
      subtotalNetAmountExact: '100.00',
      subtotalNetAmount: 100,
      taxTotalAmountExact: '23.00',
      taxTotalAmount: 23,
      grandTotalNetAmountExact: '100.00',
      grandTotalNetAmount: 100,
      grandTotalGrossAmountExact: '123.00',
      grandTotalGrossAmount: 123,
    },
  });
  const body = await readJsonSafe<{ invoiceId?: string }>(response);
  expect(response.status(), `Failed to create invoice: ${response.status()} ${JSON.stringify(body)}`).toBe(201);
  return { id: body?.invoiceId as string, number: input.invoiceNumber };
}

async function setUp(request: APIRequestContext, token: string, label: string): Promise<Fixture> {
  const stamp = randomUUID();
  const tenantResponse = await apiRequest(request, 'POST', '/api/directory/tenants', {
    token,
    data: { name: `QA TC-SIGP-009 ${label} Tenant ${stamp}` },
  });
  expect(tenantResponse.status()).toBe(201);
  const tenantId = (await readJsonSafe<{ id?: string }>(tenantResponse))?.id as string;
  const organizationId = await createOrganizationFixture(request, token, {
    name: `QA TC-SIGP-009 ${label} Organization ${stamp}`,
    tenantId,
  });
  const scope = { tenantId, organizationId };
  const headers = scopedHeaders(scope);
  const currencyCode = generateUniqueCurrencyCode();
  const currency = await apiRequest(request, 'POST', '/api/currencies/currencies', {
    token,
    headers,
    data: { ...scope, code: currencyCode, name: `QA TC-SIGP-009 ${currencyCode}`, symbol: null, isBase: true },
  });
  expect(currency.ok(), `currency ${currencyCode}: ${currency.status()}`).toBeTruthy();

  const customerName = `QA Customer ${stamp.slice(0, 8)}`;
  const orderId = await createOrder(request, token, headers, currencyCode, customerName);
  const goneOrderId = await createOrder(request, token, headers, currencyCode, `QA Gone ${stamp.slice(0, 8)}`);
  const withOrder = await createInvoice(request, token, headers, { currencyCode, invoiceNumber: `QA-009-A-${stamp.slice(0, 8)}`, orderId });
  const withoutOrder = await createInvoice(request, token, headers, { currencyCode, invoiceNumber: `QA-009-B-${stamp.slice(0, 8)}` });
  const deletedOrder = await createInvoice(request, token, headers, {
    currencyCode,
    invoiceNumber: `QA-009-C-${stamp.slice(0, 8)}`,
    orderId: goneOrderId,
  });
  await withClient((client) => client.query('update sales_orders set deleted_at = now() where id = $1', [goneOrderId]));

  return { scope, headers, customerName, orderIds: [orderId, goneOrderId], withOrder, withoutOrder, deletedOrder };
}

async function tearDown(request: APIRequestContext, token: string, fixture: Fixture | null, userIds: string[]) {
  for (const userId of userIds) await deleteUserIfExists(request, token, userId);
  if (!fixture) return;
  const { tenantId, organizationId } = fixture.scope;
  await withClient(async (client) => {
    await client.query('delete from sales_invoice_lines where tenant_id = $1', [tenantId]);
    await client.query('delete from sales_invoices where tenant_id = $1', [tenantId]);
    await client.query('delete from sales_order_lines where tenant_id = $1', [tenantId]);
    await client.query('delete from sales_orders where tenant_id = $1', [tenantId]);
  });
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
  const email = `qa-sigp-009-${stamp}@example.com`;
  const password = `Test-${stamp}!`;
  const id = await createUserFixture(request, token, { email, password, organizationId: scope.organizationId, roles: [] });
  const acl = await apiRequest(request, 'PUT', '/api/auth/users/acl', {
    token,
    data: { userId: id, tenantId: scope.tenantId, organizations: [scope.organizationId], features },
  });
  expect(acl.status(), `PUT /api/auth/users/acl: ${JSON.stringify(await readJsonSafe(acl))}`).toBe(200);
  return { id, email, password };
}

type ListBody = { items: Array<{ id: string; customer: { name: string } | null }> };

async function openAs(browser: Browser, baseURL: string | undefined, user: { email: string; password: string }, scope: Scope) {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await getAuthToken(page.request, user.email, user.password);
  const cookieUrl = new URL('/', baseURL).href;
  await context.addCookies([
    { name: 'om_selected_tenant', value: scope.tenantId, url: cookieUrl },
    { name: 'om_selected_org', value: scope.organizationId, url: cookieUrl },
  ]);
  await acknowledgeGlobalNotices(page);
  return { context, page };
}

test.describe('TC-SIGP-009: customer of a sales invoice on the posting screens', () => {
  test('the read routes name the customer only for a user with sales.orders.view', async ({ request }) => {
    const superadminToken = await getAuthToken(request, 'superadmin');
    let fixture: Fixture | null = null;
    const userIds: string[] = [];
    try {
      fixture = await setUp(request, superadminToken, 'API');
      const { scope, headers, customerName, withOrder, withoutOrder, deletedOrder } = fixture;
      const allowed = await createScopedUser(request, superadminToken, scope, VIEWER_WITH_ORDERS);
      const denied = await createScopedUser(request, superadminToken, scope, VIEWER);
      userIds.push(allowed.id, denied.id);
      const allowedToken = await getAuthToken(request, allowed.email, allowed.password);
      const deniedToken = await getAuthToken(request, denied.email, denied.password);

      const customers = async (token: string) => {
        const response = await apiRequest(request, 'GET', '/api/sales_invoices_gl_posting/invoices', { token, headers });
        const body = (await readJsonSafe<ListBody>(response)) as ListBody;
        expect(response.status(), JSON.stringify(body)).toBe(200);
        return new Map(body.items.map((item) => [item.id, item.customer]));
      };
      const seen = await customers(allowedToken);
      expect(seen.get(withOrder.id)).toEqual({ name: customerName });
      expect(seen.get(withoutOrder.id)).toBeNull();
      expect(seen.get(deletedOrder.id)).toBeNull();
      const hidden = await customers(deniedToken);
      expect([...hidden.values()]).toEqual([null, null, null]);

      const detail = async (token: string) => {
        const response = await apiRequest(request, 'GET', `/api/sales_invoices_gl_posting/invoices/${withOrder.id}`, { token, headers });
        expect(response.status()).toBe(200);
        return (await readJsonSafe<{ customer: { name: string } | null }>(response))?.customer;
      };
      expect(await detail(allowedToken)).toEqual({ name: customerName });
      expect(await detail(deniedToken)).toBeNull();
    } finally {
      await tearDown(request, superadminToken, fixture, userIds);
    }
  });

  test('the list and the detail show the customer to a user with sales.orders.view and hide it otherwise', async ({ browser, request, baseURL }) => {
    const superadminToken = await getAuthToken(request, 'superadmin');
    let fixture: Fixture | null = null;
    const userIds: string[] = [];
    try {
      fixture = await setUp(request, superadminToken, 'UI');
      const { scope, customerName, withOrder, withoutOrder } = fixture;
      const allowed = await createScopedUser(request, superadminToken, scope, VIEWER_WITH_ORDERS);
      const denied = await createScopedUser(request, superadminToken, scope, VIEWER);
      userIds.push(allowed.id, denied.id);

      const seeing = await openAs(browser, baseURL, allowed, scope);
      try {
        const page = seeing.page;
        await page.goto('/backend/sales_invoices_gl_posting/invoices');
        const main = page.getByRole('main');
        await expect(main.getByRole('columnheader', { name: 'Customer' })).toBeVisible();
        await expect(main.getByRole('row', { name: new RegExp(withOrder.number) })).toContainText(customerName);
        await expect(main.getByRole('row', { name: new RegExp(withoutOrder.number) })).toContainText('—');
        await main.getByRole('link', { name: withOrder.number }).click();
        await expect(main.getByRole('heading', { name: `Sales invoice ${withOrder.number}` })).toBeVisible();
        await expect(main.getByTestId('sales-invoice-document')).toContainText('Customer');
        await expect(main.getByTestId('sales-invoice-document')).toContainText(customerName);
      } finally {
        await seeing.context.close();
      }

      const blind = await openAs(browser, baseURL, denied, scope);
      try {
        const page = blind.page;
        await page.goto('/backend/sales_invoices_gl_posting/invoices');
        const main = page.getByRole('main');
        await expect(main.getByRole('link', { name: withOrder.number })).toBeVisible();
        await expect(main.getByRole('columnheader', { name: 'Customer' })).toHaveCount(0);
        await expect(main.getByText(customerName)).toHaveCount(0);
        await page.goto(`/backend/sales_invoices_gl_posting/invoices/${withOrder.id}`);
        await expect(main.getByRole('heading', { name: `Sales invoice ${withOrder.number}` })).toBeVisible();
        await expect(main.getByTestId('sales-invoice-document')).not.toContainText('Customer');
      } finally {
        await blind.context.close();
      }
    } finally {
      await tearDown(request, superadminToken, fixture, userIds);
    }
  });
});
