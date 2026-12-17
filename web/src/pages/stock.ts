// Stock (migration 018): levels per store, every stock ID and its history,
// and the stores and products. The store admin receives, moves, issues and
// counts here; tickets, invoices and cash sales take stock out on their own.
import { h, field, options, formValues } from '../dom';
import { formatDate, newId } from '../domain';
import { money } from '../invoicing';
import { MOVE_LABEL, lotLeft, lotWhere, stockLevels } from '../stock';
import type { Ctx } from '../app';
import type { StockData, StockLot, StockMove, StockProduct, StockStore } from '../types';

let search = '';
let idSearch = '';

const storeName = (d: StockData, id: string | null) => d.stores.find((s) => s.id === id)?.name ?? '';
const fmtQty = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, ''));

// Stock levels -----------------------------------------------------------------------------
export function stockPage(ctx: Ctx) {
  const d = ctx.snap.stock!;
  const write = d.level === 'write';
  const stores = d.stores.filter((s) => s.active);
  const levels = stockLevels(d).filter((l) => !search || l.product.name.toLowerCase().includes(search.toLowerCase()));
  const open = d.warnings.filter((w) => !w.resolved);
  const box = h('input', { type: 'search', value: search, placeholder: 'Search products', 'aria-label': 'Search products',
    on: { input: (e: Event) => { search = (e.target as HTMLInputElement).value; ctx.render(); (document.querySelector('[aria-label="Search products"]') as HTMLInputElement | null)?.focus(); } } });
  const table = (title: string, rows: typeof levels) => rows.length ? h('section', { class: 'panel' },
    h('h2', null, title),
    h('div', { class: 'table-wrap' }, h('table', { class: 'tickets stock-levels' },
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Product'), stores.map((s) => h('th', { scope: 'col', class: 'n' }, s.name)),
        h('th', { scope: 'col', class: 'n' }, 'Total'), h('th', { scope: 'col', class: 'n' }, 'Stock IDs'))),
      h('tbody', null, rows.map((l) => h('tr', { class: l.low ? 'low' : undefined },
        h('th', { scope: 'row' }, h('button', { class: 'link', type: 'button', on: { click: () => { idSearch = l.product.name; ctx.go('stock-ids'); } } }, l.product.name),
          h('span', { class: 'sub' }, `${l.product.unit}, ${l.product.tracking === 'unit' ? 'one ID per unit' : 'one ID per batch'}${l.low ? `, at or below reorder level ${fmtQty(l.product.reorder_level)}` : ''}`)),
        stores.map((s) => h('td', { class: 'n' }, l.byStore[s.id] ? fmtQty(l.byStore[s.id]) : '')),
        h('td', { class: 'n strong' }, fmtQty(l.total)), h('td', { class: 'n' }, l.ids ? String(l.ids) : ''))))))) : null;
  const held = (l: (typeof levels)[number]) => l.total > 0 || l.low || !!search;
  return h('div', { class: 'stock' },
    h('div', { class: 'page-actions no-print' },
      box,
      write ? h('button', { class: 'primary', type: 'button', on: { click: () => receiveDialog(ctx) } }, 'Receive stock') : null,
      write ? h('button', { class: 'ghost', type: 'button', on: { click: () => moveDialog(ctx, 'transfer') } }, 'Move between stores') : null,
      write ? h('button', { class: 'ghost', type: 'button', on: { click: () => moveDialog(ctx, 'issue') } }, 'Issue') : null,
      write ? h('button', { class: 'ghost', type: 'button', on: { click: () => moveDialog(ctx, 'ticket') } }, 'Issue to a ticket') : null,
      write ? h('button', { class: 'ghost', type: 'button', on: { click: () => moveDialog(ctx, 'count') } }, 'Count') : null),
    open.length ? h('section', { class: 'panel warn-panel' },
      h('h2', null, `Needs checking (${open.length})`),
      h('p', { class: 'small' }, 'An approved invoice listed stock that was not there. The invoice went ahead; check the stock IDs and correct the count if needed.'),
      h('ul', { class: 'warnings' }, open.map((w) => h('li', null, `${formatDate(w.at.slice(0, 10))}: ${w.message}`,
        write ? h('button', { class: 'link', type: 'button', on: { click: () => void ctx.run(document.body, async () => { await ctx.backend.stock.resolveWarning(w.id); ctx.toast('Marked as checked.'); await ctx.refresh(); }) } }, 'Mark checked') : null)))) : null,
    table('Energy materials', levels.filter((l) => l.product.category === 'energy' && held(l))),
    table('Commodities', levels.filter((l) => l.product.category === 'commodities' && held(l))),
    levels.some(held) ? null : h('p', { class: 'empty' }, write ? 'No stock yet. Choose Receive stock to enter what is in the stores.' : 'No stock recorded yet.'),
    h('p', { class: 'small' }, 'Products with nothing in stock are hidden; search to find one. The list of products and stores is on the Stores and products tab.'));
}

