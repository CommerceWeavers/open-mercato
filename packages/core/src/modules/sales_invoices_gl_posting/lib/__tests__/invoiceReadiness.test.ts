import { assessInvoiceReadiness, organizationBlockers } from '../invoiceReadiness'

const invoice = {
  issueDate: '2026-11-15T00:00:00.000Z',
  currencyCode: 'PLN',
  grandTotalGrossAmount: '246.0000',
}

const lines = [
  { id: 'line-1', kind: 'product', totalNetAmount: '100.0000', taxAmount: '23.0000' },
  { id: 'line-2', kind: 'service', totalNetAmount: '100.0000', taxAmount: '23.0000' },
]

describe('assessInvoiceReadiness', () => {
  it('marks a balanced base-currency invoice at midnight UTC as ready to post on its issue day', () => {
    expect(assessInvoiceReadiness(invoice, lines, 'PLN')).toEqual({
      status: 'ready',
      reasons: [],
      operationDateRequired: false,
      defaultOperationDate: '2026-11-15',
    })
  })

  it('asks for the operation date when the issue date has a time of day, without flagging the invoice', () => {
    const result = assessInvoiceReadiness({ ...invoice, issueDate: '2026-11-15T09:30:00.000Z' }, lines, 'PLN')
    expect(result.status).toBe('ready')
    expect(result.operationDateRequired).toBe(true)
    expect(result.defaultOperationDate).toBeNull()
  })

  it('flags a foreign-currency invoice, which the posting refuses until sales stores a rate', () => {
    const result = assessInvoiceReadiness({ ...invoice, currencyCode: 'EUR' }, lines, 'PLN')
    expect(result).toMatchObject({ status: 'attention', reasons: ['EXCHANGE_RATE_MISSING'] })
  })

  it('flags totals that differ from the lines, an unsupported line kind and a missing issue date', () => {
    expect(assessInvoiceReadiness({ ...invoice, grandTotalGrossAmount: '250.0000' }, lines, 'PLN').reasons).toEqual([
      'INVOICE_TOTALS_MISMATCH',
    ])
    expect(
      assessInvoiceReadiness(invoice, [lines[0], { ...lines[1], kind: 'discount' }], 'PLN').reasons,
    ).toEqual(['UNSUPPORTED_LINE_KIND'])
    expect(assessInvoiceReadiness({ ...invoice, issueDate: null }, lines, 'PLN').reasons).toEqual(['ISSUE_DATE_MISSING'])
  })

  it('flags an invoice without lines', () => {
    expect(assessInvoiceReadiness(invoice, [], 'PLN').reasons).toEqual(['NO_LINES'])
  })

  it('flags amounts the ledger cannot hold, such as a fifth decimal place', () => {
    const fine = [{ id: 'line-1', kind: 'product', totalNetAmount: '100.00001', taxAmount: '22.99999' }]
    expect(assessInvoiceReadiness({ ...invoice, grandTotalGrossAmount: '123.0000' }, fine, 'PLN').reasons).toEqual([
      'UNPOSTABLE_INVOICE_AMOUNTS',
    ])
  })

  it('does not judge the currency when the organization has no base currency (reported once for the organization)', () => {
    expect(assessInvoiceReadiness({ ...invoice, currencyCode: 'EUR' }, lines, null).status).toBe('ready')
  })
})

describe('organizationBlockers', () => {
  it('lists disabled posting, missing accounts and a missing base currency', () => {
    expect(
      organizationBlockers({ postingEnabled: false, receivableAccountId: null, vatOutputAccountId: 'vat', baseCurrencyCode: null }),
    ).toEqual(['POSTING_DISABLED', 'ACCOUNTS_NOT_CONFIGURED', 'BASE_CURRENCY_UNRESOLVED'])
    expect(
      organizationBlockers({ postingEnabled: true, receivableAccountId: 'ar', vatOutputAccountId: 'vat', baseCurrencyCode: 'PLN' }),
    ).toEqual([])
  })
})
