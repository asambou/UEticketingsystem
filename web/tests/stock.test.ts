import { beforeEach, describe, expect, it } from 'vitest';
import { compactCodes, invoiceLinesFor, lotLeft, parseCodes, stockLevels } from '../src/stock';
import { demoBackend } from '../src/backend/demo';
import { startApp } from '../src/app';
import type { StockMove } from '../src/types';

const mv = (lot: string, qty: number, from: string | null, to: string | null) => ({ lot_id: lot, qty, from_store: from, to_store: to } as StockMove);

describe('stock figures', () => {
  it('reads ID lists and ranges like the database', () => {
    expect(parseCodes('ug000012, UG000014-UG000016')).toEqual(['UG000012', 'UG000014', 'UG000015', 'UG000016']);
    expect(() => parseCodes('UG12')).toThrow(/not a stock ID/);
    expect(() => parseCodes('UG000010-UG000001')).toThrow(/not valid/);
    expect(compactCodes(['UG000003', 'UG000001', 'UG000002', 'UG000007', 'UG000009'])).toEqual(['UG000001-UG000003', 'UG000007', 'UG000009']);
  });

  it('sums moves per store and per product', () => {
    const moves = [mv('a', 1, null, 'main'), mv('a', 1, 'main', 'b2'), mv('b', 100, null, 'main'), mv('b', 30, 'main', null)];
    expect([lotLeft(moves, 'a', 'main'), lotLeft(moves, 'a', 'b2'), lotLeft(moves, 'b')]).toEqual([0, 1, 70]);
    const levels = stockLevels({ stores: [{ id: 'main' }, { id: 'b2' }] as never, moves,
      products: [{ id: 'p1', active: true, reorder_level: 0 }, { id: 'p2', active: true, reorder_level: 80 }] as never,
      lots: [{ id: 'a', product_id: 'p1' }, { id: 'b', product_id: 'p2' }] as never });
    expect(levels.map((l) => [l.total, l.ids, l.low, l.byStore])).toEqual([[1, 1, false, { b2: 1 }], [70, 1, true, { main: 70 }]]);
  });

  it('turns stock IDs into invoice lines, one per product', () => {
    const data = { products: [{ id: 'bat', name: 'Battery', tracking: 'unit' }, { id: 'cab', name: 'Cable', tracking: 'batch' }] as never,
      lots: ['UG000001', 'UG000002', 'UG000003'].map((code) => ({ code, product_id: 'bat' })).concat([{ code: 'UG000009', product_id: 'cab' }]) as never };
    expect(invoiceLinesFor(data, 'UG000001-UG000003, UG000009')).toEqual([
      { item_code: 'UG000001-UG000003', description: 'Battery', quantity: 3, unit_price: 0 },
      { item_code: 'UG000009', description: 'Cable', quantity: 1, unit_price: 0 }]);
    expect(() => invoiceLinesFor(data, 'UG000077')).toThrow(/does not exist/);
  });
});

