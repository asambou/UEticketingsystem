// Contracts and debts: NAWEC O&M spare parts, monthly O&M, tenders and old
// debts (weekly report part 2, migration 017). One section per register,
// totals per currency, and a form to add a row or update what has been paid.
import { h, field, options, formValues } from '../dom';
import { formatDate, newId } from '../domain';
import { CURRENCIES, money } from '../invoicing';
import { REGISTERS, balance, registerRows, registerTotals, type RegisterInfo } from '../registers';
import type { Ctx } from '../app';
import { askReason } from './weekly';
import type { Register, SalesAccount, SalesAccountInput } from '../types';

let shown: Register | 'all' = 'all';

export function registersPage(ctx: Ctx) {
  const sales = ctx.snap.sales!;
  const write = sales.level === 'write';
  const pick = h('select', { 'aria-label': 'Show register', on: { change: (e: Event) => { shown = (e.target as HTMLSelectElement).value as Register | 'all'; ctx.render(); } } },
    options(['all', ...REGISTERS.map((r) => r.key)], shown, undefined, { all: 'All registers', ...Object.fromEntries(REGISTERS.map((r) => [r.key, r.label])) }));
  return h('div', { class: 'registers' },
    h('div', { class: 'page-actions no-print' },
      h('label', { class: 'field inline' }, h('span', null, 'Show'), pick),
      h('button', { class: 'ghost', type: 'button', on: { click: () => window.print() } }, 'Print')),
    REGISTERS.filter((r) => shown === 'all' || shown === r.key).map((info) => registerSection(ctx, info, write)));
}

function totalsLine(rows: SalesAccount[]) {
  const t = registerTotals(rows);
  if (!t.length) return h('p', { class: 'empty' }, 'Nothing recorded yet.');
  return h('p', { class: 'register-totals' }, t.map((x) => h('span', null,
    h('strong', null, `${x.currency} balance ${money(x.balance)}`), ` of ${money(x.amount)}, ${money(x.paid)} paid`)));
}

function registerSection(ctx: Ctx, info: RegisterInfo, write: boolean) {
  const all = ctx.snap.sales!.accounts;
  const groups = info.categories ? info.categories.map((c) => ({ title: c, rows: registerRows(all, info.key, c) })) : [{ title: '', rows: registerRows(all, info.key) }];
  const everything = registerRows(all, info.key);
  return h('section', { class: 'panel register' },
    h('div', { class: 'register-head' },
      h('h2', null, info.label),
      write ? h('button', { class: 'ghost no-print', type: 'button', on: { click: () => openAccount(ctx, info, null) } }, 'Add row') : null),
    h('p', { class: 'small' }, info.lede),
    totalsLine(everything),
    groups.map((g) => g.rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'tickets' },
      g.title ? h('caption', null, g.title) : null,
      h('thead', null, h('tr', null, columns(info).map((c) => h('th', { scope: 'col', class: c.n ? 'n' : undefined }, c.label)))),
      h('tbody', null, g.rows.map((r) => h('tr', { class: r.cancelled ? 'cancelled' : undefined }, columns(info).map((c, i) => h('td', { class: c.n ? 'n' : undefined },
        i === 0 ? h('button', { class: 'link', type: 'button', on: { click: () => openAccount(ctx, info, r) } }, c.value(r) || 'Open') : c.value(r),
        i === 1 && r.cancelled ? h('span', { class: 'sub' }, `Cancelled: ${r.cancelled_reason}`) : null))))))) : null));
}

interface Col { label: string; n?: boolean; value(r: SalesAccount): string }
function columns(info: RegisterInfo): Col[] {
  const amt = (r: SalesAccount) => money(r.amount, r.currency);
  const cols: Col[] = [];
  if (info.key === 'monthly_om') cols.push({ label: 'Invoice', value: (r) => r.reference }, { label: 'Month', value: (r) => r.description },
    { label: 'Other amount', n: true, value: (r) => (r.fx_amount !== null ? money(r.fx_amount, r.fx_currency ?? '') : '') });
  else if (info.key === 'old_debts') cols.push({ label: 'Customer', value: (r) => r.customer }, { label: 'Item', value: (r) => r.description },
    { label: 'Qty', n: true, value: (r) => (r.qty !== null ? String(r.qty) : '') }, { label: 'Unit price', n: true, value: (r) => (r.unit_price !== null ? money(r.unit_price) : '') });
  else cols.push({ label: info.key === 'tenders' ? 'Date' : 'Ref', value: (r) => (info.key === 'tenders' ? (r.entry_date ? formatDate(r.entry_date) : '') : r.reference) },
    { label: 'Description', value: (r) => r.description }, { label: 'Customer', value: (r) => r.customer });
  cols.push({ label: info.key === 'tenders' ? 'Amount won' : 'Amount', n: true, value: amt },
    { label: 'Paid', n: true, value: (r) => money(r.paid) },
    { label: 'Balance', n: true, value: (r) => money(balance(r)) });
  if (info.status) cols.push({ label: 'Status', value: (r) => r.status });
  return cols;
}

