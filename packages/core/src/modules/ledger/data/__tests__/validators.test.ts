import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { postJournalEntrySchema } from '../validators'

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const line = (side: 'debit' | 'credit', amount: string) => ({ accountId: uuid(3), [side]: amount })

const baseEntry = {
  organizationId: uuid(1),
  tenantId: uuid(2),
  operationDate: '2026-01-15',
  description: 'Test entry',
  currencyId: uuid(4),
}

function issueKeys(input: unknown): string[] {
  const result = postJournalEntrySchema.safeParse(input)
  if (result.success) return []
  return result.error.issues
    .map((issue) => (issue as { params?: { i18nKey?: string } }).params?.i18nKey)
    .filter((key): key is string => typeof key === 'string')
}

describe('postJournalEntrySchema messages', () => {
  it('accepts an entry with two balanced lines', () => {
    const result = postJournalEntrySchema.safeParse({
      ...baseEntry,
      lines: [line('debit', '10.00'), line('credit', '10.00')],
    })
    expect(result.success).toBe(true)
  })

  it('rejects an entry with fewer than two lines and carries an i18n key', () => {
    expect(issueKeys({ ...baseEntry, lines: [line('debit', '10.00')] })).toContain(
      'ledger.errors.journalEntryTooFewLines',
    )
  })

  it('still reports an unbalanced entry with its own i18n key', () => {
    expect(issueKeys({ ...baseEntry, lines: [line('debit', '10.00'), line('credit', '9.99')] })).toContain(
      'ledger.errors.journalEntryNotBalanced',
    )
  })
})

describe('postJournalEntrySchema type and references', () => {
  const balanced = { ...baseEntry, lines: [line('debit', '10.00'), line('credit', '10.00')] }

  it('accepts an OPENING entry and keeps its type', () => {
    const result = postJournalEntrySchema.safeParse({ ...balanced, type: 'OPENING' })
    expect(result.success).toBe(true)
    expect(result.data?.type).toBe('OPENING')
  })

  it('rejects an unbalanced OPENING entry with the same i18n key as a NORMAL one', () => {
    const unbalanced = { ...baseEntry, lines: [line('debit', '10.00'), line('credit', '9.99')] }
    expect(issueKeys({ ...unbalanced, type: 'OPENING' })).toEqual(issueKeys(unbalanced))
    expect(issueKeys({ ...unbalanced, type: 'OPENING' })).toContain('ledger.errors.journalEntryNotBalanced')
  })

  it('accepts a reference pair, omitted references and explicit nulls', () => {
    const referenceId = uuid(9)
    const given = postJournalEntrySchema.safeParse({ ...balanced, referenceType: 'sales_invoice', referenceId })
    expect(given.success).toBe(true)
    expect(given.data).toMatchObject({ referenceType: 'sales_invoice', referenceId })
    const omitted = postJournalEntrySchema.safeParse(balanced)
    expect(omitted.success).toBe(true)
    expect(omitted.data?.referenceType).toBeUndefined()
    expect(omitted.data?.referenceId).toBeUndefined()
    const nulls = postJournalEntrySchema.safeParse({ ...balanced, referenceType: null, referenceId: null })
    expect(nulls.success).toBe(true)
    expect(nulls.data).toMatchObject({ referenceType: null, referenceId: null })
  })

  it('rejects the reserved journal_entry reference type with its i18n key', () => {
    expect(issueKeys({ ...balanced, referenceType: 'journal_entry', referenceId: uuid(9) })).toContain(
      'ledger.errors.referenceTypeReserved',
    )
  })
})

describe('validator i18n keys', () => {
  const moduleRoot = join(__dirname, '..', '..')
  const source = readFileSync(join(moduleRoot, 'data', 'validators.ts'), 'utf8')
  const keys = Array.from(source.matchAll(/i18nKey:\s*'([^']+)'/g)).map((match) => match[1])

  it('uses at least one i18n key', () => {
    expect(keys.length).toBeGreaterThan(0)
  })

  it.each(['en', 'pl'])('has every key in %s.json', (locale) => {
    const messages = JSON.parse(readFileSync(join(moduleRoot, 'i18n', `${locale}.json`), 'utf8')) as Record<string, string>
    const missing = keys.filter((key) => typeof messages[key] !== 'string' || messages[key].length === 0)
    expect(missing).toEqual([])
  })
})