describe('demo stock follows the database rules', () => {
  beforeEach(() => localStorage.clear());

  it('takes a unit out once across ticket, invoice and sale, and puts it back on cancel', async () => {
    const b = demoBackend(localStorage);
    b.switchUser('demo-tech-a');
    let s = await b.load();
    expect(s.stock?.level).toBe('read');
    const main = s.stock!.stores.find((x) => x.is_main)!.id;
    const unit = s.stock!.products.find((p) => p.tracking === 'unit')!;
    await expect(b.stock.receive(unit.id, main, 2, 1000, [], '', '')).rejects.toThrow(/write access to stock/);

    b.switchUser('demo-ops');
    const lots = await b.stock.receive(unit.id, main, 2, 1000, ['SN-1'], 'Supplier', '');
    expect(lots.map((l) => l.serial)).toEqual(['SN-1', '']);
    const [one, two] = lots.map((l) => l.code);
    s = await b.load();
    const ticket = s.tickets[0];
    expect(await b.stock.useOnTicket(ticket.id, one, null)).toBe(1);
    await expect(b.stock.useOnTicket(ticket.id, one, null)).rejects.toThrow(/already out of stock/);
    s = await b.load();
    expect(s.materials.some((m) => m.ticket_id === ticket.id && m.lot_id === lots[0].id)).toBe(true);

    // Invoice with both units: the ticket one is billed, the other taken; cancel puts it back.
    b.switchUser('demo-sales');
    const doc = await b.invoicing.save('inv-stock', null, { kind: 'invoice', currency: 'GMD', customer: { code: '', name: 'Stock Co', address: '', phone: '', email: '', vat_no: '' }, title: 'Batteries', issue_date: '2026-12-17',
        valid_until: '', vat_rate: 0, discount_kind: 'none', discount_value: 0, terms: '', show_bank_details: false },
      [{ item_code: `${one}, ${two}`, description: unit.name, quantity: 2, unit_price: 50000 }]);
    const sub = await b.invoicing.submit(doc.id, doc.version);
    b.switchUser('demo-ops');
    const ok = await b.invoicing.review(sub.id, sub.version, true, '');
    s = await b.load();
    const left = (code: string) => { const l = s.stock!.lots.find((x) => x.code === code)!; return lotLeft(s.stock!.moves, l.id); };
    expect([left(one), left(two)]).toEqual([0, 0]);
    expect(s.stock!.moves.filter((m) => m.billed_document_id === 'inv-stock')).toHaveLength(1);
    await b.invoicing.cancel(ok.id, ok.version, 'Wrong customer');
    s = await b.load();
    expect([left(one), left(two)]).toEqual([0, 1]);

    // A cash sale of the second unit; cancelling it returns the unit.
    b.switchUser('demo-sales');
    await b.stock.sale('sale-stock', 'energy', '2026-12-17', 'Walk-in', two, null, 52000, 'GMD', '');
    s = await b.load();
    expect(s.sales!.entries.find((e) => e.id === 'sale-stock')).toMatchObject({ item: unit.name, qty: 1, amount: 52000 });
    expect(left(two)).toBe(0);
    await b.sales.cancel('sale-stock', 'Typed twice');
    s = await b.load();
    expect(left(two)).toBe(1);
  });
});

describe('stock page', () => {
  beforeEach(() => { document.body.innerHTML = '<div id="app"></div>'; localStorage.clear(); location.hash = ''; });

  it('shows levels per store and receives stock with new IDs', async () => {
    const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
    const backend = demoBackend(localStorage);
    startApp(document.getElementById('app')!, backend, { demo: backend, authType: null, authError: null });
    await tick();
    location.hash = 'stock'; window.dispatchEvent(new HashChangeEvent('hashchange')); await tick(120);
    expect(document.querySelector('.stock-levels')?.textContent).toContain('Main store');
    expect(document.body.textContent).toContain('Rice 50kg bag (demo)');
    ([...document.querySelectorAll('button')].find((x) => x.textContent === 'Receive stock') as HTMLButtonElement).click();
    const dlg = document.querySelector('dialog.account-dialog')!;
    (dlg.querySelector('[name=product]') as HTMLInputElement).value = 'Rice 50kg bag (demo)';
    (dlg.querySelector('[name=qty]') as HTMLInputElement).value = '25';
    (dlg.querySelector('form') as HTMLFormElement).requestSubmit();
    await tick(300);
    const s = await backend.load();
    const rice = s.stock!.products.find((p) => p.name === 'Rice 50kg bag (demo)')!;
    expect(s.stock!.lots.filter((l) => l.product_id === rice.id).map((l) => l.qty_received)).toEqual([40, 25]);
  });
});

describe('store details', () => {
  beforeEach(() => localStorage.clear());
  it('saves who is in charge and the opening hours, with a checked email', async () => {
    const b = demoBackend(localStorage);
    b.switchUser('demo-ops');
    await b.stock.saveStore('st-x', 'Branch two (demo)', true);
    const st = await b.stock.saveStoreDetails('st-x', { location: 'Example Road', keeper_name: 'Store Keeper', keeper_email: ' Keeper@Example.TEST ', phone: '', hours: '24/7' });
    expect([st.keeper_email, st.hours]).toEqual(['keeper@example.test', '24/7']);
    await expect(b.stock.saveStoreDetails('st-x', { location: '', keeper_name: '', keeper_email: 'nope', phone: '', hours: '' })).rejects.toThrow(/email/);
  });
});
