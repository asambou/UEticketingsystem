// Invoicing: the shared totals, the demo's copy of the database rules, and
// the screens on the demo backend.
import { beforeEach, describe, expect, it } from 'vitest';
import { cents, invoiceActions, invoiceTotals } from '../src/invoicing';
import { demoBackend } from '../src/backend/demo';
import { startApp } from '../src/app';
import type { InvoiceDraft } from '../src/types';

class MemoryStorage implements Storage {
  private m = new Map<string, string>();
  get length() { return this.m.size; }
  clear() { this.m.clear(); }
  getItem(k: string) { return this.m.get(k) ?? null; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  removeItem(k: string) { this.m.delete(k); }
  setItem(k: string, v: string) { this.m.set(k, v); }
}

const draft = (over: Partial<InvoiceDraft> = {}): InvoiceDraft => ({
  kind: 'proforma', customer: { name: 'Kairaba Clinic', code: 'KC', address: 'Kairaba Avenue', phone: '7000000', email: '', vat_no: '' },
  title: 'Solar backup', issue_date: '2026-12-16', valid_until: 'Two weeks', currency: 'GMD', vat_rate: 15,
  discount_kind: 'amount', discount_value: 1000, terms: '', show_bank_details: false, ...over,
});
const LINES = [
  { item_code: '', description: 'Inverter 5kVA', quantity: 2, unit_price: 25000 },
  { item_code: '', description: 'Battery 200Ah', quantity: 4, unit_price: 12500.5 },
  { item_code: '', description: 'Installation', quantity: 1, unit_price: 5000 },
];

describe('invoice totals', () => {
  it('match the database test figures', () => {
    // Same lines as database/test/v4/10_invoicing.sql.
    expect(invoiceTotals(LINES, 15, 'amount', 1000)).toEqual({ lines: [50000, 50002, 5000], subtotal: 105002, discount: 1000, vat: 15600.3, total: 119602.3 });
    expect(invoiceTotals([LINES[0]], 15, 'percent', 15).total).toBe(48875);
    expect(invoiceTotals([LINES[0]], 0, 'amount', 999999).total).toBe(0);
  });
  it('round half cents up like Postgres', () => {
    expect(cents(2189.625)).toBe(2189.63);
    expect(cents(0.005)).toBe(0.01);
    expect(cents(1.005)).toBe(1.01);
  });
});

describe('demo invoicing follows the database rules', () => {
  let b: ReturnType<typeof demoBackend>;
  beforeEach(() => { b = demoBackend(new MemoryStorage()); });

  it('gives access only through the owner, and never to technicians', async () => {
    b.switchUser('demo-tech-a');
    expect((await b.load()).invoicing).toBeNull();
    b.switchUser('demo-finance');
    expect((await b.load()).invoicing?.rights).toEqual({ level: 'read', approver: false, owner: false });
    await expect(b.invoicing.save('x', null, draft(), LINES)).rejects.toThrow(/write access/);
    await expect(b.invoicing.setAccess('demo-finance', 'write', false)).rejects.toThrow(/owner/);
    b.switchUser('demo-ops');
    await expect(b.invoicing.setAccess('demo-tech-a', 'read', false)).rejects.toThrow(/cannot be given/);
    await b.invoicing.setAccess('demo-finance', 'write', true);
    b.switchUser('demo-finance');
    expect((await b.load()).invoicing?.rights).toEqual({ level: 'write', approver: true, owner: false });
  });

  it('runs proforma to invoice to receipts, with no self-approval', async () => {
    b.switchUser('demo-sales');
    let d = await b.invoicing.save('p1', null, draft(), LINES);
    expect(d.total).toBe(119602.3);
    expect(d.number).toMatch(/^SLI\d{7}$/);
    d = await b.invoicing.submit('p1', d.version);
    await expect(b.invoicing.review('p1', d.version, true, '')).rejects.toThrow(/not an approver/);
    b.switchUser('demo-ops');
    await expect(b.invoicing.review('p1', d.version, false, '')).rejects.toThrow(/why/);
    d = await b.invoicing.review('p1', d.version, true, 'ok');
    expect(d.approved_by_name).toBe('Demo Operations Officer');
    await expect(b.invoicing.submit('p1', 1)).rejects.toThrow(/changed/);

    const inv = await b.invoicing.convert('p1', d.version, 'i1');
    expect(inv.kind).toBe('invoice');
    expect(inv.total).toBe(119602.3);
    await expect(b.invoicing.pay('i1', 'r1', 10, '2026-12-20', 'Cash', '')).rejects.toThrow(/approved invoice/);
    const sub = await b.invoicing.submit('i1', inv.version);
    // The owner prepared this invoice, so someone else must approve it.
    await expect(b.invoicing.review('i1', sub.version, true, '')).rejects.toThrow(/you prepared/);
    await b.invoicing.setAccess('demo-sales', 'write', true);
    b.switchUser('demo-sales');
    await b.invoicing.review('i1', sub.version, true, '');
    const r1 = await b.invoicing.pay('i1', 'r1', 100000, '2026-12-20', 'Bank transfer', 'TRX-1');
    expect(r1.number).toMatch(/^RCT\d{7}$/);
    await expect(b.invoicing.pay('i1', 'r2', 20000, '2026-12-20', 'Cash', '')).rejects.toThrow(/outstanding/);
    const r2 = await b.invoicing.pay('i1', 'r2', 19602.3, '2026-12-21', 'Cash', '');
    await b.invoicing.submit('r1', r1.version);
    await b.invoicing.submit('r2', r2.version);
    b.switchUser('demo-ops');
    const snap1 = (await b.load()).invoicing!;
    await b.invoicing.review('r1', snap1.documents.find((x) => x.id === 'r1')!.version, true, '');
    await b.invoicing.review('r2', snap1.documents.find((x) => x.id === 'r2')!.version, true, '');
    const after = (await b.load()).invoicing!.documents.find((x) => x.id === 'i1')!;
    expect(after.status).toBe('paid');
    expect(after.paid_amount).toBe(119602.3);
  });

  it('offers only the actions the database allows', async () => {
    const data = (await b.load()).invoicing!;
    const submitted = data.documents.find((d) => d.status === 'submitted')!;
    expect(invoiceActions(submitted, data.rights, 'demo-ops', data.documents)).toContain('approve');
    expect(invoiceActions(submitted, { ...data.rights, approver: true }, submitted.prepared_by!, data.documents)).not.toContain('approve');
    const legacy = { ...submitted, legacy: true, status: 'issued' as const };
    expect(invoiceActions(legacy, data.rights, 'demo-ops', data.documents)).toEqual(['copy']);
  });
});

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

describe('invoicing screens', () => {
  let backend: ReturnType<typeof demoBackend>;
  beforeEach(async () => {
    document.body.innerHTML = '<div id="app"></div>';
    localStorage.clear();
    location.hash = '';
    backend = demoBackend(localStorage);
    startApp(document.getElementById('app')!, backend, { demo: backend, authType: null, authError: null });
    await tick();
  });
  const nav = () => [...document.querySelectorAll('.rail nav a')].map((a) => a.textContent).join('|');
  const go = async (hash: string) => { location.hash = hash; window.dispatchEvent(new HashChangeEvent('hashchange')); await tick(60); };

  it('shows the invoicing section only to people with access', async () => {
    expect(nav()).toContain('Invoices');
    expect(nav()).toContain('Approvals');
    expect(nav()).toContain('Invoice settings');
    backend.switchUser('demo-finance');
    await tick(500);
    expect(nav()).toContain('Invoices');
    expect(nav()).not.toContain('Approvals');
    backend.switchUser('demo-tech-a');
    await tick(500);
    expect(nav()).not.toContain('Invoices');
    await go('invoices');
    expect(location.hash).toBe('#overview');
    // Earlier app instances keep listening in this test file; leave them on a user with access.
    backend.switchUser('demo-ops');
    await tick(500);
  });

  it('opens a document as a printable page and approves it with the stamp', async () => {
    await go('approvals');
    const link = document.querySelector('table.docs .ticket-link') as HTMLButtonElement;
    expect(link).not.toBeNull();
    link.click();
    await tick();
    const dlg = document.querySelector('dialog.doc-sheet')!;
    expect(dlg.querySelector('.paper-title')?.textContent).toBe('INVOICE');
    expect(dlg.querySelector('.stamp')).toBeNull();
    ([...dlg.querySelectorAll('button')].find((b) => b.textContent === 'Approve and stamp') as HTMLButtonElement).click();
    const form = document.querySelector('dialog.small-dialog form') as HTMLFormElement;
    form.requestSubmit();
    await tick(500);
    expect(document.querySelector('dialog.doc-sheet .stamp')).not.toBeNull();
    expect(document.querySelector('dialog.doc-sheet .istatus')?.textContent).toBe('Approved');
  });

  it('creates a proforma invoice with a new customer from the editor', async () => {
    await go('invoices');
    ([...document.querySelectorAll('button')].find((b) => b.textContent === 'New proforma invoice') as HTMLButtonElement).click();
    const form = document.querySelector('dialog.edit-sheet form') as HTMLFormElement;
    const pick = form.querySelector('#cust-pick') as HTMLInputElement;
    pick.value = 'Brand New Customer';
    pick.dispatchEvent(new Event('input'));
    const line = form.querySelectorAll('tbody input');
    (line[1] as HTMLInputElement).value = 'Inverter';
    line[1].dispatchEvent(new Event('input'));
    (line[3] as HTMLInputElement).value = '1000';
    line[3].dispatchEvent(new Event('input'));
    expect(form.querySelector('.live-sums')?.textContent).toContain('GMD 1,150.00');
    form.requestSubmit(form.querySelector('button[value="draft"]') as HTMLButtonElement);
    await tick(500);
    const docs = (await backend.load()).invoicing!.documents;
    const made = docs.find((d) => d.customer.name === 'Brand New Customer')!;
    expect(made.total).toBe(1150);
    expect(made.status).toBe('draft');
    expect(document.querySelector('dialog.doc-sheet .paper')?.textContent).toContain('Brand New Customer');
  });
});

describe('page actions and access', () => {
  let backend: ReturnType<typeof demoBackend>;
  beforeEach(async () => {
    document.body.innerHTML = '<div id="app"></div>';
    localStorage.clear();
    location.hash = '';
    backend = demoBackend(localStorage);
    startApp(document.getElementById('app')!, backend, { demo: backend, authType: null, authError: null });
    await tick();
  });
  const go = async (hash: string) => { location.hash = hash; window.dispatchEvent(new HashChangeEvent('hashchange')); await tick(60); };
  const topButtons = () => [...document.querySelectorAll('.top-actions button')].map((b) => b.textContent);

  it('shows New ticket only on ticket pages and Add material on Materials', async () => {
    await go('tickets');
    expect(topButtons()).toContain('New ticket');
    await go('lists');
    expect(topButtons()).not.toContain('New ticket');
    expect(document.body.textContent).not.toContain('Original staff directory');
    await go('catalogue');
    expect(topButtons()).toEqual(['Add material']);
    (document.querySelector('.top-actions button') as HTMLButtonElement).click();
    const form = document.querySelector('dialog.small-dialog form') as HTMLFormElement;
    (form.querySelector('[name=name]') as HTMLInputElement).value = 'Demo cable 99mm';
    form.requestSubmit();
    await tick(400);
    expect((await backend.load()).catalogue.some((m) => m.name === 'Demo cable 99mm')).toBe(true);
  });

  it('keeps Reports and export for managers and administrators', async () => {
    backend.switchUser('demo-sales');
    await tick(500);
    expect([...document.querySelectorAll('.rail nav a')].map((a) => a.textContent).join('|')).not.toContain('Reports and export');
    await go('exports');
    expect(location.hash).toBe('#overview');
    backend.switchUser('demo-ops');
    await tick(500);
  });
});
