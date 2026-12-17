// Sales deals: the register and the deal sheet (the calculator). Costs and
// margins stay here; "Make proforma" sends only prices to invoicing.
import { h, append, clear, field, options, formValues } from '../dom';
import { formatDate, formatDateTime, newId, today } from '../domain';
import { CURRENCIES, money } from '../invoicing';
import { DECISION_TONE, dealFigures, type Decision, type DealTerms } from '../deals';
import type { Ctx } from '../app';
import type { Deal, DealCost, DealDraft, DealLine, DealStatus } from '../types';
import { openInvoiceDocument } from './invoice-doc';

const STATUS: Record<DealStatus, string> = {
  draft: 'Draft', waiting_ok: 'Waiting for Management OK', approved: 'OK given', converted: 'Proforma made', lost: 'Lost',
};
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const decisionBadge = (d: string) => h('span', { class: `decision d-${DECISION_TONE[d as Decision] ?? 'none'}` }, d);

export function dealsPage(ctx: Ctx) {
  const data = ctx.snap.deals!;
  const me = ctx.snap.me.id;
  const waiting = data.approver ? data.deals.filter((d) => d.status === 'waiting_ok' && d.prepared_by !== me) : [];
  const rows = [...data.deals].sort((a, b) => b.quote_date.localeCompare(a.quote_date) || b.created_at.localeCompare(a.created_at));
  const table = (list: Deal[], empty: string) => list.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'tickets docs' },
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Deal'), h('th', { scope: 'col' }, 'Date'), h('th', { scope: 'col', class: 'n' }, 'Net sales'),
      h('th', { scope: 'col', class: 'n' }, 'Margin after costs'), h('th', { scope: 'col' }, 'Decision'), h('th', { scope: 'col' }, 'Status'))),
    h('tbody', null, list.map((d) => h('tr', { class: 'ticket-row' },
      h('td', null, h('button', { class: 'ticket-link', type: 'button', on: { click: () => openDeal(ctx, { id: d.id }) } },
        h('span', { class: 'num' }, d.number), h('span', { class: 'title' }, d.customer_name)), d.title ? h('span', { class: 'sub' }, d.title) : null),
      h('td', null, formatDate(d.quote_date)),
      h('td', { class: 'n' }, money(d.net_sales, d.currency)),
      h('td', { class: 'n' }, pct(d.margin_after_costs)),
      h('td', null, decisionBadge(d.decision)),
      h('td', null, STATUS[d.status])))))) : h('p', { class: 'empty' }, empty);
  return h('div', null,
    data.level === 'write' ? h('div', { class: 'page-actions' },
      h('button', { class: 'primary', type: 'button', on: { click: () => openDeal(ctx, {}) } }, 'New deal')) : null,
    waiting.length ? h('section', { class: 'panel attention' }, h('h2', null, `Waiting for your OK (${waiting.length})`),
      h('p', { class: 'small' }, 'Loss-making deals, deals below the minimum, and deals with a line below the floor need a Management OK before they become a proforma.'),
      table(waiting, '')) : null,
    h('section', { class: 'panel' }, h('h2', null, 'All deals'),
      h('p', { class: 'small' }, 'Costs and margins stay in the deal. The proforma made from it shows prices only.'),
      table(rows, 'No deals yet. Start one with New deal.')));
}

const blankLine = (): DealLine => ({ description: '', qty: 1, unit_cost: 0, price: null, bundle: '' });