function receiveDialog(ctx: Ctx) {
  const d = ctx.snap.stock!;
  const products = d.products.filter((p) => p.active).sort((a, b) => a.name.localeCompare(b.name));
  const main = d.stores.find((s) => s.is_main)!;
  const productInput = h('input', { name: 'product', list: 'stock-products', required: true, autocomplete: 'off' });
  const serials = h('textarea', { name: 'serials', rows: 3, placeholder: 'One per line, optional' });
  const serialField = field('Maker serial numbers', serials, 'For units: one per line, in the order the IDs are given');
  const sync = () => { const p = products.find((x) => x.name === productInput.value); serialField.hidden = p?.tracking !== 'unit'; };
  productInput.addEventListener('input', sync);
  dialog(ctx, 'Receive stock', 'Each unit gets its own stock ID; a bulk product gets one ID for the batch. Write the IDs on the items.', [
    field('Product', productInput, undefined, true),
    h('datalist', { id: 'stock-products' }, products.map((p) => h('option', { value: p.name }))),
    field('Store', h('select', { name: 'store' }, options(d.stores.filter((s) => s.active).map((s) => s.id), main.id, undefined, Object.fromEntries(d.stores.map((s) => [s.id, s.name]))))),
    field('Quantity', h('input', { name: 'qty', type: 'number', min: '0', step: 'any', required: true })),
    field('Unit cost', h('input', { name: 'unit_cost', type: 'number', min: '0', step: 'any' }), 'Optional, in GMD'),
    field('Supplier', h('input', { name: 'supplier', maxlength: 200 })),
    serialField,
    field('Note', h('input', { name: 'note', maxlength: 500 }), undefined, true),
  ], 'Receive', async (f) => {
    const p = products.find((x) => x.name === f.product);
    if (!p) throw new Error('Choose a product from the list, or add it on the Stores and products tab');
    const lots = await ctx.backend.stock.receive(p.id, f.store, Number(f.qty), f.unit_cost ? Number(f.unit_cost) : null,
      (f.serials ?? '').split('\n').map((x) => x.trim()).filter(Boolean), f.supplier ?? '', f.note ?? '');
    const codes = lots.map((l) => l.code);
    ctx.toast(codes.length === 1 ? `Received. Stock ID ${codes[0]}.` : `Received ${codes.length} units: ${codes[0]} to ${codes[codes.length - 1]}.`);
  }, () => sync());
}

