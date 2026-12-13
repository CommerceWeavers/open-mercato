/** @jest-environment node */

import { asValue, createContainer, InjectionMode } from 'awilix'
import { commandRegistry } from '@open-mercato/shared/lib/commands/registry'
import type { CommandRuntimeContext } from '@open-mercato/shared/lib/commands/types'

jest.mock('@open-mercato/shared/lib/i18n/server', () => ({
  resolveTranslations: async () => ({
    translate: (_key: string, fallback?: string) => fallback ?? _key,
  }),
}))

jest.mock('@open-mercato/shared/lib/crud/cache', () => ({
  invalidateCrudCache: jest.fn(),
}))

jest.mock('@open-mercato/shared/lib/commands/helpers', () => ({
  ...jest.requireActual('@open-mercato/shared/lib/commands/helpers'),
  emitCrudSideEffects: jest.fn().mockResolvedValue(undefined),
}))

jest.mock('@open-mercato/shared/lib/encryption/find', () => ({
  findWithDecryption: jest.fn(async () => []),
  findOneWithDecryption: jest.fn(async (_em: unknown, _entity: unknown, where: { id?: string }) =>
    where?.id ? { id: where.id } : null,
  ),
}))

jest.mock('@open-mercato/shared/lib/commands/flush', () => ({
  withAtomicFlush: async (_em: unknown, phases: Array<() => unknown>) => {
    for (const phase of phases) await phase()
  },
}))

const ORG_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const TENANT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const ORDER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'

function buildCtx() {
  const created: Array<{ entity: string; data: Record<string, unknown> }> = []
  const references: Array<{ entity: string; id: string }> = []
  const em: Record<string, unknown> = {
    create: jest.fn((entity: { name?: string }, data: Record<string, unknown>) => {
      created.push({ entity: entity?.name ?? '', data })
      return { ...data }
    }),
    getReference: jest.fn((entity: { name?: string }, id: string) => {
      references.push({ entity: entity?.name ?? '', id })
      return { id }
    }),
    persist: jest.fn(),
    flush: jest.fn(async () => undefined),
    findOne: jest.fn(async () => null),
    find: jest.fn(async () => []),
  }
  em.fork = jest.fn(() => em)
  const container = createContainer({ injectionMode: InjectionMode.PROXY })
  container.register({
    em: asValue(em),
    dataEngine: asValue({ markOrmEntityChange: jest.fn() }),
    salesDocumentNumberGenerator: asValue({ generate: jest.fn(async () => ({ number: 'INV-1' })) }),
  })
  const ctx: CommandRuntimeContext = {
    container,
    auth: { sub: 'user-1', tenantId: TENANT_ID, orgId: ORG_ID } as CommandRuntimeContext['auth'],
    organizationScope: null,
    selectedOrganizationId: ORG_ID,
    organizationIds: [ORG_ID],
  }
  return { ctx, created, references }
}

const line = { name: 'Consulting', quantity: 1, currencyCode: 'USD', unitPriceNet: 10, unitPriceGross: 10 }

describe('sales.invoices.create links the invoice to its order', () => {
  beforeAll(async () => {
    commandRegistry.clear?.()
    await import('../documents')
  })

  it('passes the order as a relation reference, not as an unmapped orderId', async () => {
    const handler = commandRegistry.get('sales.invoices.create')
    expect(handler).toBeTruthy()
    const { ctx, created, references } = buildCtx()

    await handler!.execute(
      { organizationId: ORG_ID, tenantId: TENANT_ID, currencyCode: 'USD', orderId: ORDER_ID, lines: [line] },
      ctx,
    )

    const invoice = created.find((entry) => entry.entity === 'SalesInvoice')?.data
    expect(invoice).toBeDefined()
    expect(invoice).not.toHaveProperty('orderId')
    expect(invoice?.order).toEqual({ id: ORDER_ID })
    expect(references).toContainEqual({ entity: 'SalesOrder', id: ORDER_ID })
  })

  it('stores no order for an invoice created without one', async () => {
    const handler = commandRegistry.get('sales.invoices.create')
    const { ctx, created } = buildCtx()

    await handler!.execute({ organizationId: ORG_ID, tenantId: TENANT_ID, currencyCode: 'USD', lines: [line] }, ctx)

    const invoice = created.find((entry) => entry.entity === 'SalesInvoice')?.data
    expect(invoice?.order).toBeNull()
  })
})

describe('invoice undo restores the order relation', () => {
  beforeAll(async () => {
    await import('../documents')
  })

  function invoiceSnapshot(orderId: string | null) {
    return {
      invoice: {
        id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        organizationId: ORG_ID,
        tenantId: TENANT_ID,
        invoiceNumber: 'INV-1',
        orderId,
        statusEntryId: null,
        status: null,
        issueDate: null,
        dueDate: null,
        currencyCode: 'USD',
        subtotalNetAmount: '10',
        subtotalGrossAmount: '10',
        discountTotalAmount: '0',
        taxTotalAmount: '0',
        grandTotalNetAmount: '10',
        grandTotalGrossAmount: '10',
        paidTotalAmount: '0',
        outstandingAmount: '10',
        metadata: null,
        customFieldSetId: null,
      },
      lines: [],
    }
  }

  function undoArgs(ctx: CommandRuntimeContext, orderId: string | null) {
    return { input: {}, logEntry: { commandPayload: { undo: { before: invoiceSnapshot(orderId) } } }, ctx }
  }

  it.each([
    [ORDER_ID, { id: ORDER_ID }],
    [null, null],
  ])('undo of sales.invoices.delete restores order %s', async (orderId, expected) => {
    const undo = commandRegistry.get('sales.invoices.delete')?.undo
    expect(undo).toBeTruthy()
    const { ctx, created } = buildCtx()

    await undo!(undoArgs(ctx, orderId) as Parameters<NonNullable<typeof undo>>[0])

    const restored = created.find((entry) => entry.entity === 'SalesInvoice')?.data
    expect(restored).toBeDefined()
    expect(restored).not.toHaveProperty('orderId')
    expect(restored?.order).toEqual(expected)
  })

  it('undo of sales.invoices.update puts the order of the snapshot back on the invoice', async () => {
    const undo = commandRegistry.get('sales.invoices.update')?.undo
    expect(undo).toBeTruthy()
    const { ctx } = buildCtx()
    const invoice: Record<string, unknown> = { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', organizationId: ORG_ID, tenantId: TENANT_ID, order: null }
    const em = ctx.container.resolve('em') as { findOne: jest.Mock }
    em.findOne.mockResolvedValueOnce(invoice)

    await undo!(undoArgs(ctx, ORDER_ID) as Parameters<NonNullable<typeof undo>>[0])

    expect(invoice.order).toEqual({ id: ORDER_ID })
    expect(invoice).not.toHaveProperty('orderId')
  })
})
