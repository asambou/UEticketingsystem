// Weekly sales report: pure calculations, tested in tests/weekly.test.ts.
// Weeks follow the workbook: days 1-7, 8-14, 15-21 and 22 to the month's end.
import { cents } from './invoicing';
import type { InvoiceDocument, SalesEntry } from './types';

export const WEEKS = ['Week 1', 'Week 2', 'Week 3', 'Week 4'];
export const weekOf = (day: string) => { const d = Number(day.slice(8, 10)); return d <= 7 ? 0 : d <= 14 ? 1 : d <= 21 ? 2 : 3; };
export const inMonth = (day: string | null | undefined, month: string) => !!day && day.slice(0, 7) === month;

export interface CashLine { key: string; label: string; weeks: number[]; month: number; entries: SalesEntry[] }

/** Cash sales per business line and week of the month. Cancelled sales are left out of the sums. */
export function cashBook(lines: { key: string; label: string }[], entries: SalesEntry[], month: string, currency = 'GMD') {
  const rows: CashLine[] = lines.map((l) => {
    const mine = entries.filter((e) => e.line_key === l.key && inMonth(e.sale_date, month) && e.currency === currency)
      .sort((a, b) => a.sale_date.localeCompare(b.sale_date) || a.created_at.localeCompare(b.created_at));
    const weeks = [0, 0, 0, 0];
    for (const e of mine) if (!e.cancelled) weeks[weekOf(e.sale_date)] = cents(weeks[weekOf(e.sale_date)] + e.amount);
    return { key: l.key, label: l.label, weeks, month: cents(weeks.reduce((a, b) => a + b, 0)), entries: mine };
  });
  const weeks = [0, 1, 2, 3].map((i) => cents(rows.reduce((a, r) => a + r.weeks[i], 0)));
  return { rows, weeks, month: cents(weeks.reduce((a, b) => a + b, 0)) };
}

export type TrackerStatus = 'Not sent' | 'Awaiting confirmation' | 'Not interested' | 'Confirmed' | 'Awaiting payment' | 'Part paid' | 'Paid' | 'Pro bono' | 'Cancelled' | 'From workbook';
const WORKBOOK: Record<string, TrackerStatus> = {
  not_sent: 'Not sent', awaiting_confirmation: 'Awaiting confirmation', not_interested: 'Not interested', paid: 'Paid',
  awaiting_payment: 'Awaiting payment', part_paid: 'Part paid', pro_bono: 'Pro bono',
};

/** Where a proforma or invoice stands, in the Invoice Tracker's words. */
export function trackerStatus(d: InvoiceDocument): TrackerStatus {
  if (d.legacy) return d.workbook_status ? WORKBOOK[d.workbook_status] : 'From workbook';
  if (d.status === 'cancelled') return 'Cancelled';
  if (['draft', 'submitted', 'returned'].includes(d.status)) return 'Not sent';
  if (d.kind === 'proforma') return d.status === 'converted' ? 'Confirmed' : 'Awaiting confirmation';
  if (d.status === 'paid' || (d.total > 0 && d.paid_amount >= d.total)) return 'Paid';
  return d.paid_amount > 0 ? 'Part paid' : 'Awaiting payment';
}

export const owed = (d: InvoiceDocument) => cents(Math.max(0, d.total - d.paid_amount));

/** Unpaid invoices: approved invoices of the app, and imported ones the tracker marks unpaid. */
export function unpaid(docs: InvoiceDocument[]) {
  return docs.filter((d) => {
    if (d.legacy) return (d.workbook_status === 'awaiting_payment' || d.workbook_status === 'part_paid') && owed(d) > 0;
    return d.kind === 'invoice' && d.status === 'approved' && owed(d) > 0;
  });
}

export const AGE_BUCKETS = ['1 to 30 days', '31 to 60 days', '61 to 90 days', 'Over 90 days'];
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
export const ageBucket = (issued: string | null, day: string) => { const n = issued ? daysBetween(issued, day) : 0; return n <= 30 ? 0 : n <= 60 ? 1 : n <= 90 ? 2 : 3; };

/** What customers owe, by age of the invoice, per currency and customer. */
export function ageing(docs: InvoiceDocument[], day: string) {
  const byCurrency = new Map<string, { buckets: number[]; total: number; customers: Map<string, { name: string; buckets: number[]; total: number; docs: InvoiceDocument[] }> }>();
  for (const d of unpaid(docs)) {
    const c = byCurrency.get(d.currency) ?? { buckets: [0, 0, 0, 0], total: 0, customers: new Map() };
    byCurrency.set(d.currency, c);
    const key = d.customer.name.trim().toLowerCase();
    const who = c.customers.get(key) ?? { name: d.customer.name.trim(), buckets: [0, 0, 0, 0], total: 0, docs: [] };
    c.customers.set(key, who);
    const b = ageBucket(d.issue_date, day);
    const amount = owed(d);
    who.buckets[b] = cents(who.buckets[b] + amount); who.total = cents(who.total + amount); who.docs.push(d);
    c.buckets[b] = cents(c.buckets[b] + amount); c.total = cents(c.total + amount);
  }
  return [...byCurrency].map(([currency, c]) => ({
    currency, buckets: c.buckets, total: c.total,
    customers: [...c.customers.values()].sort((a, b) => b.total - a.total),
  })).sort((a, b) => (a.currency === 'GMD' ? -1 : b.currency === 'GMD' ? 1 : a.currency.localeCompare(b.currency)));
}

/** Payments approved in the month (receipts), per currency. */
export function paymentsIn(docs: InvoiceDocument[], month: string) {
  const out = new Map<string, number>();
  for (const d of docs) if (d.kind === 'receipt' && ['approved'].includes(d.status) && inMonth(d.payment_date ?? d.issue_date, month)) out.set(d.currency, cents((out.get(d.currency) ?? 0) + d.total));
  return out;
}