/** The deal sheet: edit while open, read-only once closed or without write access. */
export function openDeal(ctx: Ctx, opts: { id?: string; copyFrom?: string }) {
  const data = ctx.snap.deals!;
  const existing = opts.id ? data.deals.find((d) => d.id === opts.id) ?? null : null;
  const from = existing ?? (opts.copyFrom ? data.deals.find((d) => d.id === opts.copyFrom) ?? null : null);
  const dealId = existing?.id ?? newId();
  const editable = data.level === 'write' && (!existing || ['draft', 'waiting_ok', 'approved'].includes(existing.status));
  const lines: DealLine[] = (from ? data.lines[from.id] ?? [] : []).map((l) => ({ ...l }));
  const costs: DealCost[] = (from ? data.costs[from.id] ?? [] : []).map((c) => ({ ...c }));
  if (!lines.length) lines.push(blankLine());
  let dirty = !existing;

  const dlg = h('dialog', { class: 'sheet deal-sheet', 'aria-labelledby': 'deal-h' });
  dlg.addEventListener('close', () => dlg.remove());
  const form: HTMLFormElement = h('form', { class: 'grid-form', on: { submit: (e: Event) => e.preventDefault(), input: () => { dirty = true; update(); } } });
  const linesBody = h('tbody');
  const costsBody = h('tbody');
  const summary = h('div', { class: 'deal-summary', 'aria-live': 'polite' });
  const actions = h('div', { class: 'row wide deal-actions' });

  // Disabled (read-only) fields are not in the form data, so fall back to the saved deal.
  const values = () => {
    const f = formValues(form);
    const saved = (from ?? {}) as unknown as Record<string, unknown>;
    return new Proxy(f, { get: (t, k: string) => t[k] ?? (saved[k] === undefined || saved[k] === null ? '' : String(saved[k])) });
  };
  const terms = (): DealTerms & { currency: string } => {
    const f = values();
    return { target_markup: Number(f.target_markup), min_markup: Number(f.min_markup), discount_pct: Number(f.discount_pct) || 0,
      vat_rate: Number(f.vat_rate), tax_mode: (f.tax_mode as 'added' | 'none') ?? 'added', currency: f.currency };
  };
  const num = (v: string) => (v === '' ? 0 : Number(v));

  function drawLines() {
    const bundles = [...new Set(lines.map((l) => l.bundle).filter(Boolean).concat(['Accessories']))];
    clear(linesBody, ...lines.map((l, i) => h('tr', null,
      h('td', null, h('input', { 'aria-label': `Line ${i + 1} item`, list: 'deal-mat', value: l.description, maxlength: 500, disabled: !editable,
        on: { input: (e: Event) => { l.description = (e.target as HTMLInputElement).value; } } })),
      h('td', null, h('input', { 'aria-label': `Line ${i + 1} quantity`, type: 'number', min: '0', step: 'any', value: String(l.qty), disabled: !editable,
        on: { input: (e: Event) => { l.qty = num((e.target as HTMLInputElement).value); } } })),
      h('td', null, h('input', { 'aria-label': `Line ${i + 1} unit cost`, type: 'number', min: '0', step: 'any', value: String(l.unit_cost), disabled: !editable,
        on: { input: (e: Event) => { l.unit_cost = num((e.target as HTMLInputElement).value); } } })),
      h('td', null, h('input', { 'aria-label': `Line ${i + 1} preferred unit price`, type: 'number', min: '0', step: 'any', value: l.price === null ? '' : String(l.price),
        class: 'price-in', disabled: !editable, on: { input: (e: Event) => { const v = (e.target as HTMLInputElement).value; l.price = v === '' ? null : Number(v); } } })),
      h('td', null, h('input', { 'aria-label': `Line ${i + 1} invoice bundle`, list: 'deal-bundles', value: l.bundle, maxlength: 100, disabled: !editable, placeholder: 'Own line',
        on: { input: (e: Event) => { l.bundle = (e.target as HTMLInputElement).value; } } })),
      h('td', { class: 'n f-cost' }), h('td', { class: 'n f-net' }), h('td', { class: 'n f-profit' }), h('td', { class: 'n f-markup' }), h('td', { class: 'f-check' }),
      h('td', null, editable ? h('button', { type: 'button', class: 'ghost icon', 'aria-label': `Remove line ${i + 1}`, disabled: lines.length === 1,
        on: { click: () => { lines.splice(i, 1); dirty = true; drawLines(); } } }, '×') : null))),
      h('datalist', { id: 'deal-bundles' }, bundles.map((b) => h('option', { value: b }))));
    update();
  }
  function drawCosts() {
    clear(costsBody, ...costs.map((c, i) => h('tr', null,
      h('td', null, h('input', { 'aria-label': `Extra cost ${i + 1}`, value: c.description, maxlength: 300, disabled: !editable, placeholder: 'Transport, permits, subcontractor',
        on: { input: (e: Event) => { c.description = (e.target as HTMLInputElement).value; } } })),
      h('td', null, h('input', { 'aria-label': `Extra cost ${i + 1} quantity`, type: 'number', min: '0', step: 'any', value: String(c.qty), disabled: !editable,
        on: { input: (e: Event) => { c.qty = num((e.target as HTMLInputElement).value); } } })),
      h('td', null, h('input', { 'aria-label': `Extra cost ${i + 1} unit cost`, type: 'number', min: '0', step: 'any', value: String(c.unit_cost), disabled: !editable,
        on: { input: (e: Event) => { c.unit_cost = num((e.target as HTMLInputElement).value); } } })),
      h('td', { class: 'n c-amount' }),
      h('td', null, editable ? h('button', { type: 'button', class: 'ghost icon', 'aria-label': `Remove extra cost ${i + 1}`,
        on: { click: () => { costs.splice(i, 1); dirty = true; drawCosts(); } } }, '×') : null))));
    update();
  }

  // Recomputes every figure as the person types (the database recomputes on save).
  function update() {
    const t = terms();
    const f = dealFigures(lines, costs, t);
    const cur = t.currency;
    linesBody.querySelectorAll('tr').forEach((tr, i) => {
      const x = f.lines[i];
      if (!x) return;
      tr.querySelector('.f-cost')!.textContent = money(x.cost);
      tr.querySelector('.f-net')!.textContent = money(x.net);
      tr.querySelector('.f-profit')!.textContent = money(x.profit);
      tr.querySelector('.f-markup')!.textContent = x.check === 'NO COST' ? '' : pct(x.markup);
      clear(tr.querySelector('.f-check') as HTMLElement, h('span', { class: `chk c-${x.check.toLowerCase().replace(/\s+/g, '-')}` }, x.check === 'NO COST' ? 'Service' : x.check));
      (tr.querySelector('.price-in') as HTMLInputElement).placeholder = money(x.unit_price);
    });
    costsBody.querySelectorAll('tr').forEach((tr, i) => { tr.querySelector('.c-amount')!.textContent = money((Number(costs[i].qty) || 0) * (Number(costs[i].unit_cost) || 0)); });
    const row = (k: string, v: string, cls = '') => [h('dt', { class: cls }, k), h('dd', { class: cls }, v)];
    clear(summary,
      h('p', { class: 'decision-line' }, decisionBadge(f.decision), f.needs_ok ? h('span', { class: 'small' }, ' Needs a Management OK before it becomes a proforma.') : null),
      h('dl', null,
        row('Item cost', money(f.item_cost, cur)), row('Extra deal costs', money(f.extra_cost, cur)), row('Total deal cost', money(f.deal_cost, cur), 'strong'),
        row('Net sales before tax', money(f.net_sales, cur)), row('Discount given', money(f.discount, cur)),
        row('Total margin', money(f.profit, cur), 'strong'), row('Margin after deal costs', pct(f.margin_after_costs)),
        row(`Required sales at ${t.target_markup}% target`, money(f.required_sales, cur)), row('Revenue short of target', money(f.revenue_lost, cur)),
        row('VAT', money(f.tax, cur)), row('Customer total incl. tax', money(f.customer_total, cur), 'grand')));
  }

  const draft = (): DealDraft => {
    const f = values();
    const cust = ctx.snap.invoicing?.customers.find((c) => c.name === f.customer_name.trim());
    return { title: f.title, customer_id: cust?.id, customer_name: f.customer_name, customer_phone: f.customer_phone ?? '', customer_address: f.customer_address ?? '',
      quote_date: f.quote_date, currency: f.currency, target_markup: Number(f.target_markup), min_markup: Number(f.min_markup),
      discount_pct: Number(f.discount_pct) || 0, vat_rate: Number(f.vat_rate), tax_mode: f.tax_mode as 'added' | 'none', notes: f.notes };
  };
  /** Reloads, then reopens the deal from the fresh data. */
  const reopen = async (id: string) => { const fresh = await refreshed(ctx); dlg.close(); openDeal(fresh, { id }); };
  const save = () => ctx.backend.deals.save(dealId, existing?.version ?? null, draft(), lines, costs);
  const step = (label: string, cls: string, task: () => Promise<void>, enabled = true, title = '') =>
    h('button', { class: cls, type: 'button', disabled: !enabled, title, on: { click: () => void ctx.run(actions, task) } }, label);

  function drawActions() {
    const d = existing;
    const mine = d?.prepared_by === ctx.snap.me.id;
    const canInvoice = ctx.snap.invoicing?.rights.level === 'write';
    append(actions, [
      editable ? step('Save deal', 'primary', async () => { const s = await save(); ctx.toast(`${s.number} saved.`); await reopen(s.id); }) : null,
      d && editable && d.status === 'draft' && d.needs_ok
        ? step('Ask Management for an OK', 'ghost', async () => { if (dirty) throw new Error('Save the deal first.'); await ctx.backend.deals.askOk(d.id, d.version); ctx.toast(`${d.number} sent for a Management OK.`); await reopen(d.id); }) : null,
      d && data.approver && d.status === 'waiting_ok' && !mine
        ? step('Give the OK', 'primary', async () => { await ctx.backend.deals.review(d.id, d.version, true, ''); ctx.toast(`${d.number}: OK given.`); await reopen(d.id); }) : null,
      d && data.approver && d.status === 'waiting_ok' && !mine
        ? step('Send back', 'ghost', async () => {
            const note = await askNote('Send the deal back', 'Say what needs to change. The person who prepared it sees this.');
            if (note === null) return;
            await ctx.backend.deals.review(d.id, d.version, false, note); ctx.toast(`${d.number} sent back.`); await reopen(d.id);
          }) : null,
      d && editable && (d.status === 'approved' || (d.status === 'draft' && !d.needs_ok))
        ? step('Make proforma', 'primary', async () => {
            if (dirty) throw new Error('Save the deal first. Saving clears any OK it had.');
            const doc = await ctx.backend.deals.convert(d.id, d.version, newId());
            ctx.toast(`Proforma ${doc.number} made from ${d.number}. Check it, then submit it for approval.`);
            const fresh = await refreshed(ctx); dlg.close(); openInvoiceDocument(fresh, doc.id);
          }, canInvoice, canInvoice ? '' : 'Making a proforma needs invoicing write access') : null,
      d?.proforma_id && ctx.snap.invoicing?.documents.some((x) => x.id === d.proforma_id)
        ? h('button', { class: 'ghost', type: 'button', on: { click: () => { dlg.close(); openInvoiceDocument(ctx, d.proforma_id!); } } }, 'Open the proforma') : null,
      d && editable ? step('Mark lost', 'ghost danger', async () => {
        const note = await askNote('Mark the deal lost', 'Say why, for example the customer chose another supplier.');
        if (note === null) return;
        await ctx.backend.deals.markLost(d.id, d.version, note); ctx.toast(`${d.number} marked lost.`); await ctx.refresh(); dlg.close();
      }) : null,
      d && data.level === 'write' ? h('button', { class: 'ghost', type: 'button', on: { click: () => { dlg.close(); openDeal(ctx, { copyFrom: d.id }); } } }, 'Copy to new deal') : null,
      h('button', { class: 'ghost', type: 'button', on: { click: () => dlg.close() } }, 'Close'),
    ]);
  }

  const v = from;
  const dis = !editable;
  append(form, [
    h('datalist', { id: 'deal-mat' }, ctx.snap.catalogue.map((m) => h('option', { value: m.name }))),
    h('datalist', { id: 'deal-cust' }, (ctx.snap.invoicing?.customers ?? []).map((c) => h('option', { value: c.name }))),
    field('Customer or project', h('input', { name: 'customer_name', list: 'deal-cust', required: true, maxlength: 200, value: v?.customer_name ?? '', disabled: dis })),
    field('Phone', h('input', { name: 'customer_phone', maxlength: 80, value: v?.customer_phone ?? '', disabled: dis })),
    field('Job title', h('input', { name: 'title', maxlength: 300, value: v?.title ?? '', placeholder: 'Solar backup system for ...', disabled: dis }), undefined, true),
    field('Address', h('input', { name: 'customer_address', maxlength: 500, value: v?.customer_address ?? '', disabled: dis })),
    field('Quote date', h('input', { name: 'quote_date', type: 'date', value: existing?.quote_date ?? today(), required: true, disabled: dis })),
    field('Currency', h('select', { name: 'currency', disabled: dis }, options(CURRENCIES, v?.currency ?? 'GMD'))),
    field('Target markup %', h('input', { name: 'target_markup', type: 'number', min: '0', step: 'any', value: String(v?.target_markup ?? 15), disabled: dis })),
    field('Minimum markup %', h('input', { name: 'min_markup', type: 'number', min: '0', step: 'any', value: String(v?.min_markup ?? 10), disabled: dis }),
      'Floor for every line, and the markup used when no price is given'),
    field('Discount % on items', h('input', { name: 'discount_pct', type: 'number', min: '0', max: '100', step: 'any', value: String(v?.discount_pct ?? 0), disabled: dis })),
    field('VAT %', h('input', { name: 'vat_rate', type: 'number', min: '0', max: '100', step: 'any', value: String(v?.vat_rate ?? 15), disabled: dis })),
    field('Tax', h('select', { name: 'tax_mode', disabled: dis }, options(['added', 'none'], v?.tax_mode ?? 'added', undefined, { added: 'Added to customer price', none: 'No tax' }))),
    h('div', { class: 'wide' },
      h('h3', null, 'Items'),
      h('div', { class: 'table-wrap' }, h('table', { class: 'items edit deal-lines' },
        h('thead', null, h('tr', null, ['Item or description', 'Qty', 'Unit cost', 'Unit price', 'Invoice bundle'].map((c) => h('th', { scope: 'col' }, c)),
          ['Cost', 'Net sales', 'Profit', 'Markup'].map((c) => h('th', { scope: 'col', class: 'n' }, c)), h('th', { scope: 'col' }, 'Check'),
          h('th', { scope: 'col' }, h('span', { class: 'sr' }, 'Remove')))),
        linesBody)),
      h('p', { class: 'small' }, 'Leave Unit price empty to use the minimum markup (shown greyed). Lines with the same bundle name become one proforma line, for example Accessories.'),
      editable ? h('button', { class: 'ghost', type: 'button', on: { click: () => { lines.push(blankLine()); dirty = true; drawLines(); } } }, 'Add item') : null),
    h('div', { class: 'wide' },
      h('h3', null, 'Extra deal costs'),
      h('p', { class: 'small' }, 'Costs of winning or delivering the deal that the customer does not see, such as transport or permits.'),
      costs.length || editable ? h('div', { class: 'table-wrap' }, h('table', { class: 'items edit deal-costs' },
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Description'), h('th', { scope: 'col' }, 'Qty'), h('th', { scope: 'col' }, 'Unit cost'),
          h('th', { scope: 'col', class: 'n' }, 'Amount'), h('th', { scope: 'col' }, h('span', { class: 'sr' }, 'Remove')))),
        costsBody)) : null,
      editable ? h('button', { class: 'ghost', type: 'button', on: { click: () => { costs.push({ description: '', qty: 1, unit_cost: 0 }); dirty = true; drawCosts(); } } }, 'Add extra cost') : null),
    field('Notes for the proforma', h('textarea', { name: 'notes', rows: 2, maxlength: 4000, disabled: dis }, v?.notes ?? ''), 'Printed as terms on the proforma', true),
    h('section', { class: 'wide panel' }, h('h3', null, 'Management and sales decision'), summary),
    actions,
  ]);

  const history = existing ? data.events.filter((e) => e.deal_id === existing.id).slice().reverse() : [];
  append(dlg, [
    h('header', { class: 'sheet-head' },
      h('div', null,
        h('p', { class: 'num' }, existing ? `Deal ${existing.number}` : from ? `New deal from ${from.number}` : 'New deal'),
        h('h2', { id: 'deal-h' }, existing?.customer_name ?? 'Sales deal and profitability'),
        existing ? h('p', { class: 'badges' }, h('span', { class: 'tag' }, STATUS[existing.status]),
          existing.approved_by_name ? h('span', { class: 'small' }, `OK by ${existing.approved_by_name}`) : null) : null),
      h('button', { class: 'close', type: 'button', 'aria-label': 'Close', on: { click: () => dlg.close() } }, '×')),
    existing?.review_note && existing.status === 'draft' ? h('p', { class: 'banner returned' }, h('strong', null, 'Sent back: '), existing.review_note) : null,
    existing?.status === 'lost' ? h('p', { class: 'banner returned' }, h('strong', null, 'Lost: '), existing.review_note) : null,
    form,
    history.length ? h('section', { class: 'doc-history' }, h('h3', null, 'History'),
      h('ol', { class: 'timeline' }, history.map((e) => h('li', { class: 'ev' },
        h('div', { class: 'ev-head' }, h('strong', null, EVENT[e.action] ?? e.action), h('span', null, `${e.actor_name}, ${formatDateTime(e.at)}`)),
        e.note ? h('p', { class: 'ev-note' }, e.note) : null)))) : null,
  ]);
  document.body.append(dlg);
  drawLines();
  drawCosts();
  drawActions();
  dirty = !existing;
  dlg.showModal();
}

