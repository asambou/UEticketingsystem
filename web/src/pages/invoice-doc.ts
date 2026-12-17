// One invoicing document: the printable page, its actions and its history,
// plus the editor and the small dialogs for approval, payment and cancelling.
import { h, append, clear, field, options, formValues } from '../dom';
import { formatDate, formatDateTime, newId, today } from '../domain';
import {
  CURRENCIES, KIND_HEADING, KIND_LABEL, PAYMENT_METHODS, STATUS_LABEL, invoiceActions, invoiceTotals, isStamped, money, outstanding, quantity,
} from '../invoicing';
import { invoiceLinesFor } from '../stock';
import type { Ctx } from '../app';
import type { InvoiceData, InvoiceDocument, InvoiceDraft, InvoiceLineInput } from '../types';
import letterheadUrl from '../assets/unique-energy-letterhead.jpg';

export const invoiceStatus = (d: InvoiceDocument) => h('span', { class: `istatus i-${d.status}` }, STATUS_LABEL[d.status]);

function sheet(labelledBy: string, cls = 'sheet') {
  const dlg = h('dialog', { class: cls, 'aria-labelledby': labelledBy });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  return dlg;
}
const closeButton = (dlg: HTMLDialogElement) => h('button', { class: 'close', type: 'button', 'aria-label': 'Close', on: { click: () => dlg.close() } }, '×');
const dataOf = (ctx: Ctx) => ctx.snap.invoicing as InvoiceData;

