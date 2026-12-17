// Weekly sales report: cash sales by week, the invoice tracker for the
// month, and what customers still owe by age. Replaces the Weekly Sales
// Report workbook's cash sales, Invoice Tracker and credit sales sheets.
import { h, field, options, formValues } from '../dom';
import { formatDate, newId, today } from '../domain';
import { CURRENCIES, KIND_LABEL, money } from '../invoicing';
import { AGE_BUCKETS, WEEKS, ageing, cashBook, inMonth, paymentsIn, trackerStatus } from '../weekly';
import type { Ctx } from '../app';
import type { InvoiceDocument, SalesEntry } from '../types';
import { openInvoiceDocument } from './invoice-doc';

let month = '';
const monthLabel = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export function weeklyPage(ctx: Ctx) {
  month ||= ctx.day.slice(0, 7);
  const sales = ctx.snap.sales!;
  const docs = ctx.snap.invoicing?.documents ?? null;
  const book = cashBook(sales.lines, sales.entries, month);
  const issued = docs ? docs.filter((d) => d.kind !== 'receipt' && inMonth(d.issue_date, month)) : [];
  const paid = docs ? paymentsIn(docs, month) : new Map<string, number>();
  const owedNow = docs ? ageing(docs, ctx.day) : [];

  const picker = h('input', { type: 'month', value: month, max: ctx.day.slice(0, 7), 'aria-label': 'Report month',
    on: { change: (e: Event) => { month = (e.target as HTMLInputElement).value || ctx.day.slice(0, 7); ctx.render(); } } });
  const tile = (label: string, value: string, note = '') => h('div', { class: 'stat' }, h('span', { class: 'stat-label' }, label), h('strong', null, value), note ? h('span', { class: 'sub' }, note) : null);
  const fmtMap = (m: Map<string, number>) => [...m].map(([c, v]) => money(v, c)).join(' + ') || money(0, 'GMD');

  return h('div', { class: 'weekly' },
    h('div', { class: 'page-actions weekly-tools no-print' },
      h('label', { class: 'field inline' }, h('span', null, 'Month'), picker),
      h('button', { class: 'ghost', type: 'button', on: { click: () => window.print() } }, 'Print report')),
    h('h2', { class: 'print-only' }, `Weekly sales report, ${monthLabel(month)}`),
    h('div', { class: 'stats' },
      tile('Cash sales', money(book.month, 'GMD'), monthLabel(month)),
      docs ? tile('Proformas and invoices issued', String(issued.length), money(issued.filter((d) => d.currency === 'GMD').reduce((a, d) => a + d.total, 0), 'GMD') + ' in GMD') : null,
      docs ? tile('Payments received', fmtMap(paid), 'Approved receipts this month') : null,
      docs ? tile('Owed by customers now', owedNow.map((c) => money(c.total, c.currency)).join(' + ') || money(0, 'GMD'), 'All unpaid invoices') : null),
    cashSection(ctx, book),
    docs ? trackerSection(ctx, issued) : h('p', { class: 'banner info' }, 'The invoice tracker and what customers owe need invoice access.'),
    docs ? ageingSection(ctx, owedNow) : null);
}

function cashSection(ctx: Ctx, book: ReturnType<typeof cashBook>) {
  const sales = ctx.snap.sales!;
  const write = sales.level === 'write';
  return h('section', { class: 'panel' },
    h('h2', null, 'Cash sales by week'),
    h('p', { class: 'small' }, 'Weeks run 1 to 7, 8 to 14, 15 to 21 and 22 to the end of the month, as in the workbook. Amounts in GMD; cancelled sales are not counted.'),
    h('div', { class: 'table-wrap' }, h('table', { class: 'tickets weeks' },
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Business line'), WEEKS.map((w) => h('th', { scope: 'col', class: 'n' }, w)), h('th', { scope: 'col', class: 'n' }, 'Month'))),
      h('tbody', null, book.rows.map((r) => h('tr', null, h('th', { scope: 'row' }, r.label), r.weeks.map((w) => h('td', { class: 'n' }, w ? money(w) : '')), h('td', { class: 'n strong' }, money(r.month))))),
      h('tfoot', null, h('tr', null, h('th', { scope: 'row' }, 'Total'), book.weeks.map((w) => h('td', { class: 'n' }, money(w))), h('td', { class: 'n strong' }, money(book.month)))))),
    write ? addSaleForm(ctx) : null,
    book.rows.map((r) => r.entries.length ? h('details', { class: 'line-detail' },
      h('summary', null, `${r.label}: ${r.entries.length} sale${r.entries.length === 1 ? '' : 's'}`),
      h('div', { class: 'table-wrap' }, h('table', { class: 'tickets' },
        h('thead', null, h('tr', null, ['Date', 'Customer', 'Item', 'Qty', 'Unit price', 'Amount', 'Recorded by', ''].map((c, i) => h('th', { scope: 'col', class: i >= 3 && i <= 5 ? 'n' : undefined }, c)))),
        h('tbody', null, r.entries.map((e) => saleRow(ctx, e, write)))))) : null));
}

