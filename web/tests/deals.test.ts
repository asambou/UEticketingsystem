import { describe, expect, it } from 'vitest';
import { dealFigures, proformaLines } from '../src/deals';
import example from './fixtures/example-deal.json';

// The workbook priced every line at the minimum markup (its formula pointed at the minimum cell),
// so its figures are reproduced by giving each line that price. The default is now the target.
const workbookLines = example.lines.map((l) => ({ ...l, price: l.price ?? Math.round(l.unit_cost * 1.1 * 100) / 100 }));

describe('deal calculator', () => {
  const f = dealFigures(workbookLines, [], example.terms as never);

  it('matches the workbook example', () => {
    const e = example.expected;
    expect(f.item_cost).toBe(e.item_cost);
    expect(f.net_sales).toBe(e.net_sales);
    expect(f.tax).toBe(e.tax);
    expect(f.customer_total).toBe(e.customer_total);
    expect(f.margin_after_costs).toBeCloseTo(e.margin_after_costs, 10);
    expect(f.required_sales).toBe(e.required_sales);
    expect(f.decision).toBe(e.decision);
    expect(f.lines[0]).toMatchObject({ ...example.first_line, check: 'BELOW TARGET' });
    expect(f.lines.at(-1)).toMatchObject({ check: 'NO COST', net: 25000 });
    expect(f.needs_ok).toBe(false);
  });

  it('turns the deal into proforma lines with accessories as one line', () => {
    const lines = proformaLines(workbookLines, f);
    expect(lines.map((l) => l.description)).toEqual(['Lithium battery 15kWh', 'solar panels 620W', 'Inverter 8kw 1pcs', 'Solar panels frame',
      'automatic changeover switch 63A', 'Accessories', 'Installation']);
    expect(lines.reduce((a, l) => a + l.quantity * l.unit_price, 0)).toBeCloseTo(example.expected.invoice_total, 2);
    expect(lines.find((l) => l.description === 'Accessories')).toMatchObject({ quantity: 1 });
  });

  it('prices a line with no preferred price at the target markup', () => {
    const d = dealFigures(example.lines, [], example.terms as never);
    expect(d.lines[0]).toMatchObject({ unit_price: 167946, check: 'OK' });
    expect(d.lines.every((l) => l.check === 'OK' || l.check === 'NO COST')).toBe(true);
    expect(d.decision).toBe('PROFITABLE - WITHIN TARGET');
    expect(d.needs_ok).toBe(false);
  });

  it('flags lines and deals that need a Management OK', () => {
    const t = { target_markup: 15, min_markup: 10, discount_pct: 0, vat_rate: 15, tax_mode: 'added' as const };
    const low = dealFigures([{ description: 'Battery', qty: 2, unit_cost: 1000, price: 1050, bundle: '' }], [], t);
    expect(low.lines[0].check).toBe('BELOW FLOOR');
    expect(low.decision).toBe('BELOW MINIMUM - ESCALATE');
    expect(low.needs_ok).toBe(true);
    const loss = dealFigures([{ description: 'Panel', qty: 1, unit_cost: 1000, price: 1200, bundle: '' }], [{ description: 'Transport', qty: 1, unit_cost: 500 }], t);
    expect(loss.decision).toBe('LOSS-MAKING');
    const good = dealFigures([{ description: 'Panel', qty: 4, unit_cost: 1000, price: 1300, bundle: '' }], [], { ...t, discount_pct: 5, tax_mode: 'none' });
    expect(good.lines[0]).toMatchObject({ discount: 260, net: 4940, tax: 0, check: 'OK' });
    expect(good.decision).toBe('PROFITABLE - WITHIN TARGET');
    expect(dealFigures([], [], t).decision).toBe('ENTER SELLING PRICES');
  });
});

import { beforeEach } from 'vitest';
import { demoBackend } from '../src/backend/demo';
import { startApp } from '../src/app';

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const terms = { title: '', customer_name: 'Example Customer', customer_phone: '', customer_address: '', quote_date: '2026-12-10', currency: 'GMD',
  target_markup: 15, min_markup: 10, discount_pct: 0, vat_rate: 15, tax_mode: 'added' as const, notes: '' };