function moveDialog(ctx: Ctx, kind: 'transfer' | 'issue' | 'ticket' | 'count') {
  const d = ctx.snap.stock!;
  const storeOpts = (sel: string) => options(d.stores.filter((s) => s.active).map((s) => s.id), sel, undefined, Object.fromEntries(d.stores.map((s) => [s.id, s.name])));
  const main = d.stores.find((s) => s.is_main)!.id;
  const codes = h('input', { name: 'codes', required: true, placeholder: 'UG000012, UG000014-UG000016', autocomplete: 'off' });
  const hint = h('p', { class: 'small wide', 'aria-live': 'polite' });
  codes.addEventListener('input', () => { hint.textContent = describeCodes(d, codes.value); });
  const qty = field(kind === 'count' ? 'Counted' : 'Quantity', h('input', { name: 'qty', type: 'number', min: '0', step: 'any' }), kind === 'count' ? undefined : 'Only for a batch ID; units are one each');
  const open = ctx.snap.tickets.filter((t) => !['Closed', 'Cancelled'].includes(t.status));
  const titles = { transfer: 'Move between stores', issue: 'Issue stock', ticket: 'Issue to a ticket', count: 'Count a stock ID' };
  const ledes = {
    transfer: 'Moves stock IDs from one store to another.',
    issue: 'For stock that leaves for another reason: own use, damaged, sample. It is recorded with the reason.',
    ticket: 'Records the stock as used on the ticket and takes it out. An invoice that lists the same IDs later does not take them again.',
    count: 'Sets what one stock ID holds in one store after a count. The difference is recorded with the reason.',
  };
  dialog(ctx, titles[kind], ledes[kind], [
    field(kind === 'count' ? 'Stock ID' : 'Stock IDs', codes, kind === 'count' ? undefined : 'Several units: separate with commas, or give a range', true),
    hint,
    kind === 'ticket' ? field('Ticket', h('select', { name: 'ticket', required: true }, options(open.map((t) => t.id), '', 'Choose a ticket',
      Object.fromEntries(open.map((t) => [t.id, `${t.number}: ${t.title} (${t.customer})`])))), undefined, true) : null,
    kind === 'transfer' ? field('From', h('select', { name: 'from' }, storeOpts(main))) : null,
    kind === 'transfer' ? field('To', h('select', { name: 'to' }, storeOpts(d.stores.find((s) => !s.is_main && s.active)?.id ?? main))) : null,
    kind === 'count' ? field('Store', h('select', { name: 'store' }, storeOpts(main))) : null,
    qty,
    field(kind === 'issue' || kind === 'count' ? 'Reason' : 'Note', h('input', { name: 'note', maxlength: 500, required: kind === 'issue' || kind === 'count' }), undefined, true),
  ], titles[kind].split(' ')[0] === 'Count' ? 'Save count' : titles[kind], async (f) => {
    const q = f.qty ? Number(f.qty) : null;
    if (kind === 'transfer') ctx.toast(`${await ctx.backend.stock.transfer(f.codes, q, f.from, f.to, f.note ?? '')} moved.`);
    if (kind === 'issue') ctx.toast(`${await ctx.backend.stock.issue(f.codes, q, f.note)} issued.`);
    if (kind === 'ticket') ctx.toast(`${await ctx.backend.stock.useOnTicket(f.ticket, f.codes, q)} recorded on the ticket.`);
    if (kind === 'count') {
      if (q === null) throw new Error('Enter what was counted (zero or more)');
      const diff = await ctx.backend.stock.count(f.codes, f.store, q, f.note);
      ctx.toast(diff === 0 ? 'Count matches. Nothing changed.' : `Count saved: ${diff > 0 ? '+' : ''}${fmtQty(diff)}.`);
    }
  });
}

/** A line under the stock ID box: what the IDs are and where they are. */
function describeCodes(d: StockData, text: string): string {
  const parts = text.toUpperCase().split(/[\s,;/]+/).filter(Boolean);
  if (parts.length !== 1 || parts[0].includes('-')) return parts.length > 1 ? `${parts.length} entries` : '';
  const lot = d.lots.find((l) => l.code === parts[0]);
  if (!lot) return parts[0].length >= 8 ? 'No stock ID with that number.' : '';
  const p = d.products.find((x) => x.id === lot.product_id)!;
  const where = lotWhere(d, lot.id).map((w) => `${fmtQty(w.qty)} in ${storeName(d, w.store)}`).join(', ');
  return `${p.name}: ${where || 'out of stock'}`;
}