/** The document as it is printed and sent. */
export function paper(ctx: Ctx, d: InvoiceDocument) {
  const data = dataOf(ctx);
  const set = data.settings;
  const lines = data.lines[d.id] ?? [];
  const source = d.source_id ? data.documents.find((x) => x.id === d.source_id) : null;
  const cur = d.currency;
  const meta: [string, string][] = [
    ['Customer No.', d.customer.code],
    [d.kind === 'receipt' ? 'Receipt No.' : 'Invoice No.', d.number],
    ['Date', formatDate(d.issue_date)],
  ];
  if (source) meta.push([d.kind === 'receipt' ? 'For invoice' : 'From proforma', source.number]);
  if (d.customer.vat_no) meta.push(['Customer VAT No.', d.customer.vat_no]);
  const letterhead = ctx.backend.mode === 'live'
    ? h('img', { class: 'letterhead-logo', src: letterheadUrl, alt: set.company.name, width: 300, height: 101 })
    : h('p', { class: 'letterhead-text' }, set.company.name);
  const bank = d.show_bank_details ? set.bank_details[cur] : '';

  const totals: [string, number, string?][] = [['Sub total', d.subtotal]];
  if (d.discount_amount) totals.push([d.discount_kind === 'percent' ? `Discount ${quantity(d.discount_value)}%` : 'Discount', -d.discount_amount]);
  if (d.vat_rate || d.vat_amount) totals.push([`VAT ${quantity(d.vat_rate)}%`, d.vat_amount]);
  totals.push(['Total due', d.total, 'grand']);

  const body = d.kind === 'receipt'
    ? h('div', { class: 'receipt-body' },
        h('p', null, `Received from ${d.customer.name} the sum of `, h('strong', null, money(d.total, cur)),
          source ? ` in payment of invoice ${source.number}.` : '.'),
        h('dl', { class: 'facts' },
          h('dt', null, 'Paid by'), h('dd', null, d.payment_method || 'Not recorded'),
          d.payment_reference ? [h('dt', null, 'Reference'), h('dd', null, d.payment_reference)] : null,
          h('dt', null, 'Payment date'), h('dd', null, formatDate(d.payment_date)),
          source ? [h('dt', null, 'Invoice total'), h('dd', null, money(source.total, cur)),
            h('dt', null, 'Paid to date'), h('dd', null, money(source.paid_amount, cur))] : null))
    : h('div', null,
        h('table', { class: 'items' },
          h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'ID'), h('th', { scope: 'col' }, 'Description'),
            h('th', { scope: 'col', class: 'n' }, 'Quantity'), h('th', { scope: 'col', class: 'n' }, `Price (${cur})`), h('th', { scope: 'col', class: 'n' }, `Total (${cur})`))),
          h('tbody', null, lines.length ? lines.map((l) => h('tr', { class: l.quantity === 0 && l.unit_price === 0 ? 'note-line' : undefined },
            h('td', null, l.item_code), h('td', null, l.description),
            h('td', { class: 'n' }, l.quantity === 0 && l.unit_price === 0 ? '' : quantity(l.quantity)),
            h('td', { class: 'n' }, l.quantity === 0 && l.unit_price === 0 ? '' : money(l.unit_price)),
            h('td', { class: 'n' }, l.quantity === 0 && l.unit_price === 0 ? '' : money(l.line_total))))
            : h('tr', null, h('td', { colspan: 5, class: 'muted' }, 'No lines yet.')))),
        h('table', { class: 'sums' }, h('tbody', null, totals.map(([label, v, cls]) =>
          h('tr', { class: cls }, h('th', { scope: 'row' }, label), h('td', null, money(v, cls ? cur : '')))))));

  return h('article', { class: 'paper', 'aria-label': `${KIND_LABEL[d.kind]} ${d.number}` },
    d.status === 'cancelled' ? h('p', { class: 'void' }, 'Cancelled') : null,
    h('header', { class: 'paper-head' },
      letterhead,
      h('address', null, h('strong', null, set.company.name), set.company.address.split('\n').map((t) => h('span', null, t)),
        set.company.phone ? h('span', null, 'Tel: ' + set.company.phone) : null)),
    h('h2', { class: 'paper-title' }, KIND_HEADING[d.kind]),
    h('div', { class: 'paper-parties' },
      h('address', { class: 'bill-to' }, h('strong', null, d.customer.name),
        d.customer.address.split('\n').filter(Boolean).map((t) => h('span', null, t)),
        d.customer.phone ? h('span', null, 'Tel: ' + d.customer.phone) : null,
        d.customer.email ? h('span', null, d.customer.email) : null),
      h('dl', { class: 'paper-meta' }, meta.filter(([, v]) => v).flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)]))),
    d.title ? h('p', { class: 'job' }, d.title) : null,
    body,
    d.terms ? h('div', { class: 'terms' }, d.terms.split('\n').map((t) => h('p', null, t))) : null,
    bank ? h('div', { class: 'bank' }, h('strong', null, 'Bank details'), bank.split('\n').map((t) => h('span', null, t))) : null,
    h('footer', { class: 'paper-sign' },
      h('dl', null,
        h('dt', null, 'Prepared by'), h('dd', null, d.prepared_by_name),
        d.approved_by_name && !d.legacy ? [h('dt', null, 'Approved by'), h('dd', null, `${d.approved_by_name}, ${formatDate(d.approved_at?.slice(0, 10))}`)] : null,
        d.valid_until && d.kind === 'proforma' ? [h('dt', null, 'Valid until'), h('dd', null, /^\d{4}-\d{2}-\d{2}$/.test(d.valid_until) ? formatDate(d.valid_until) : d.valid_until)] : null),
      isStamped(d) && data.stamp ? h('img', { class: 'stamp', src: data.stamp, alt: 'Company stamp', width: 132, height: 132 }) : null),
    set.footer ? h('p', { class: 'paper-foot' }, set.footer) : null);
}

const ACTION_LABEL: Record<string, string> = {
  submit: 'Submit for approval', approve: 'Approve and stamp', return: 'Return for changes', convert: 'Convert to invoice',
  pay: 'Record payment', cancel: 'Cancel document', edit: 'Edit', copy: 'Copy to new draft',
};