describe('demo deals follow the database rules', () => {
  it('saves the workbook example, makes a proforma, and gates risky deals', async () => {
    localStorage.clear();
    const b = demoBackend(localStorage);
    b.switchUser('demo-tech-a');
    expect((await b.load()).deals).toBeNull();
    await expect(b.deals.save('x', null, terms, [], [])).rejects.toThrow(/sales calculator/);
    b.switchUser('demo-sales');
    const d = await b.deals.save('deal-1', null, terms, workbookLines, []);
    const e = example.expected;
    expect([d.item_cost, d.net_sales, d.customer_total, d.decision]).toEqual([e.item_cost, e.net_sales, e.customer_total, e.decision]);
    const doc = await b.deals.convert('deal-1', d.version, 'doc-from-deal');
    expect([doc.kind, doc.subtotal, doc.total]).toEqual(['proforma', e.net_sales, e.customer_total]);
    expect((await b.load()).invoicing!.lines['doc-from-deal'].map((l) => l.description)).toContain('Accessories');

    const thin = await b.deals.save('deal-2', null, { ...terms, customer_name: 'Thin Co' }, [{ description: 'Battery', qty: 2, unit_cost: 1000, price: 1050, bundle: '' }], []);
    expect(thin.needs_ok).toBe(true);
    await expect(b.deals.convert('deal-2', thin.version, 'doc-2')).rejects.toThrow(/Management OK/);
    const asked = await b.deals.askOk('deal-2', thin.version);
    await expect(b.deals.review('deal-2', asked.version, true, '')).rejects.toThrow(/Only Management/);
    b.switchUser('demo-ops');
    const ok = await b.deals.review('deal-2', asked.version, true, '');
    expect(ok.status).toBe('approved');
    b.switchUser('demo-sales');
    expect((await b.deals.convert('deal-2', ok.version, 'doc-2')).total).toBe(2415);
  });
});

describe('deal sheet', () => {
  beforeEach(async () => {
    document.body.innerHTML = '<div id="app"></div>';
    localStorage.clear();
    location.hash = '';
  });

  it('works out figures while typing and saves the deal', async () => {
    const backend = demoBackend(localStorage);
    startApp(document.getElementById('app')!, backend, { demo: backend, authType: null, authError: null });
    await tick();
    location.hash = 'deals'; window.dispatchEvent(new HashChangeEvent('hashchange')); await tick(80);
    ([...document.querySelectorAll('button')].find((b) => b.textContent === 'New deal') as HTMLButtonElement).click();
    const dlg = document.querySelector('dialog.deal-sheet')!;
    (dlg.querySelector('[name=customer_name]') as HTMLInputElement).value = 'Kotu Clinic';
    const set = (label: string, v: string) => {
      const el = dlg.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;
      el.value = v; el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    set('Line 1 item', 'Lithium battery 15kWh');
    set('Line 1 unit cost', '120000');
    expect(dlg.querySelector('.f-check')?.textContent).toBe('OK');
    expect(dlg.querySelector('.deal-summary')?.textContent).toContain('GMD 158,700.00');
    set('Line 1 preferred unit price', '110000');
    expect(dlg.querySelector('.f-check')?.textContent).toBe('BELOW FLOOR');
    expect(dlg.querySelector('.decision')?.textContent).toBe('LOSS-MAKING');
    ([...dlg.querySelectorAll('button')].find((b) => b.textContent === 'Save deal') as HTMLButtonElement).click();
    await tick(500);
    const saved = (await backend.load()).deals!.deals[0];
    expect([saved.customer_name, saved.decision, saved.needs_ok]).toEqual(['Kotu Clinic', 'LOSS-MAKING', true]);
    expect([...document.querySelectorAll('dialog.deal-sheet button')].map((b) => b.textContent)).toContain('Ask Management for an OK');
  });
});
