import type { EntityId } from '@open-mercato/shared/modules/entities'
import { getEntityIds } from '@open-mercato/shared/lib/encryption/entityIds'
import type { QueryEngine } from '@open-mercato/shared/lib/query/types'
import type { RbacService } from '@open-mercato/core/modules/auth/services/rbacService'
import type { Translate } from './accounts'
import { INVOICE_READ_BATCH_SIZE, salesModuleUnavailableError, type InvoiceReadScope } from './invoiceReadModel'
import { CUSTOMER_VIEW_FEATURE } from './invoicePostingView.client'

export type InvoiceCustomerView = { name: string }

export type InvoiceCustomerMap = Map<string, InvoiceCustomerView | null>

type CustomerReadContext = {
  container: { resolve: (name: string) => unknown }
  auth: { sub?: unknown }
  scope: InvoiceReadScope
  translate: Translate
}

function scopeOptions(scope: InvoiceReadScope) {
  return {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    organizationIds: [scope.organizationId],
  }
}

function chunksOf<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let start = 0; start < items.length; start += size) chunks.push(items.slice(start, start + size))
  return chunks
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function trimmedText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function parseSnapshot(snapshot: unknown): Record<string, unknown> | null {
  if (typeof snapshot !== 'string') return asRecord(snapshot)
  try {
    return asRecord(JSON.parse(snapshot))
  } catch {
    return null
  }
}

export function customerNameFromSnapshot(snapshot: unknown): string | null {
  const record = parseSnapshot(snapshot)
  if (!record) return null
  const displayName = trimmedText(asRecord(record.customer)?.displayName)
  if (displayName) return displayName
  const contact = asRecord(record.contact)
  const parts = [
    trimmedText(contact?.preferredName) ?? trimmedText(contact?.firstName),
    trimmedText(contact?.lastName),
  ].filter((part): part is string => part !== null)
  return parts.length > 0 ? parts.join(' ') : null
}

export async function readInvoiceCustomers(
  queryEngine: QueryEngine,
  scope: InvoiceReadScope,
  invoiceIds: readonly string[],
  translate: Translate,
): Promise<InvoiceCustomerMap> {
  const customers: InvoiceCustomerMap = new Map()
  const uniqueInvoiceIds = [...new Set(invoiceIds)]
  if (uniqueInvoiceIds.length === 0) return customers
  const ids = getEntityIds(false) as Record<string, Record<string, string> | undefined>
  const invoiceEntity = ids.sales?.sales_invoice
  const orderEntity = ids.sales?.sales_order
  if (!invoiceEntity || !orderEntity) throw salesModuleUnavailableError(translate)

  const orderByInvoice = new Map<string, string>()
  for (const chunk of chunksOf(uniqueInvoiceIds, INVOICE_READ_BATCH_SIZE)) {
    const result = await queryEngine.query(invoiceEntity as EntityId, {
      ...scopeOptions(scope),
      fields: ['id', 'order_id'],
      filters: { id: { $in: chunk } },
      page: { page: 1, pageSize: INVOICE_READ_BATCH_SIZE },
    })
    for (const item of result.items ?? []) {
      const row = asRecord(item)
      const orderId = trimmedText(row?.order_id)
      if (row && orderId) orderByInvoice.set(String(row.id), orderId)
    }
  }

  const nameByOrder = new Map<string, string | null>()
  for (const chunk of chunksOf([...new Set(orderByInvoice.values())], INVOICE_READ_BATCH_SIZE)) {
    const result = await queryEngine.query(orderEntity as EntityId, {
      ...scopeOptions(scope),
      fields: ['id', 'customer_snapshot'],
      filters: { id: { $in: chunk } },
      page: { page: 1, pageSize: INVOICE_READ_BATCH_SIZE },
    })
    for (const item of result.items ?? []) {
      const row = asRecord(item)
      if (row) nameByOrder.set(String(row.id), customerNameFromSnapshot(row.customer_snapshot))
    }
  }

  for (const invoiceId of uniqueInvoiceIds) {
    const orderId = orderByInvoice.get(invoiceId)
    const name = orderId ? nameByOrder.get(orderId) ?? null : null
    customers.set(invoiceId, name ? { name } : null)
  }
  return customers
}

export async function canViewInvoiceCustomers(context: CustomerReadContext): Promise<boolean> {
  const userId = trimmedText(context.auth.sub)
  if (!userId) return false
  const rbac = context.container.resolve('rbacService') as RbacService
  return rbac.userHasAllFeatures(userId, [CUSTOMER_VIEW_FEATURE], {
    tenantId: context.scope.tenantId,
    organizationId: context.scope.organizationId,
  })
}

export async function readInvoiceCustomersIfAllowed(
  context: CustomerReadContext,
  invoiceIds: readonly string[],
): Promise<InvoiceCustomerMap> {
  if (invoiceIds.length === 0 || !(await canViewInvoiceCustomers(context))) return new Map()
  const queryEngine = context.container.resolve('queryEngine') as QueryEngine
  return readInvoiceCustomers(queryEngine, context.scope, invoiceIds, context.translate)
}