export function openInvoiceDocument(ctx: Ctx, id: string) {
  const dlg = sheet('doc-h', 'sheet doc-sheet');
  const draw = (c: Ctx) => {
    const data = c.snap.invoicing;
    const d = data?.documents.find((x) => x.id === id);
    if (!data || !d) { dlg.close(); return; }
    const actions = invoiceActions(d, data.rights, c.snap.me.id, data.documents);
    const history = data.events.filter((e) => e.document_id === id).slice().reverse();
    const related = data.documents.filter((x) => x.source_id === id);
    const act = (a: string) => () => {
      if (a === 'edit') openInvoiceEditor(c, { id: d.id });
      else if (a === 'copy') openInvoiceEditor(c, { copyFrom: d.id });
      else if (a === 'submit') void simple(c, dlg, () => c.backend.invoicing.submit(d.id, d.version), `${d.number} submitted for approval.`);
      else if (a === 'convert') void simple(c, dlg, () => c.backend.invoicing.convert(d.id, d.version, newId()), '', (n) => {
        c.toast(`Invoice ${n.number} created from ${d.number}. Check it, then submit it for approval.`);
        openInvoiceDocument(c, n.id);
      });
      else if (a === 'approve') noteDialog(c, d, 'Approve and stamp', `${d.number} will be stamped and can then be sent.`, false,
        (note) => c.backend.invoicing.review(d.id, d.version, true, note), `${d.number} approved and stamped.`);
      else if (a === 'return') noteDialog(c, d, 'Return for changes', 'Say what needs to change. The preparer sees this note.', true,
        (note) => c.backend.invoicing.review(d.id, d.version, false, note), `${d.number} returned to ${d.prepared_by_name}.`);
      else if (a === 'cancel') noteDialog(c, d, 'Cancel document', 'The document and its number are kept, marked as cancelled.', true,
        (note) => c.backend.invoicing.cancel(d.id, d.version, note), `${d.number} cancelled.`);
      else if (a === 'pay') paymentDialog(c, d);
    };
    const primary = ['approve', 'submit', 'convert', 'pay'];
    clear(dlg,
      h('header', { class: 'sheet-head no-print' },
        h('div', null,
          h('p', { class: 'num' }, `${KIND_LABEL[d.kind]} ${d.number}`),
          h('h2', { id: 'doc-h' }, d.customer.name),
          h('p', { class: 'badges' }, invoiceStatus(d), d.legacy ? h('span', { class: 'tag' }, 'From the workbook') : null)),
        closeButton(dlg)),
      d.status === 'returned' && d.review_note ? h('p', { class: 'banner returned no-print' }, h('strong', null, 'Returned: '), d.review_note) : null,
      h('div', { class: 'doc-tools no-print' },
        actions.filter((a) => primary.includes(a)).map((a) => h('button', { class: 'primary', type: 'button', on: { click: act(a) } }, ACTION_LABEL[a])),
        actions.filter((a) => !primary.includes(a)).map((a) => h('button', { class: a === 'cancel' ? 'ghost danger' : 'ghost', type: 'button', on: { click: act(a) } }, ACTION_LABEL[a])),
        h('button', { class: 'ghost', type: 'button', on: { click: () => printDocument(c, d) } }, 'Print or save as PDF')),
      paper(c, d),
      related.length ? h('section', { class: 'related no-print' }, h('h3', null, d.kind === 'invoice' ? 'Receipts' : 'Invoices made from this'),
        h('ul', null, related.map((r) => h('li', null, h('button', { class: 'link', type: 'button', on: { click: () => { dlg.close(); openInvoiceDocument(c, r.id); } } },
          `${r.number}, ${money(r.total, r.currency)}`), ' ', invoiceStatus(r))))) : null,
      d.kind === 'invoice' && !d.legacy && ['approved', 'paid'].includes(d.status) ? h('p', { class: 'paid-line no-print' },
        `Paid ${money(d.paid_amount, d.currency)} of ${money(d.total, d.currency)}. Outstanding ${money(outstanding(d, data.documents), d.currency)}.`) : null,
      d.legacy_source?.warnings?.length ? h('details', { class: 'legacy no-print', open: true },
        h('summary', null, `Imported from sheet "${d.legacy_source.sheet?.trim()}": check before relying on it`),
        h('ul', null, d.legacy_source.warnings.map((w) => h('li', null, w)))) : null,
      h('section', { class: 'doc-history no-print' }, h('h3', null, 'History'),
        h('ol', { class: 'timeline' }, history.map((e) => h('li', { class: 'ev' },
          h('div', { class: 'ev-head' }, h('strong', null, EVENT_LABEL[e.action] ?? e.action), h('span', null, `${e.actor_name}, ${formatDateTime(e.at)}`)),
          e.note ? h('p', { class: 'ev-note' }, e.note) : null)))));
  };
  const onData = (e: Event) => { if (dlg.open) draw((e as CustomEvent<Ctx>).detail); };
  document.addEventListener('desk:data', onData);
  dlg.addEventListener('close', () => document.removeEventListener('desk:data', onData));
  draw(ctx);
  dlg.showModal();
}