// Stock IDs ------------------------------------------------------------------------------------
export function stockIdsPage(ctx: Ctx) {
  const d = ctx.snap.stock!;
  const q = idSearch.trim().toLowerCase();
  const product = (l: StockLot) => d.products.find((p) => p.id === l.product_id)!;
  const rows = d.lots.filter((l) => !q || l.code.toLowerCase().includes(q) || l.serial.toLowerCase().includes(q) || product(l).name.toLowerCase().includes(q))
    .sort((a, b) => b.code.localeCompare(a.code)).slice(0, 300);
  const box = h('input', { type: 'search', value: idSearch, placeholder: 'Stock ID, serial or product', 'aria-label': 'Search stock IDs',
    on: { input: (e: Event) => { idSearch = (e.target as HTMLInputElement).value; ctx.render(); (document.querySelector('[aria-label="Search stock IDs"]') as HTMLInputElement | null)?.focus(); } } });
  return h('div', { class: 'stock' },
    h('div', { class: 'page-actions no-print' }, box),
    rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'tickets' },
      h('thead', null, h('tr', null, ['Stock ID', 'Product', 'Serial', 'Where now', 'Received'].map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', null, rows.map((l) => {
        const where = lotWhere(d, l.id);
        const p = product(l);
        return h('tr', { class: where.length ? undefined : 'cancelled' },
          h('td', null, h('button', { class: 'link mono-id', type: 'button', on: { click: () => lotDialog(ctx, l.id) } }, l.code)),
          h('td', null, p.name), h('td', null, l.serial),
          h('td', null, where.length ? where.map((w) => `${fmtQty(w.qty)} ${p.unit} in ${storeName(d, w.store)}`).join(', ') : lastOut(ctx, l.id)),
          h('td', null, formatDate(l.received_at.slice(0, 10)), h('span', { class: 'sub' }, `${fmtQty(l.qty_received)} ${p.unit}${l.supplier ? `, ${l.supplier}` : ''}`)));
      })))) : h('p', { class: 'empty' }, d.lots.length ? 'No stock ID matches.' : 'No stock received yet.'),
    rows.length === 300 ? h('p', { class: 'small' }, 'Showing the newest 300. Search to narrow the list.') : null);
}

function lastOut(ctx: Ctx, lotId: string): string {
  const m = [...ctx.snap.stock!.moves].reverse().find((x) => x.lot_id === lotId && x.from_store && !x.to_store);
  return m ? `Out: ${moveText(ctx, m)}` : 'Out';
}

function moveText(ctx: Ctx, m: StockMove): string {
  const t = m.ticket_id ? ctx.snap.tickets.find((x) => x.id === m.ticket_id) : null;
  const doc = m.document_id ? ctx.snap.invoicing?.documents.find((x) => x.id === m.document_id) : null;
  const bits = [MOVE_LABEL[m.kind], t ? t.number : '', doc ? doc.number : '', m.note && !m.note.startsWith('Ticket ') && !m.note.startsWith('Invoice ') ? m.note : ''];
  return bits.filter(Boolean).join(', ');
}

function lotDialog(ctx: Ctx, lotId: string) {
  const d = ctx.snap.stock!;
  const l = d.lots.find((x) => x.id === lotId)!;
  const p = d.products.find((x) => x.id === l.product_id)!;
  const write = d.level === 'write';
  const moves = d.moves.filter((m) => m.lot_id === lotId).sort((a, b) => a.id - b.id);
  const main = d.stores.find((s) => s.is_main)!.id;
  const dlg = h('dialog', { class: 'account-dialog', 'aria-label': `Stock ID ${l.code}` });
  const body = h('div', { class: 'grid-form' },
    h('h2', { class: 'wide' }, `${l.code}: ${p.name}`),
    h('p', { class: 'wide' }, [`Received ${formatDate(l.received_at.slice(0, 10))} by ${l.received_by_name}: ${fmtQty(l.qty_received)} ${p.unit}`,
      l.unit_cost !== null ? `, ${money(l.unit_cost, 'GMD')} each` : '', l.serial ? `. Serial ${l.serial}` : '', l.supplier ? `. From ${l.supplier}` : '', '.'].join('')),
    h('p', { class: 'wide strong' }, `Now: ${fmtQty(lotLeft(d.moves, l.id))} ${p.unit} in stock`),
    h('div', { class: 'table-wrap wide' }, h('table', { class: 'tickets' },
      h('thead', null, h('tr', null, ['Date', 'What', 'Qty', 'Store', 'By', ''].map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', null, moves.map((m) => {
        const row: HTMLElement = h('tr', null,
          h('td', null, formatDate(m.at.slice(0, 10))),
          h('td', null, moveText(ctx, m), m.billed_document_id ? h('span', { class: 'sub' }, `Billed on ${ctx.snap.invoicing?.documents.find((x) => x.id === m.billed_document_id)?.number ?? 'an invoice'}`) : null,
            m.returned_by_move ? h('span', { class: 'sub' }, 'Returned') : null),
          h('td', null, `${m.to_store && !m.from_store ? '+' : m.from_store && !m.to_store ? '-' : ''}${fmtQty(m.qty)}`),
          h('td', null, m.from_store && m.to_store ? `${storeName(d, m.from_store)} to ${storeName(d, m.to_store)}` : storeName(d, m.to_store ?? m.from_store)),
          h('td', null, m.by_name),
          h('td', null, write && ['ticket', 'issue'].includes(m.kind) && !m.returned_by_move && !m.billed_document_id ? h('button', { class: 'link', type: 'button', on: { click: () => void ctx.run(row, async () => {
            await ctx.backend.stock.returnMove(m.id, m.from_store ?? main, 'Returned to store');
            dlg.close();
            ctx.toast(`Returned to ${storeName(d, m.from_store ?? main)}.`);
            await ctx.refresh();
          }) } }, 'Return') : null));
        return row;
      })))),
    h('div', { class: 'row wide' }, h('button', { class: 'ghost', type: 'button', on: { click: () => dlg.close() } }, 'Close')));
  dlg.append(body);
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