function saleRow(ctx: Ctx, e: SalesEntry, write: boolean) {
  const row: HTMLElement = h('tr', { class: e.cancelled ? 'cancelled' : undefined },
    h('td', null, formatDate(e.sale_date)), h('td', null, e.customer), h('td', null, e.item, e.cancelled ? h('span', { class: 'sub' }, `Cancelled: ${e.cancelled_reason}`) : null),
    h('td', { class: 'n' }, String(e.qty)), h('td', { class: 'n' }, money(e.unit_price)), h('td', { class: 'n' }, money(e.amount, e.currency)),
    h('td', null, e.recorded_by_name),
    h('td', null, write && !e.cancelled ? h('button', { class: 'link', type: 'button', on: { click: () => void ctx.run(row, async () => {
      const reason = await askReason();
      if (!reason) return;
      await ctx.backend.sales.cancel(e.id, reason);
      ctx.toast('Sale cancelled. It stays listed but is not counted.');
      await ctx.refresh();
    }) } }, 'Cancel') : null));
  return row;
}

function addSaleForm(ctx: Ctx) {
  const sales = ctx.snap.sales!;
  const form: HTMLFormElement = h('form', { class: 'grid-form add-sale', on: { submit: (ev: Event) => {
    ev.preventDefault();
    const f = formValues(form);
    void ctx.run(form, async () => {
      if (f.codes?.trim()) {
        await ctx.backend.stock.sale(newId(), f.line_key, f.sale_date, f.customer, f.codes, f.qty ? Number(f.qty) : null, Number(f.unit_price), f.currency, '');
        ctx.toast('Sale recorded and the stock taken out.');
      } else {
        await ctx.backend.sales.add(newId(), { line_key: f.line_key, sale_date: f.sale_date, customer: f.customer, item: f.item,
          qty: Number(f.qty), unit_price: Number(f.unit_price), currency: f.currency, note: '' });
        ctx.toast('Sale recorded.');
      }
      await ctx.refresh();
    });
  } } },
    h('h3', { class: 'wide' }, 'Record a cash sale'),
    field('Business line', h('select', { name: 'line_key' }, options(sales.lines.map((l) => l.key), sales.lines[0]?.key ?? '', undefined, Object.fromEntries(sales.lines.map((l) => [l.key, l.label]))))),
    field('Date', h('input', { name: 'sale_date', type: 'date', value: today(), max: today(), required: true })),
    field('Customer', h('input', { name: 'customer', maxlength: 200 })),
    ctx.snap.stock ? field('Stock IDs', h('input', { name: 'codes', autocomplete: 'off', placeholder: 'UG000012' }), 'If sold from stock: the item and its stock are filled in from the ID') : null,
    field('Item sold', h('input', { name: 'item', list: 'sale-items', required: !ctx.snap.stock, maxlength: 300 }), ctx.snap.stock ? 'Not needed with a stock ID' : undefined),
    h('datalist', { id: 'sale-items' }, [...new Set(sales.entries.map((e) => e.item))].slice(0, 200).map((i) => h('option', { value: i }))),
    field('Quantity', h('input', { name: 'qty', type: 'number', min: '0', step: 'any', value: '1', required: true })),
    field('Unit price', h('input', { name: 'unit_price', type: 'number', min: '0', step: 'any', required: true })),
    field('Currency', h('select', { name: 'currency' }, options(CURRENCIES, 'GMD'))),
    h('div', { class: 'row wide' }, h('button', { class: 'primary', type: 'submit' }, 'Record sale')));
  return form;
}