/** Add a row (row null) or open one: edit when allowed, with its history. */
function openAccount(ctx: Ctx, info: RegisterInfo, row: SalesAccount | null) {
  const write = ctx.snap.sales!.level === 'write' && !row?.cancelled;
  const v: Partial<SalesAccountInput> = row ?? { ...info.defaults };
  const dis = !write;
  const num = (name: string, value: number | null | undefined, required = false) =>
    h('input', { name, type: 'number', min: '0', step: 'any', value: value === null || value === undefined ? '' : String(value), required, disabled: dis });
  const dlg = h('dialog', { class: 'account-dialog', 'aria-label': info.label });
  const form: HTMLFormElement = h('form', { class: 'grid-form', on: { submit: (e: Event) => {
    e.preventDefault();
    const f = formValues(form);
    const n = (k: string) => (f[k] === undefined || f[k] === '' ? null : Number(f[k]));
    const input: SalesAccountInput = {
      register: info.key, entry_date: f.entry_date || null, reference: f.reference ?? '', customer: f.customer ?? '', description: f.description ?? '',
      category: f.category ?? '', qty: n('qty'), unit_price: n('unit_price'), amount: n('amount') ?? 0, currency: f.currency || 'GMD',
      fx_amount: n('fx_amount'), fx_currency: n('fx_amount') === null ? null : f.fx_currency || null, paid: n('paid') ?? 0, status: f.status ?? '', note: f.note ?? '',
    };
    void ctx.run(form, async () => {
      await ctx.backend.sales.saveAccount(row?.id ?? newId(), row?.version ?? null, input);
      dlg.close();
      ctx.toast(row ? 'Row updated.' : 'Row added.');
      await ctx.refresh();
    });
  } } },
    h('h2', { class: 'wide' }, row ? `${info.label}: ${row.description}` : `Add to ${info.label}`),
    row?.cancelled ? h('p', { class: 'banner info wide' }, `Cancelled by ${row.updated_by_name ?? ''}: ${row.cancelled_reason}`) : null,
    info.date ? field('Date', h('input', { name: 'entry_date', type: 'date', value: v.entry_date ?? '', disabled: dis })) : null,
    info.reference ? field(info.reference, h('input', { name: 'reference', maxlength: 100, value: v.reference ?? '', disabled: dis })) : null,
    info.categories ? field('Category', h('select', { name: 'category', disabled: dis }, options(info.categories, v.category ?? info.categories[0]))) : null,
    info.customer ? field('Customer', h('input', { name: 'customer', maxlength: 200, value: v.customer ?? '', disabled: dis })) : null,
    field(info.key === 'monthly_om' ? 'Month' : info.key === 'old_debts' ? 'Item' : 'Description', h('input', { name: 'description', maxlength: 500, required: true, value: v.description ?? '', disabled: dis }), undefined, true),
    info.qty ? field('Quantity', num('qty', v.qty)) : null,
    info.qty ? field('Unit price', num('unit_price', v.unit_price), 'With quantity, the amount is worked out') : null,
    field(info.key === 'tenders' ? 'Amount won' : info.key === 'monthly_om' ? 'Amount to be paid' : 'Amount', num('amount', v.amount, !info.qty)),
    field('Currency', h('select', { name: 'currency', disabled: dis }, options(CURRENCIES, v.currency ?? 'GMD'))),
    info.fx ? field('Invoiced amount', num('fx_amount', v.fx_amount), 'For example the euro amount') : null,
    info.fx ? field('Invoiced in', h('select', { name: 'fx_currency', disabled: dis }, options(CURRENCIES, v.fx_currency ?? 'EUR'))) : null,
    field('Paid so far', num('paid', v.paid ?? 0), 'The running total, in the same currency as the amount'),
    info.status ? field('Status', h('input', { name: 'status', maxlength: 300, value: v.status ?? '', disabled: dis, placeholder: 'ETA, delivered, follow up ...' }), undefined, true) : null,
    field('Note', h('textarea', { name: 'note', rows: 2, maxlength: 1000, disabled: dis }, v.note ?? ''), undefined, true),
    row ? history(ctx, row) : null,
    h('div', { class: 'row wide' },
      write ? h('button', { class: 'primary', type: 'submit' }, row ? 'Save changes' : 'Add row') : null,
      write && row ? h('button', { class: 'ghost', type: 'button', on: { click: () => void ctx.run(form, async () => {
        const reason = await askReason('Cancel this row', 'The row stays listed, marked cancelled, and is no longer counted.', 'Cancel the row');
        if (!reason) return;
        await ctx.backend.sales.cancelAccount(row.id, row.version, reason);
        dlg.close();
        ctx.toast('Row cancelled.');
        await ctx.refresh();
      }) } }, 'Cancel row') : null,
      h('button', { class: 'ghost', type: 'button', on: { click: () => dlg.close() } }, 'Close')));
  dlg.append(form);
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

function history(ctx: Ctx, row: SalesAccount) {
  const ev = ctx.snap.sales!.accountEvents.filter((e) => e.account_id === row.id).sort((a, b) => b.id - a.id);
  if (!ev.length) return null;
  const describe = (e: (typeof ev)[number]) => {
    if (e.action === 'added') return 'Added';
    if (e.action === 'cancelled') return `Cancelled: ${String(e.before?.reason ?? '')}`;
    const changed = Object.keys(e.after ?? {}).filter((k) => JSON.stringify(e.before?.[k]) !== JSON.stringify(e.after?.[k]));
    return changed.map((k) => `${k.replace('_', ' ')} ${String(e.before?.[k] ?? '') || 'blank'} to ${String(e.after?.[k] ?? '') || 'blank'}`).join('; ') || 'Saved with no change';
  };
  return h('details', { class: 'wide history' }, h('summary', null, `History (${ev.length})`),
    h('ul', null, ev.map((e) => h('li', null, `${formatDate(e.at.slice(0, 10))}, ${e.by_name}: ${describe(e)}`))));
}