// Stores and products ---------------------------------------------------------------------------
export function stockSetupPage(ctx: Ctx) {
  const d = ctx.snap.stock!;
  const write = d.level === 'write';
  const units = (ctx.snap.lists.unit ?? []).map((u) => u.value);
  return h('div', { class: 'stock' },
    h('section', { class: 'panel' },
      h('div', { class: 'register-head' }, h('h2', null, 'Stores'),
        write ? h('button', { class: 'ghost', type: 'button', on: { click: () => storeDialog(ctx, null) } }, 'Add store') : null),
      h('ul', { class: 'plain-list' }, d.stores.map((s) => h('li', null,
        write ? h('button', { class: 'link', type: 'button', on: { click: () => storeDialog(ctx, s.id) } }, s.name) : h('strong', null, s.name),
        s.is_main ? h('span', { class: 'sub' }, 'Main store: stock taken out automatically comes from here first') : null,
        storeFacts(s) ? h('span', { class: 'sub' }, storeFacts(s)) : null,
        !s.active ? h('span', { class: 'sub' }, 'Closed') : null)))),
    h('section', { class: 'panel' },
      h('div', { class: 'register-head' }, h('h2', null, 'Products'),
        write ? h('button', { class: 'ghost', type: 'button', on: { click: () => productDialog(ctx, null, units) } }, 'Add product') : null),
      h('p', { class: 'small' }, 'Everything on the materials list is a product here, and new materials are added automatically. Add commodities and other products here.'),
      h('div', { class: 'table-wrap' }, h('table', { class: 'tickets' },
        h('thead', null, h('tr', null, ['Product', 'Unit', 'Kind', 'Stock IDs', 'Reorder level'].map((c) => h('th', { scope: 'col' }, c)))),
        h('tbody', null, [...d.products].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name)).map((p) => h('tr', { class: p.active ? undefined : 'cancelled' },
          h('td', null, write ? h('button', { class: 'link', type: 'button', on: { click: () => productDialog(ctx, p, units) } }, p.name) : p.name),
          h('td', null, p.unit), h('td', null, p.category === 'energy' ? 'Energy' : 'Commodities'),
          h('td', null, p.tracking === 'unit' ? 'One per unit' : 'One per batch'),
          h('td', null, p.reorder_level ? fmtQty(p.reorder_level) : ''))))))));
}

/** One line about a store: who is in charge, how to reach them, where, when open. */
function storeFacts(s: StockStore): string {
  const who = [s.keeper_name, s.keeper_email, s.phone].filter(Boolean).join(', ');
  return [who && `In charge: ${who}`, s.location, s.hours && `Open ${s.hours}`].filter(Boolean).join('. ');
}

