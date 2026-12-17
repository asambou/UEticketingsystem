import { beforeEach, describe, expect, it } from 'vitest';
import { ageBucket, ageing, cashBook, trackerStatus, unpaid, weekOf } from '../src/weekly';
import { demoBackend } from '../src/backend/demo';
import { startApp } from '../src/app';
import type { InvoiceDocument, SalesEntry } from '../src/types';

const entry = (id: string, line: string, day: string, amount: number, cancelled = false) =>
  ({ id, line_key: line, sale_date: day, amount, currency: 'GMD', cancelled, created_at: day } as SalesEntry);
const doc = (over: Partial<InvoiceDocument>) => ({ kind: 'invoice', status: 'approved', legacy: false, total: 1000, paid_amount: 0, currency: 'GMD',
  issue_date: '2026-12-01', customer: { name: 'A Co', code: '', address: '', phone: '', email: '', vat_no: '' }, number: 'X', ...over } as InvoiceDocument);

describe('weekly report figures', () => {
  it('uses the workbook weeks', () => {
    expect(['2026-12-01', '2026-12-07', '2026-12-08', '2026-12-21', '2026-12-22', '2026-12-31'].map(weekOf)).toEqual([0, 0, 1, 2, 3, 3]);
  });

  it('adds cash sales by line and week, leaving out cancelled sales and other months', () => {
    const lines = [{ key: 'commodities', label: 'Commodities' }, { key: 'energy', label: 'Energy' }];
    const b = cashBook(lines, [entry('1', 'commodities', '2026-12-01', 850), entry('2', 'commodities', '2026-12-03', 650), entry('3', 'commodities', '2026-12-09', 200),
      entry('4', 'energy', '2026-12-29', 1150), entry('5', 'energy', '2026-12-29', 999, true), entry('6', 'energy', '2026-11-30', 2100)], '2026-12');
    expect(b.rows[0].weeks).toEqual([1500, 200, 0, 0]);
    expect(b.rows[1]).toMatchObject({ weeks: [0, 0, 0, 1150], month: 1150 });
    expect(b.rows[1].entries).toHaveLength(2);
    expect([b.weeks, b.month]).toEqual([[1500, 200, 0, 1150], 2850]);
  });

  it('names tracker status like the workbook', () => {
    expect(trackerStatus(doc({ kind: 'proforma', status: 'approved' }))).toBe('Awaiting confirmation');
    expect(trackerStatus(doc({ kind: 'proforma', status: 'converted' }))).toBe('Confirmed');
    expect(trackerStatus(doc({ status: 'submitted' }))).toBe('Not sent');
    expect(trackerStatus(doc({ paid_amount: 400 }))).toBe('Part paid');
    expect(trackerStatus(doc({ status: 'paid', paid_amount: 1000 }))).toBe('Paid');
    expect(trackerStatus(doc({ legacy: true, status: 'issued', workbook_status: 'pro_bono' }))).toBe('Pro bono');
    expect(trackerStatus(doc({ legacy: true, status: 'issued', workbook_status: null }))).toBe('From workbook');
  });

  it('ages what customers owe from the invoice date', () => {
    expect([ageBucket('2026-12-01', '2026-12-17'), ageBucket('2026-10-30', '2026-12-17'), ageBucket('2026-09-20', '2026-12-17'), ageBucket('2026-01-05', '2026-12-17')])
      .toEqual([0, 1, 2, 3]);
    const docs = [doc({ number: 'A1', paid_amount: 250 }), doc({ number: 'A2', issue_date: '2026-08-01' }),
      doc({ number: 'L1', legacy: true, status: 'issued', workbook_status: 'awaiting_payment', customer: { name: 'B Co' } as never }),
      doc({ number: 'L2', legacy: true, status: 'issued', workbook_status: 'paid', paid_amount: 1000 }),
      doc({ number: 'P1', kind: 'proforma' }), doc({ number: 'E1', currency: 'EUR', total: 50 })];
    expect(unpaid(docs).map((d) => d.number)).toEqual(['A1', 'A2', 'L1', 'E1']);
    const g = ageing(docs, '2026-12-17');
    expect(g.map((x) => [x.currency, x.total])).toEqual([['GMD', 2750], ['EUR', 50]]);
    expect(g[0].customers[0]).toMatchObject({ name: 'A Co', buckets: [750, 0, 0, 1000], total: 1750 });
  });
});

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