function trackerSection(ctx: Ctx, issued: InvoiceDocument[]) {
  const rows = [...issued].sort((a, b) => (a.issue_date ?? '').localeCompare(b.issue_date ?? '') || a.number.localeCompare(b.number));
  const counts = new Map<string, number>();
  for (const d of rows) counts.set(trackerStatus(d), (counts.get(trackerStatus(d)) ?? 0) + 1);
  return h('section', { class: 'panel' },
    h('h2', null, `Invoice tracker, ${monthLabel(month)}`),
    h('p', { class: 'small' }, rows.length ? [...counts].map(([s, n]) => `${n} ${s.toLowerCase()}`).join(', ') + '.' : 'Nothing issued this month.'),
    rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'tickets' },
      h('thead', null, h('tr', null, ['Date', 'Customer', 'Contact', 'Document', 'Amount', 'Status'].map((c, i) => h('th', { scope: 'col', class: i === 4 ? 'n' : undefined }, c)))),
      h('tbody', null, rows.map((d) => h('tr', null,
        h('td', null, formatDate(d.issue_date)),
        h('td', null, d.customer.name, d.customer.address ? h('span', { class: 'sub' }, d.customer.address.split('\n')[0]) : null),
        h('td', null, d.customer.phone),
        h('td', null, h('button', { class: 'link', type: 'button', on: { click: () => openInvoiceDocument(ctx, d.id) } }, d.number), h('span', { class: 'sub' }, KIND_LABEL[d.kind])),
        h('td', { class: 'n' }, money(d.total, d.currency)),
        h('td', null, h('span', { class: `track t-${trackerStatus(d).toLowerCase().replace(/\s+/g, '-')}` }, trackerStatus(d)))))))) : null);
}

function ageingSection(ctx: Ctx, groups: ReturnType<typeof ageing>) {
  return h('section', { class: 'panel' },
    h('h2', null, 'What customers owe, by age'),
    h('p', { class: 'small' }, `As of ${formatDate(ctx.day)}. Approved invoices not yet fully paid, and imported invoices the workbook tracker marks unpaid. Age counts from the invoice date.`),
    groups.length ? groups.map((g) => h('div', { class: 'table-wrap' }, h('table', { class: 'tickets ageing' },
      h('caption', null, `${g.currency}: ${money(g.total, g.currency)} owed`),
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Customer'), AGE_BUCKETS.map((b) => h('th', { scope: 'col', class: 'n' }, b)), h('th', { scope: 'col', class: 'n' }, 'Total'))),
      h('tbody', null, g.customers.map((c) => h('tr', null,
        h('th', { scope: 'row' }, c.name, h('span', { class: 'sub' }, c.docs.map((d) => d.number).join(', '))),
        c.buckets.map((v, i) => h('td', { class: i === 3 && v ? 'n late' : 'n' }, v ? money(v) : '')),
        h('td', { class: 'n strong' }, money(c.total))))),
      h('tfoot', null, h('tr', null, h('th', { scope: 'row' }, 'Total'), g.buckets.map((v) => h('td', { class: 'n' }, money(v))), h('td', { class: 'n strong' }, money(g.total))))))) :
      h('p', { class: 'empty' }, 'No unpaid invoices.'),
    groups.length ? h('p', { class: 'small' }, 'To record a payment, open the invoice in Invoicing and choose Record payment.') : null);
}

/** Asks why something is cancelled; resolves null when the dialog is closed. */
export function askReason(title = 'Cancel a sale', text = 'The sale stays listed, marked cancelled, and is no longer counted.', confirm = 'Cancel the sale'): Promise<string | null> {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'small-dialog', 'aria-label': title });
    const input = h('textarea', { rows: 2, maxlength: 500, required: true });
    let result: string | null = null;
    const form: HTMLFormElement = h('form', { on: { submit: (e: Event) => { e.preventDefault(); result = input.value.trim(); if (result) dlg.close(); } } },
      h('h2', null, title), h('p', null, text), field('Reason', input),
      h('div', { class: 'row' }, h('button', { class: 'primary', type: 'submit' }, confirm), h('button', { class: 'ghost', type: 'button', on: { click: () => dlg.close() } }, 'Keep it')));
    dlg.append(form);
    dlg.addEventListener('close', () => { dlg.remove(); resolve(result || null); });
    document.body.append(dlg);
    dlg.showModal();
  });
}

