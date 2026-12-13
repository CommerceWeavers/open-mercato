import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { asValue, createContainer } from 'awilix'
import { MikroORM } from '@mikro-orm/core'
import { PostgreSqlDriver } from '@mikro-orm/postgresql'
import type { EntityManager } from '@mikro-orm/postgresql'
import { Currency } from '@open-mercato/core/modules/currencies/data/entities'
import { commandRegistry, type CommandRuntimeContext } from '@open-mercato/shared/lib/commands'
import {
  resolveIntegrationDatabaseUrl,
  withClient,
  type IntegrationDbClient,
} from '@open-mercato/core/helpers/integration/dbFixtures'
import '@open-mercato/core/modules/ledger/commands/postJournalEntry'
import type { PostJournalEntryResult } from '@open-mercato/core/modules/ledger/commands/postJournalEntry'
import {
  FiscalPeriod, JournalEntry, JournalEntryLine, JournalEntrySequence, LedgerAccount,
} from '@open-mercato/core/modules/ledger/data/entities'
import { Migration20260922093649 } from '@open-mercato/core/modules/ledger/migrations/Migration20260922093649'
import { Migration20261012120000 } from '@open-mercato/core/modules/ledger/migrations/Migration20261012120000'
import { Migration20261013090000 } from '@open-mercato/core/modules/ledger/migrations/Migration20261013090000'
import { Migration20261023110000 } from '@open-mercato/core/modules/ledger/migrations/Migration20261023110000'
import { Migration20261029120000 } from '@open-mercato/core/modules/ledger/migrations/Migration20261029120000'

const migrations = [
  Migration20260922093649,
  Migration20261012120000,
  Migration20261013090000,
  Migration20261023110000,
  Migration20261029120000,
]

type Scope = { tenantId: string; organizationId: string }

type LedgerSchema = {
  em: EntityManager
  ctx: CommandRuntimeContext
  scope: Scope
  currencyId: string
  debitAccountId: string
  creditAccountId: string
}

async function migrateUp(client: IntegrationDbClient) {
  for (const MigrationClass of migrations) {
    const statements: string[] = []
    const migration = Object.create(MigrationClass.prototype) as { up(): Promise<void> }
    Object.defineProperty(migration, 'addSql', { value: (statement: string) => statements.push(statement) })
    await migration.up()
    for (const statement of statements) await client.query(statement)
  }
}

async function createLedgerSchema(): Promise<string> {
  const schema = `ledger_test_${randomUUID().replaceAll('-', '')}`
  await withClient(async (client) => {
    await client.query('begin')
    await client.query(`create schema "${schema}"`)
    await client.query(`set local search_path to "${schema}", pg_catalog`)
    await migrateUp(client)
    await client.query('create table currencies (like public.currencies including all)')
    await client.query('commit')
  })
  return schema
}

async function dropLedgerSchema(schema: string) {
  await withClient((client) => client.query(`drop schema if exists "${schema}" cascade`))
}

async function withLedgerSchema(run: (ledger: LedgerSchema) => Promise<void>) {
  let schema: string | null = null
  let orm: MikroORM<PostgreSqlDriver> | undefined
  try {
    schema = await createLedgerSchema()
    orm = await MikroORM.init({
      driver: PostgreSqlDriver,
      clientUrl: resolveIntegrationDatabaseUrl(),
      driverOptions: { options: `-c search_path=${schema},pg_catalog` },
      schema,
      entities: [Currency, FiscalPeriod, JournalEntry, JournalEntryLine, JournalEntrySequence, LedgerAccount],
    })
    const em = orm.em.fork() as EntityManager
    const scope = { tenantId: randomUUID(), organizationId: randomUUID() }
    const timestamps = { createdAt: new Date(), updatedAt: new Date() }
    const currency = em.create(Currency, {
      ...scope, ...timestamps, code: 'PLN', name: 'Polish złoty', isBase: true, isActive: true, decimalPlaces: 2,
    })
    em.create(FiscalPeriod, {
      ...scope, ...timestamps, startDate: new Date('2034-01-01'), endDate: new Date('2034-01-31'), isLocked: false,
    })
    em.create(FiscalPeriod, {
      ...scope, ...timestamps, startDate: new Date('2034-02-01'), endDate: new Date('2034-02-28'), isLocked: true,
    })
    const accountTypeId = randomUUID()
    const debit = em.create(LedgerAccount, { ...scope, ...timestamps, accountTypeId, number: '100' })
    const credit = em.create(LedgerAccount, { ...scope, ...timestamps, accountTypeId, number: '800' })
    await em.flush()
    const ctx: CommandRuntimeContext = {
      container: createContainer().register({ em: asValue(em) }),
      auth: { sub: randomUUID(), tenantId: scope.tenantId, orgId: scope.organizationId },
      organizationScope: null,
      selectedOrganizationId: scope.organizationId,
      organizationIds: [scope.organizationId],
    }
    await run({ em, ctx, scope, currencyId: currency.id, debitAccountId: debit.id, creditAccountId: credit.id })
  } finally {
    await orm?.close(true)
    if (schema) await dropLedgerSchema(schema)
  }
}