describe('weekly report page', () => {
  beforeEach(() => { document.body.innerHTML = '<div id="app"></div>'; localStorage.clear(); location.hash = ''; });

  it('records a cash sale and shows it in its week; technicians do not see the report', async () => {
    const backend = demoBackend(localStorage);
    startApp(document.getElementById('app')!, backend, { demo: backend, authType: null, authError: null });
    await tick();
    location.hash = 'weekly'; window.dispatchEvent(new HashChangeEvent('hashchange')); await tick(80);
    expect(document.querySelector('.weeks')?.textContent).toContain('Commodities');
    const before = (await backend.load()).sales!.entries.length;
    const form = document.querySelector('form.add-sale') as HTMLFormElement;
    (form.querySelector('[name=item]') as HTMLInputElement).value = 'Rice 50 kg (demo)';
    (form.querySelector('[name=unit_price]') as HTMLInputElement).value = '1950';
    form.requestSubmit();
    await tick(500);
    expect((await backend.load()).sales!.entries.length).toBe(before + 1);
    expect(document.querySelector('.weeks tfoot')?.textContent).toContain('1,950.00');
    backend.switchUser('demo-tech-a');
    await tick(500);
    expect((await backend.load()).sales).toBeNull();
    await expect(backend.sales.add('x', { line_key: 'energy', sale_date: '2026-12-01', customer: '', item: 'x', qty: 1, unit_price: 1, currency: 'GMD', note: '' })).rejects.toThrow(/write access/);
    backend.switchUser('demo-ops');
    await tick(300);
  });
});

import { balance, registerRows, registerTotals, checkAccount } from '../src/registers';
import type { SalesAccount } from '../src/types';

const acc = (over: Partial<SalesAccount>) => ({ id: 'a', register: 'nawec_spares', entry_date: '2026-12-01', reference: '', customer: '', description: 'x', category: '',
  qty: null, unit_price: null, amount: 100, currency: 'GMD', fx_amount: null, fx_currency: null, paid: 0, status: '', note: '', version: 1,
  recorded_by_name: 'A', created_at: '2026-12-01', updated_by_name: null, updated_at: null, cancelled: false, cancelled_reason: '', ...over } as SalesAccount);

describe('contracts and debts registers', () => {
  it('totals each currency, leaving out cancelled rows', () => {
    const t = registerTotals([acc({ amount: 1000.5, paid: 400 }), acc({ amount: 200, currency: 'EUR', paid: 200 }), acc({ amount: 999, cancelled: true }), acc({ amount: 50 })]);
    expect(t).toEqual([{ currency: 'GMD', amount: 1050.5, paid: 400, balance: 650.5 }, { currency: 'EUR', amount: 200, paid: 200, balance: 0 }]);
    expect(balance(acc({ amount: 10, paid: 12 }))).toBe(-2);
  });

  it('lists open balances first and keeps registers and categories apart', () => {
    const rows = [acc({ id: 'paid', paid: 100 }), acc({ id: 'open' }), acc({ id: 'gone', cancelled: true }), acc({ id: 'other', register: 'tenders' }),
      acc({ id: 'oil', register: 'old_debts', category: 'Oil' }), acc({ id: 'sugar', register: 'old_debts', category: 'Commodities' })];
    expect(registerRows(rows, 'nawec_spares').map((r) => r.id)).toEqual(['open', 'paid', 'gone']);
    expect(registerRows(rows, 'old_debts', 'Oil').map((r) => r.id)).toEqual(['oil']);
  });

  it('applies the database rules', () => {
    const base = acc({});
    expect(checkAccount({ ...base, register: 'old_debts', qty: 10, unit_price: 2250, amount: 1 }).amount).toBe(22500);
    expect(() => checkAccount({ ...base, description: ' ' })).toThrow(/Describe/);
    expect(() => checkAccount({ ...base, fx_amount: 5 })).toThrow(/both/);
    expect(() => checkAccount({ ...base, register: 'other' as never })).toThrow(/register/);
  });
});

