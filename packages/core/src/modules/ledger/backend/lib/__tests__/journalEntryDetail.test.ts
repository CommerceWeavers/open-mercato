import { entryBalance, findPeriodForDate, formatLongDate, formatPeriodLabel } from '../journalEntryDetail'

const periods = [
  { id: 'p1', startDate: '2026-08-01', endDate: '2026-08-31', isLocked: true },
  { id: 'p2', startDate: '2026-09-01', endDate: '2026-09-30', isLocked: false },
]

describe('findPeriodForDate', () => {
  it('finds the period containing the date, boundaries included', () => {
    expect(findPeriodForDate(periods, '2026-09-01')?.id).toBe('p2')
    expect(findPeriodForDate(periods, '2026-08-31')?.id).toBe('p1')
    expect(findPeriodForDate(periods, '2026-09-25T10:00:00.000Z')?.id).toBe('p2')
  })

  it('returns null outside every period', () => {
    expect(findPeriodForDate(periods, '2026-10-01')).toBeNull()
  })
})

describe('entryBalance', () => {
  it('sums debit and credit exactly', () => {
    const balance = entryBalance([
      { debit: '0.1000', credit: '0' },
      { debit: '0.2000', credit: '0' },
      { debit: '0', credit: '0.3000' },
    ])
    expect(balance).toEqual({ debit: BigInt(3000), credit: BigInt(3000), difference: BigInt(0), balanced: true })
  })

  it('reports the signed difference of an unbalanced entry', () => {
    const balance = entryBalance([
      { debit: '100.0000', credit: '0' },
      { debit: '0', credit: '99.9999' },
    ])
    expect(balance.difference).toBe(BigInt(1))
    expect(balance.balanced).toBe(false)
  })
})

describe('date labels', () => {
  it('formats a calendar date in the locale regardless of time zone', () => {
    expect(formatLongDate('2026-09-25', 'pl')).toBe('25 września 2026')
    expect(formatLongDate('2026-09-25', 'en')).toBe('September 25, 2026')
    expect(formatLongDate('2026-09-25T23:30:00.000Z', 'en')).toBe('September 25, 2026')
  })

  it('names a calendar-month period by its month', () => {
    expect(formatPeriodLabel(periods[1], 'en')).toBe('September 2026')
    expect(formatPeriodLabel(periods[1], 'pl').toLowerCase()).toBe('wrzesień 2026')
  })

  it('shows the range of a period that is not a calendar month', () => {
    expect(formatPeriodLabel({ id: 'q', startDate: '2026-07-01', endDate: '2026-09-30', isLocked: false }, 'en'))
      .toBe('July 1, 2026 – September 30, 2026')
  })
})