function storeDialog(ctx: Ctx, id: string | null) {
  const s = id ? ctx.snap.stock!.stores.find((x) => x.id === id)! : null;
  dialog(ctx, s ? `Store: ${s.name}` : 'Add a store', 'A store is a place stock is kept. A store can be closed once it is empty; the main store stays open.', [
    field('Name', h('input', { name: 'name', maxlength: 80, required: true, value: s?.name ?? '' }), undefined, true),
    field('Person in charge', h('input', { name: 'keeper_name', maxlength: 120, value: s?.keeper_name ?? '' })),
    field('Their email', h('input', { name: 'keeper_email', type: 'email', maxlength: 200, value: s?.keeper_email ?? '' })),
    field('Phone', h('input', { name: 'phone', maxlength: 40, value: s?.phone ?? '' })),
    field('Opening hours', h('input', { name: 'hours', maxlength: 120, value: s?.hours ?? '', placeholder: 'For example 24/7, or Mon to Sat 8:00 to 18:00' })),
    field('Location', h('input', { name: 'location', maxlength: 200, value: s?.location ?? '' }), undefined, true),
    s && !s.is_main ? field('Open', h('select', { name: 'active' }, options(['yes', 'no'], s.active ? 'yes' : 'no', undefined, { yes: 'Open', no: 'Closed' }))) : null,
  ], s ? 'Save store' : 'Add store', async (f) => {
    const sid = id ?? newId();
    await ctx.backend.stock.saveStore(sid, f.name, (f.active ?? 'yes') === 'yes');
    await ctx.backend.stock.saveStoreDetails(sid, { location: f.location ?? '', keeper_name: f.keeper_name ?? '', keeper_email: f.keeper_email ?? '', phone: f.phone ?? '', hours: f.hours ?? '' });
    ctx.toast(s ? 'Store saved.' : 'Store added.');
  });
}

function productDialog(ctx: Ctx, p: StockProduct | null, units: string[]) {
  const hasIds = !!p && ctx.snap.stock!.lots.some((l) => l.product_id === p.id);
  dialog(ctx, p ? `Product: ${p.name}` : 'Add a product', 'How it is counted cannot change once it has stock IDs.', [
    field('Name', h('input', { name: 'name', maxlength: 120, required: true, value: p?.name ?? '', readonly: !!p?.catalogue_name }), p?.catalogue_name ? 'From the materials list' : undefined, true),
    field('Unit', h('select', { name: 'unit' }, options(units.length ? units : ['Unit', 'Piece', 'Kg', 'Litre'], p?.unit ?? 'Unit'))),
    field('Kind', h('select', { name: 'category' }, options(['energy', 'commodities'], p?.category ?? 'energy', undefined, { energy: 'Energy', commodities: 'Commodities' }))),
    field('Stock IDs', h('select', { name: 'tracking', disabled: hasIds }, options(['unit', 'batch'], p?.tracking ?? 'unit', undefined, { unit: 'One per unit', batch: 'One per batch' }))),
    field('Reorder level', h('input', { name: 'reorder_level', type: 'number', min: '0', step: 'any', value: String(p?.reorder_level ?? 0) }), 'Flag the product when stock falls to this'),
    p ? field('In use', h('select', { name: 'active' }, options(['yes', 'no'], p.active ? 'yes' : 'no', undefined, { yes: 'Yes', no: 'No longer stocked' }))) : null,
  ], p ? 'Save product' : 'Add product', async (f) => {
    await ctx.backend.stock.saveProduct(p?.id ?? newId(), { name: f.name, unit: f.unit, category: f.category as StockProduct['category'],
      tracking: (f.tracking ?? p?.tracking) as StockProduct['tracking'], reorder_level: Number(f.reorder_level) || 0, active: (f.active ?? 'yes') === 'yes' });
    ctx.toast(p ? 'Product saved.' : 'Product added.');
  });
}

/** A small form dialog: runs save with the form values, then refreshes. */
function dialog(ctx: Ctx, title: string, lede: string, fields: (HTMLElement | null)[], submit: string, save: (f: Record<string, string>) => Promise<void>, after?: () => void) {
  const dlg = h('dialog', { class: 'account-dialog', 'aria-label': title });
  const form: HTMLFormElement = h('form', { class: 'grid-form', on: { submit: (e: Event) => {
    e.preventDefault();
    void ctx.run(form, async () => { await save(formValues(form)); dlg.close(); await ctx.refresh(); });
  } } },
    h('h2', { class: 'wide' }, title), h('p', { class: 'small wide' }, lede), fields,
    h('div', { class: 'row wide' }, h('button', { class: 'primary', type: 'submit' }, submit), h('button', { class: 'ghost', type: 'button', on: { click: () => dlg.close() } }, 'Close')));
  dlg.append(form);
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  after?.();
}
