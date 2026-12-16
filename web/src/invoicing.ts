// Invoicing rules shared by the editor preview and the demo. The database
// (migration 008) is the authority; these mirror it so what staff see while
// typing is what gets saved. tests/invoicing.test.ts checks them.
import type { InvoiceData, InvoiceDocument, InvoiceKind, InvoiceLineInput, InvoiceRights, InvoiceStatus } from './types';

export const CURRENCIES = ['GMD', 'USD', 'EUR'];
export const PAYMENT_METHODS = ['Cash', 'Bank transfer', 'Cheque', 'Mobile money', 'Other'];

export const KIND_LABEL: Record<InvoiceKind, string> = { proforma: 'Proforma invoice', invoice: 'Invoice', receipt: 'Receipt' };
export const KIND_HEADING: Record<InvoiceKind, string> = { proforma: 'PROFORMA INVOICE', invoice: 'INVOICE', receipt: 'RECEIPT' };
export const STATUS_LABEL: Record<InvoiceStatus, string> = {
  draft: 'Draft', submitted: 'Waiting for approval', returned: 'Returned', approved: 'Approved',
  converted: 'Converted to invoice', paid: 'Paid', cancelled: 'Cancelled', issued: 'Issued (workbook)',
};

/** Rounds to cents the way Postgres round(numeric, 2) does for amounts. */
export function cents(x: number): number {
  const sign = x < 0 ? -1 : 1;
  return sign * Math.round(Math.abs(x) * 100 + 1e-7) / 100;
}

export interface Totals { lines: number[]; subtotal: number; discount: number; vat: number; total: number }

export function invoiceTotals(lines: InvoiceLineInput[], vatRate: number, discountKind: string, discountValue: number): Totals {
  const each = lines.map((l) => cents((Number(l.quantity) || 0) * (Number(l.unit_price) || 0)));
  const subtotal = cents(each.reduce((a, b) => a + b, 0));
  const discount = discountKind === 'amount' ? Math.min(Number(discountValue) || 0, subtotal)
    : discountKind === 'percent' ? cents(subtotal * (Number(discountValue) || 0) / 100) : 0;
  const vat = cents((subtotal - discount) * (Number(vatRate) || 0) / 100);
  return { lines: each, subtotal, discount, vat, total: cents(subtotal - discount + vat) };
}

const groups = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const money = (amount: number, currency = '') => (currency ? currency + ' ' : '') + groups.format(Number(amount) || 0);
export const quantity = (q: number) => (Number.isInteger(q) ? String(q) : String(Number(q.toFixed(4))));

/** Amount still to collect on an invoice, counting receipts not yet approved. */
export function outstanding(doc: InvoiceDocument, all: InvoiceDocument[]): number {
  const pending = all.filter((d) => d.kind === 'receipt' && d.source_id === doc.id && ['draft', 'submitted', 'returned'].includes(d.status))
    .reduce((a, d) => a + d.paid_amount, 0);
  return cents(doc.total - doc.paid_amount - pending);
}

export type InvoiceAction = 'edit' | 'submit' | 'approve' | 'return' | 'convert' | 'pay' | 'cancel' | 'copy';

/** What the signed-in person may do with a document; the database checks the same rules. */
export function invoiceActions(doc: InvoiceDocument, rights: InvoiceRights, meId: string, all: InvoiceDocument[]): InvoiceAction[] {
  const write = rights.level === 'write';
  const out: InvoiceAction[] = [];
  if (doc.legacy) return write && doc.kind !== 'receipt' ? ['copy'] : [];
  const open = doc.status === 'draft' || doc.status === 'returned';
  if (write && open && doc.kind !== 'receipt') out.push('edit');
  if (write && open) out.push('submit');
  if (rights.approver && doc.status === 'submitted' && doc.prepared_by !== meId) out.push('approve', 'return');
  if (write && doc.kind === 'proforma' && doc.status === 'approved') out.push('convert');
  if (write && doc.kind === 'invoice' && doc.status === 'approved' && outstanding(doc, all) > 0) out.push('pay');
  if ((write && (open || doc.status === 'submitted')) || (rights.approver && doc.status === 'approved' && !(doc.kind === 'invoice' && doc.paid_amount > 0))) out.push('cancel');
  if (write && doc.kind !== 'receipt') out.push('copy');
  return out;
}

/** Shows the stamp only on documents an approver signed off. */
export const isStamped = (d: InvoiceDocument) => !d.legacy && !!d.approved_by && ['approved', 'converted', 'paid'].includes(d.status);

export function waitingFor(data: InvoiceData, meId: string) {
  const docs = data.documents;
  return {
    approvals: data.rights.approver ? docs.filter((d) => d.status === 'submitted' && d.prepared_by !== meId) : [],
    returned: docs.filter((d) => d.status === 'returned' && d.prepared_by === meId),
    drafts: docs.filter((d) => d.status === 'draft' && d.prepared_by === meId),
  };
}

export interface InvoiceFilter { search: string; kind: string; status: string; currency: string }
export const emptyInvoiceFilter = (): InvoiceFilter => ({ search: '', kind: '', status: '', currency: '' });

export function filterDocuments(docs: InvoiceDocument[], f: InvoiceFilter): InvoiceDocument[] {
  const q = f.search.trim().toLowerCase();
  return docs.filter((d) => (!f.kind || d.kind === f.kind) && (!f.status || d.status === f.status) && (!f.currency || d.currency === f.currency)
    && (!q || [d.number, d.customer.name, d.customer.code, d.title, d.prepared_by_name].some((v) => (v ?? '').toLowerCase().includes(q))));
}

/** Newest first: by document date, then by when it was created. */
export const byNewest = (a: InvoiceDocument, b: InvoiceDocument) =>
  (b.issue_date ?? '').localeCompare(a.issue_date ?? '') || b.created_at.localeCompare(a.created_at) || b.number.localeCompare(a.number);
