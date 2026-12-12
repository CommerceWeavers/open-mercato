export const metadata = {
  requireAuth: true,
  requireFeatures: ['sales_invoices_gl_posting.invoices.view'],
  pageTitle: 'Sales invoice',
  pageTitleKey: 'sales_invoices_gl_posting.invoices.detail.pageTitle',
  pageGroup: 'General Ledger',
  pageGroupKey: 'ledger.nav.group',
  navHidden: true,
  breadcrumb: [
    { label: 'Sales invoice posting', labelKey: 'sales_invoices_gl_posting.invoices.page.title', href: '/backend/sales_invoices_gl_posting/invoices' },
    { label: 'Sales invoice', labelKey: 'sales_invoices_gl_posting.invoices.detail.pageTitle' },
  ],
}