const EVENT_LABEL: Record<string, string> = {
  created: 'Created', edited: 'Edited', submitted: 'Submitted for approval', approved: 'Approved and stamped', returned: 'Returned for changes',
  converted: 'Converted to invoice', payment: 'Part payment approved', paid: 'Paid in full', cancelled: 'Cancelled', imported: 'Imported from the workbook',
};

async function simple(ctx: Ctx, dlg: HTMLDialogElement, task: () => Promise<InvoiceDocument>, message: string, then?: (d: InvoiceDocument) => void) {
  const tools = dlg.querySelector<HTMLElement>('.doc-tools') ?? dlg;
  let result: InvoiceDocument | null = null;
  const ok = await ctx.run(tools, async () => { result = await task(); await ctx.refresh(); });
  if (!ok || !result) return;
  if (message) ctx.toast(message);
  if (then) { dlg.close(); then(result); }
}

function noteDialog(ctx: Ctx, d: InvoiceDocument, title: string, lede: string, required: boolean, task: (note: string) => Promise<unknown>, done: string) {
  const dlg = sheet('note-h', 'small-dialog');
  const form: HTMLFormElement = h('form', { on: { submit: (e: Event) => {
    e.preventDefault();
    const note = formValues(form).note.trim();
    void ctx.run(form, async () => {
      if (required && !note) throw new Error('Write a short reason first.');
      await task(note);
      dlg.close();
      ctx.toast(done);
      await ctx.refresh();
    });
  } } },
    h('h2', { id: 'note-h' }, `${title}: ${d.number}`),
    h('p', null, lede),
    field(required ? 'Reason' : 'Note (optional)', h('textarea', { name: 'note', rows: 3, maxlength: 2000, required })),
    h('div', { class: 'row' }, h('button', { class: 'primary', type: 'submit' }, title), h('button', { class: 'ghost', type: 'button', on: { click: () => dlg.close() } }, 'Back')));
  dlg.append(form);
  dlg.showModal();
}

function paymentDialog(ctx: Ctx, d: InvoiceDocument) {
  const left = outstanding(d, dataOf(ctx).documents);
  const dlg = sheet('pay-h', 'small-dialog');
  const form: HTMLFormElement = h('form', { on: { submit: (e: Event) => {
    e.preventDefault();
    const f = formValues(form);
    void ctx.run(form, async () => {
      const r = await ctx.backend.invoicing.pay(d.id, newId(), Number(f.amount), f.date, f.method, f.reference);
      dlg.close();
      ctx.toast(`Receipt ${r.number} drafted. Submit it for approval to mark the payment.`);
      await ctx.refresh();
    });
  } } },
    h('h2', { id: 'pay-h' }, `Record payment: ${d.number}`),
    h('p', null, `Outstanding ${money(left, d.currency)}. A receipt is drafted; the payment counts once an approver stamps it.`),
    field(`Amount (${d.currency})`, h('input', { name: 'amount', type: 'number', step: 'any', min: '0.01', max: String(left), value: String(left), required: true })),
    field('Payment date', h('input', { name: 'date', type: 'date', value: today(), required: true })),
    field('Paid by', h('select', { name: 'method' }, options(PAYMENT_METHODS, 'Bank transfer'))),
    field('Reference', h('input', { name: 'reference', maxlength: 120, placeholder: 'Transfer or cheque number' })),
    h('div', { class: 'row' }, h('button', { class: 'primary', type: 'submit' }, 'Draft receipt'), h('button', { class: 'ghost', type: 'button', on: { click: () => dlg.close() } }, 'Back')));
  dlg.append(form);
  dlg.showModal();
}