async function post(ctx: CommandRuntimeContext, input: Record<string, unknown>): Promise<PostJournalEntryResult> {
  const command = commandRegistry.get<unknown, PostJournalEntryResult>('ledger.postJournalEntry')
  if (!command) throw new Error('[internal] Ledger command ledger.postJournalEntry is missing')
  return command.execute(input, ctx)
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => { throw new Error('[internal] expected the posting to be rejected') },
    (error: unknown) => error,
  )
}

function issueKeys(error: unknown): string[] {
  const issues = (error as { issues?: unknown } | null)?.issues
  if (!Array.isArray(issues)) return []
  return issues
    .map((issue) => (issue as { params?: { i18nKey?: string } }).params?.i18nKey)
    .filter((key): key is string => typeof key === 'string')
}

function entryInput(ledger: LedgerSchema, overrides: Record<string, unknown> = {}) {
  return {
    ...ledger.scope,
    operationDate: '2034-01-15',
    currencyId: ledger.currencyId,
    description: 'QA TC-GL-028',
    lines: [
      { accountId: ledger.debitAccountId, debit: '25' },
      { accountId: ledger.creditAccountId, credit: '25' },
    ],
    ...overrides,
  }
}

async function readEntry(ledger: LedgerSchema, id: string) {
  const entry = await ledger.em.fork().findOneOrFail(JournalEntry, { id })
  return { type: entry.type, referenceType: entry.referenceType ?? null, referenceId: entry.referenceId ?? null }
}

