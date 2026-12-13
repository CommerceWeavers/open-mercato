export const metadata = {
  requireAuth: true,
  requireFeatures: ['sales_invoices_gl_posting.invoices.view'],
  pageTitle: 'Sales invoice posting',
  pageTitleKey: 'sales_invoices_gl_posting.invoices.page.title',
  pageGroup: 'General Ledger',
  pageGroupKey: 'ledger.nav.group',
  pageOrder: 60,
  icon: 'receipt-text',
  breadcrumb: [{ label: 'Sales invoice posting', labelKey: 'sales_invoices_gl_posting.invoices.page.title' }],
}