/** Prints only the document: a copy goes into a print-only container. */
export function printDocument(ctx: Ctx, d: InvoiceDocument) {
  const box = h('div', { id: 'print-root' }, paper(ctx, d));
  document.body.append(box);
  document.body.classList.add('print-doc');
  const title = document.title;
  document.title = `${KIND_LABEL[d.kind]} ${d.number} ${d.customer.name}`;
  const done = () => { box.remove(); document.body.classList.remove('print-doc'); document.title = title; window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
  window.setTimeout(done, 1000);
}

// Editor ---------------------------------------------------------------------
export function openInvoiceEditor(ctx: Ctx, opts: { id?: string; copyFrom?: string; kind?: 'proforma' | 'invoice' }) {
  const data = dataOf(ctx);
  const existing = opts.id ? data.documents.find((d) => d.id === opts.id) ?? null : null;
  const from = existing ?? (opts.copyFrom ? data.documents.find((d) => d.id === opts.copyFrom) ?? null : null);
  const kind: 'proforma' | 'invoice' = existing ? (existing.kind === 'invoice' ? 'invoice' : 'proforma') : opts.kind ?? (from?.kind === 'invoice' ? 'invoice' : 'proforma');
  const docId = existing?.id ?? newId();
  const dlg = sheet('edit-h', 'sheet edit-sheet');
  const rows: InvoiceLineInput[] = (from ? data.lines[from.id] ?? [] : []).map((l) => ({ ...l }));
  if (!rows.length) rows.push({ item_code: '', description: '', quantity: 1, unit_price: 0 });

  // Customer: pick an existing one by name, or type a new one.
  const custKey = (c: { name: string; code: string }) => (c.code ? `${c.name} (${c.code})` : c.name);
  let customerId = from?.customer_id ?? '';
  const custList = h('datalist', { id: 'cust-list' }, data.customers.map((c) => h('option', { value: custKey(c) })));
  const custInput = h('input', { name: 'customer_pick', list: 'cust-list', required: true, maxlength: 200, autocomplete: 'off',
    value: from ? custKey({ name: from.customer.name, code: from.customer.code }) : '', placeholder: 'Start typing a customer name' });
  const newFields = h('div', { class: 'new-customer wide' },
    h('p', { class: 'small' }, 'New customer: these details are saved with them for next time.'),
    field('Customer code', h('input', { name: 'code', maxlength: 40 })),
    field('Phone', h('input', { name: 'phone', maxlength: 80 })),
    field('Email', h('input', { name: 'email', type: 'email', maxlength: 200 })),
    field('Customer VAT No.', h('input', { name: 'vat_no', maxlength: 60 })),
    field('Address', h('textarea', { name: 'address', rows: 2, maxlength: 500 }), undefined, true));
  const known = h('p', { class: 'small known-customer wide' });
  const syncCustomer = () => {
    const match = data.customers.find((c) => custKey(c) === custInput.value);
    customerId = match?.id ?? '';
    newFields.hidden = !!match || !custInput.value.trim();
    known.hidden = !match;
    if (match) known.textContent = [match.address.replace(/\n/g, ', '), match.phone && 'Tel: ' + match.phone].filter(Boolean).join('. ');
  };
  custInput.addEventListener('input', syncCustomer);

  const sums = h('dl', { class: 'live-sums', 'aria-live': 'polite' });
  // Lines from the materials list, or from the materials recorded on a ticket.
  // Prices are typed: the materials list has no prices.
  const addRows = (items: InvoiceLineInput[]) => {
    if (rows.length === 1 && !rows[0].description && !rows[0].unit_price) rows.splice(0, 1);
    rows.push(...items);
    redraw();
  };
  const matInput = h('input', { list: 'mat-list', 'aria-label': 'Material from the list', placeholder: 'Material from the list', autocomplete: 'off' });
  const matList = h('datalist', { id: 'mat-list' }, ctx.snap.catalogue.map((m) => h('option', { value: m.name })));
  const stockPick = h('input', { 'aria-label': 'Stock IDs', placeholder: 'Stock IDs, e.g. UG000012', autocomplete: 'off' });
  const withMaterials = ctx.snap.tickets.filter((t) => ctx.snap.materials.some((m) => m.ticket_id === t.id));
  const ticketPick = h('select', { 'aria-label': 'Ticket with recorded materials' },
    h('option', { value: '' }, withMaterials.length ? 'Materials from a ticket' : 'No ticket has materials recorded'),
    withMaterials.map((t) => h('option', { value: t.id }, `${t.number}: ${t.customer}, ${t.title}`.slice(0, 90))));
  const pickers = h('div', { class: 'row pickers' },
    matInput, matList,
    h('button', { type: 'button', class: 'ghost', on: { click: () => {
      const m = ctx.snap.catalogue.find((x) => x.name === matInput.value);
      if (!m) { matInput.focus(); return; }
      addRows([{ item_code: '', description: m.name, quantity: 1, unit_price: 0 }]);
      matInput.value = '';
    } } }, 'Add item'),
    ticketPick,
    h('button', { type: 'button', class: 'ghost', disabled: !withMaterials.length, on: { click: () => {
      const used = ctx.snap.materials.filter((m) => m.ticket_id === ticketPick.value);
      if (!used.length) { ticketPick.focus(); return; }
      // One line per material, quantities added together.
      const totals = new Map<string, number>();
      for (const m of used) totals.set(m.material, (totals.get(m.material) ?? 0) + m.qty);
      addRows([...totals].map(([d, q]) => ({ item_code: '', description: d, quantity: q, unit_price: 0 })));
      ctx.toast(`${totals.size} material lines added. Enter their prices.`);
    } } }, 'Add ticket materials'),
    ctx.snap.stock ? stockPick : null,
    ctx.snap.stock ? h('button', { type: 'button', class: 'ghost', on: { click: () => {
      try {
        addRows(invoiceLinesFor(ctx.snap.stock!, stockPick.value));
        stockPick.value = '';
        ctx.toast('Stock lines added. Enter their prices. The stock comes out when the invoice is approved.');
      } catch (e) { ctx.toast((e as Error).message); stockPick.focus(); }
    } } }, 'Add by stock ID') : null);
  const body = h('tbody');
  const form: HTMLFormElement = h('form', { class: 'grid-form' });
  const values = () => formValues(form);
  const redraw = () => {
    const f = values();
    const t = invoiceTotals(rows, Number(f.vat_rate), f.discount_kind, Number(f.discount_value));
    body.replaceChildren(...rows.map((r, i) => {
      const set = (k: keyof InvoiceLineInput) => (e: Event) => {
        const v = (e.target as HTMLInputElement).value;
        (r as unknown as Record<string, unknown>)[k] = k === 'quantity' || k === 'unit_price' ? Number(v) : v;
        updateSums();
      };
      return h('tr', null,
        h('td', null, h('input', { 'aria-label': `Line ${i + 1} ID`, value: r.item_code, maxlength: 60, on: { input: set('item_code') } })),
        h('td', null, h('input', { 'aria-label': `Line ${i + 1} description`, value: r.description, maxlength: 1000, required: true, on: { input: set('description') } })),
        h('td', null, h('input', { 'aria-label': `Line ${i + 1} quantity`, type: 'number', step: 'any', min: '0', value: String(r.quantity), required: true, on: { input: set('quantity') } })),
        h('td', null, h('input', { 'aria-label': `Line ${i + 1} price`, type: 'number', step: 'any', min: '0', value: String(r.unit_price), required: true, on: { input: set('unit_price') } })),
        h('td', { class: 'n line-total' }, money(t.lines[i])),
        h('td', null, h('button', { type: 'button', class: 'ghost icon', 'aria-label': `Remove line ${i + 1}`, disabled: rows.length === 1,
          on: { click: () => { rows.splice(i, 1); redraw(); } } }, '×')));
    }));
    updateSums();
  };
  function updateSums() {
    const f = values();
    const t = invoiceTotals(rows, Number(f.vat_rate), f.discount_kind, Number(f.discount_value));
    body.querySelectorAll<HTMLElement>('.line-total').forEach((td, i) => (td.textContent = money(t.lines[i])));
    clear(sums,
      h('dt', null, 'Sub total'), h('dd', null, money(t.subtotal, f.currency)),
      t.discount ? [h('dt', null, 'Discount'), h('dd', null, '-' + money(t.discount, f.currency))] : null,
      h('dt', null, `VAT ${f.vat_rate || 0}%`), h('dd', null, money(t.vat, f.currency)),
      h('dt', { class: 'grand' }, 'Total due'), h('dd', { class: 'grand' }, money(t.total, f.currency)));
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = values();
    const submitNow = (e as SubmitEvent).submitter?.getAttribute('value') === 'submit';
    void ctx.run(form, async () => {
      syncCustomer();
      const draft: InvoiceDraft = {
        kind: existing ? undefined : kind,
        ...(customerId ? { customer_id: customerId } : { customer: {
          name: custInput.value.trim(), code: f.code ?? '', address: f.address ?? '', phone: f.phone ?? '', email: f.email ?? '', vat_no: f.vat_no ?? '' } }),
        title: f.title, issue_date: f.issue_date, valid_until: f.valid_until, currency: f.currency, vat_rate: Number(f.vat_rate),
        discount_kind: f.discount_kind as InvoiceDraft['discount_kind'], discount_value: Number(f.discount_value) || 0,
        terms: f.terms, show_bank_details: f.show_bank_details === 'on',
      };
      let saved = await ctx.backend.invoicing.save(docId, existing?.version ?? null, draft, rows.map((r) => ({ ...r, quantity: Number(r.quantity), unit_price: Number(r.unit_price) })));
      if (submitNow) saved = await ctx.backend.invoicing.submit(saved.id, saved.version);
      dlg.close();
      ctx.toast(submitNow ? `${saved.number} submitted for approval.` : `${saved.number} saved as a draft.`);
      await ctx.refresh();
      openInvoiceDocument(ctx, saved.id);
    });
  });

  const vatDefault = from ? from.vat_rate : data.settings.default_vat;
  append(form, [
    h('div', { class: 'field wide' }, h('label', { for: 'cust-pick' }, 'Customer'), Object.assign(custInput, { id: 'cust-pick' }), custList),
    known, newFields,
    field('Job title', h('input', { name: 'title', maxlength: 300, value: from?.title ?? '', placeholder: kind === 'invoice' ? 'Invoice for ...' : 'Proforma invoice for ...' }), undefined, true),
    field('Date', h('input', { name: 'issue_date', type: 'date', required: true, value: existing?.issue_date ?? today() })),
    field(kind === 'proforma' ? 'Valid until' : 'Payment due', h('input', { name: 'valid_until', maxlength: 60, value: existing?.valid_until ?? (kind === 'proforma' ? 'Two weeks' : '') }),
      'A date or words, as on the printed document'),
    field('Currency', h('select', { name: 'currency', on: { change: updateSums } }, options(CURRENCIES, from?.currency ?? 'GMD'))),
    field('VAT %', h('input', { name: 'vat_rate', type: 'number', min: '0', max: '100', step: 'any', value: String(vatDefault), required: true, on: { input: updateSums } })),
    field('Discount', h('select', { name: 'discount_kind', on: { change: updateSums } },
      options(['none', 'amount', 'percent'], from?.discount_kind ?? 'none', undefined, { none: 'No discount', amount: 'Amount', percent: 'Percentage' }))),
    field('Discount value', h('input', { name: 'discount_value', type: 'number', min: '0', step: 'any', value: String(from?.discount_value ?? 0), on: { input: updateSums } })),
    h('div', { class: 'wide lines-edit' },
      h('div', { class: 'table-wrap' }, h('table', { class: 'items edit' },
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'ID'), h('th', { scope: 'col' }, 'Description'), h('th', { scope: 'col' }, 'Quantity'),
          h('th', { scope: 'col' }, 'Price'), h('th', { scope: 'col', class: 'n' }, 'Total'), h('th', { scope: 'col' }, h('span', { class: 'sr' }, 'Remove')))),
        body)),
      h('div', { class: 'row add-lines' },
        h('button', { type: 'button', class: 'ghost', on: { click: () => { rows.push({ item_code: '', description: '', quantity: 1, unit_price: 0 }); redraw(); } } }, 'Add line'),
        pickers),
      sums),
    field('Terms and notes', h('textarea', { name: 'terms', rows: 3, maxlength: 4000, placeholder: 'Payment terms, warranty, delivery' }, from?.terms ?? ''), undefined, true),
    h('label', { class: 'check wide' }, h('input', { type: 'checkbox', name: 'show_bank_details', checked: from?.show_bank_details ?? false }),
      'Print the bank details for this currency'),
    h('div', { class: 'row wide' },
      h('button', { class: 'primary', type: 'submit', value: 'submit' }, 'Save and submit for approval'),
      h('button', { class: 'ghost', type: 'submit', value: 'draft' }, 'Save as draft'),
      h('button', { class: 'ghost', type: 'button', on: { click: () => dlg.close() } }, 'Cancel'))]);
  const heading = existing ? `Edit ${existing.number}` : from ? `New ${KIND_LABEL[kind].toLowerCase()} from ${from.number}` : `New ${KIND_LABEL[kind].toLowerCase()}`;
  dlg.append(h('header', { class: 'sheet-head' }, h('h2', { id: 'edit-h' }, heading), closeButton(dlg)), form);
  syncCustomer();
  redraw();
  dlg.showModal();
}