test.describe('TC-GL-028: ledger test debt (balance trigger, OPENING entries, references)', () => {
  test('the balance trigger refuses an unbalanced entry at commit and keeps nothing; a balanced one commits', async () => {
    let schema: string | null = null
    try {
      schema = await createLedgerSchema()
      const activeSchema = schema
      const scope = { tenantId: randomUUID(), organizationId: randomUUID() }
      const insertEntry = async (client: IntegrationDbClient, sequenceNumber: number, creditAmount: string) => {
        const entryId = randomUUID()
        const currencyId = randomUUID()
        await client.query(
          `insert into journal_entries (id, organization_id, tenant_id, sequence_number, posted_at, operation_date, description, type, currency_id)
           values ($1, $2, $3, $4, now(), '2034-01-15', 'QA TC-GL-028 raw', 'NORMAL', $5)`,
          [entryId, scope.organizationId, scope.tenantId, sequenceNumber, currencyId],
        )
        await client.query(
          `insert into journal_entry_lines (organization_id, tenant_id, journal_entry_id, account_id, debit, credit, currency_id, exchange_rate)
           values ($1, $2, $3, $4, '10', '0', $7, '1'), ($1, $2, $3, $5, '0', $6, $7, '1')`,
          [scope.organizationId, scope.tenantId, entryId, randomUUID(), randomUUID(), creditAmount, currencyId],
        )
        return entryId
      }
      const countRows = (client: IntegrationDbClient) => client.query<{ entries: string; lines: string }>(
        `select (select count(*) from journal_entries where tenant_id = $1)::text as entries,
                (select count(*) from journal_entry_lines where tenant_id = $1)::text as lines`,
        [scope.tenantId],
      )

      await withClient(async (client) => {
        await client.query(`set search_path to "${activeSchema}", pg_catalog`)
        await client.query('begin')
        const unbalancedId = await insertEntry(client, 1, '9')
        expect(unbalancedId).toBeTruthy()
        await expect(client.query('commit')).rejects.toThrow(/journal_entry_line: unbalanced journal entry/)
        const afterRefusal = await countRows(client)
        expect(afterRefusal.rows[0]).toEqual({ entries: '0', lines: '0' })

        await client.query('begin')
        await insertEntry(client, 1, '10')
        await client.query('commit')
        const afterCommit = await countRows(client)
        expect(afterCommit.rows[0]).toEqual({ entries: '1', lines: '2' })
      })
    } finally {
      if (schema) await dropLedgerSchema(schema)
    }
  })

  test('an OPENING entry posts like a NORMAL one: same sequence, same balance check, same locked-period rejection', async () => {
    await withLedgerSchema(async (ledger) => {
      const first = await post(ledger.ctx, entryInput(ledger))
      const opening = await post(ledger.ctx, entryInput(ledger, { type: 'OPENING', description: 'QA opening balances' }))
      const third = await post(ledger.ctx, entryInput(ledger))
      expect([first.sequenceNumber, opening.sequenceNumber, third.sequenceNumber]).toEqual([1, 2, 3])
      expect((await readEntry(ledger, opening.journalEntryId)).type).toBe('OPENING')
      expect((await readEntry(ledger, first.journalEntryId)).type).toBe('NORMAL')

      const unbalancedLines = [
        { accountId: ledger.debitAccountId, debit: '25' },
        { accountId: ledger.creditAccountId, credit: '24.99' },
      ]
      const unbalancedNormal = await rejection(post(ledger.ctx, entryInput(ledger, { lines: unbalancedLines })))
      const unbalancedOpening = await rejection(post(ledger.ctx, entryInput(ledger, { type: 'OPENING', lines: unbalancedLines })))
      expect(issueKeys(unbalancedNormal)).toContain('ledger.errors.journalEntryNotBalanced')
      expect(issueKeys(unbalancedOpening)).toEqual(issueKeys(unbalancedNormal))

      const lockedNormal = await rejection(post(ledger.ctx, entryInput(ledger, { operationDate: '2034-02-10' })))
      const lockedOpening = await rejection(post(ledger.ctx, entryInput(ledger, { type: 'OPENING', operationDate: '2034-02-10' })))
      expect(lockedNormal).toMatchObject({ status: 422 })
      expect(lockedOpening).toMatchObject({
        status: (lockedNormal as { status: number }).status,
        body: (lockedNormal as { body: unknown }).body,
      })

      expect(await ledger.em.fork().count(JournalEntry, ledger.scope)).toBe(3)
      const sequence = await ledger.em.fork().findOneOrFail(JournalEntrySequence, ledger.scope)
      expect(Number(sequence.nextValue)).toBe(4)
    })
  })

  test('references persist when given and stay null when omitted or null; journal_entry is reserved', async () => {
    await withLedgerSchema(async (ledger) => {
      const referenceId = randomUUID()
      const given = await post(ledger.ctx, entryInput(ledger, { referenceType: 'sales_invoice', referenceId }))
      const omitted = await post(ledger.ctx, entryInput(ledger))
      const explicitNull = await post(ledger.ctx, entryInput(ledger, { referenceType: null, referenceId: null }))

      expect(await readEntry(ledger, given.journalEntryId)).toEqual({ type: 'NORMAL', referenceType: 'sales_invoice', referenceId })
      expect(await readEntry(ledger, omitted.journalEntryId)).toEqual({ type: 'NORMAL', referenceType: null, referenceId: null })
      expect(await readEntry(ledger, explicitNull.journalEntryId)).toEqual({ type: 'NORMAL', referenceType: null, referenceId: null })

      const reserved = await rejection(post(ledger.ctx, entryInput(ledger, { referenceType: 'journal_entry', referenceId })))
      expect(issueKeys(reserved)).toContain('ledger.errors.referenceTypeReserved')
      expect(await ledger.em.fork().count(JournalEntry, ledger.scope)).toBe(3)
    })
  })
})