const EVENT: Record<string, string> = {
  created: 'Created', edited: 'Saved', asked_ok: 'Sent for a Management OK', approved: 'OK given', sent_back: 'Sent back',
  converted: 'Proforma made', lost: 'Marked lost',
};

/** A small dialog asking for a reason; resolves null when cancelled. */
function askNote(title: string, lede: string): Promise<string | null> {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'small-dialog', 'aria-label': title });
    const input = h('textarea', { name: 'note', rows: 3, maxlength: 2000, required: true });
    let result: string | null = null;
    const form: HTMLFormElement = h('form', { on: { submit: (e: Event) => { e.preventDefault(); result = input.value.trim(); if (result) dlg.close(); } } },
      h('h2', null, title), h('p', null, lede), field('Reason', input),
      h('div', { class: 'row' }, h('button', { class: 'primary', type: 'submit' }, title), h('button', { class: 'ghost', type: 'button', on: { click: () => dlg.close() } }, 'Back')));
    dlg.append(form);
    dlg.addEventListener('close', () => { dlg.remove(); resolve(result || null); });
    document.body.append(dlg);
    dlg.showModal();
  });
}

/** Reloads the data and resolves with the context the page was redrawn with. */
function refreshed(ctx: Ctx): Promise<Ctx> {
  return new Promise((resolve, reject) => {
    const take = (e: Event) => resolve((e as CustomEvent<Ctx>).detail);
    document.addEventListener('desk:data', take, { once: true });
    ctx.refresh().catch((err) => { document.removeEventListener('desk:data', take); reject(err); });
  });
}
