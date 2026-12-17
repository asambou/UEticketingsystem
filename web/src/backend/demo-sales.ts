// Demo cash sales book, following migration 015.
import type { Backend } from './backend';
import { cents } from '../invoicing';
import { addDays } from '../domain';
import { checkAccount } from '../registers';
import type { Area, InvoiceLevel, Profile, SalesAccount, SalesAccountEvent, SalesAccountInput, SalesData, SalesEntry } from '../types';

export interface DemoSalesState { entries: SalesEntry[]; accounts?: SalesAccount[]; accountEvents?: SalesAccountEvent[] }
const LINES = [{ key: 'commodities', label: 'Commodities' }, { key: 'nyamannari', label: 'Nyamannari' }, { key: 'energy', label: 'Energy' }];

export function seedSales(day: string): DemoSalesState {
  const first = day.slice(0, 8) + '01';
  const mk = (n: number, line: string, offset: number, customer: string, item: string, qty: number, price: number): SalesEntry => ({
    id: `demo-sale-${n}`, line_key: line, sale_date: addDays(first, offset) > day ? day : addDays(first, offset), customer, item, qty, unit_price: price,
    amount: cents(qty * price), currency: 'GMD', note: '', recorded_by: 'demo-sales', recorded_by_name: 'Demo Sales', created_at: new Date().toISOString(),
    cancelled: false, cancelled_reason: '', cancelled_by_name: null,
  });
  return { accounts: seedAccounts(first), accountEvents: [], entries: [
    mk(1, 'commodities', 0, 'Walk-in customer', 'Sunflower oil 5 litre (demo)', 2, 850),
    mk(2, 'commodities', 2, 'Walk-in customer', 'Sugar 10 kg (demo)', 1, 650),
    mk(3, 'nyamannari', 1, '', 'Lunch plates (demo)', 12, 150),
    mk(4, 'nyamannari', 9, '', 'Lunch plates (demo)', 15, 150),
    mk(5, 'energy', 3, 'Riverside Office (demo)', 'Backup system assessment (demo)', 1, 1150),
  ] };
}

function seedAccounts(first: string): SalesAccount[] {
  const base = { entry_date: first, reference: '', category: '', qty: null, unit_price: null, fx_amount: null, fx_currency: null, status: '', note: '',
    version: 1, recorded_by_name: 'Demo Sales', created_at: new Date().toISOString(), updated_by_name: null, updated_at: null, cancelled: false, cancelled_reason: '' };
  return [
    { ...base, id: 'demo-acc-1', register: 'nawec_spares', customer: 'Utility client (demo)', description: 'Pump elements (demo)', amount: 16500, currency: 'EUR', paid: 0, status: 'ETA end of month' },
    { ...base, id: 'demo-acc-2', register: 'monthly_om', reference: 'OM-DEMO-1', customer: 'Utility client (demo)', description: 'Monthly service (demo)', amount: 3675000, currency: 'GMD', fx_amount: 50000, fx_currency: 'EUR', paid: 3675000 },
    { ...base, id: 'demo-acc-3', register: 'tenders', customer: 'Ministry (demo)', description: 'Fertiliser supply (demo)', amount: 198750, currency: 'GMD', paid: 0 },
    { ...base, id: 'demo-acc-4', register: 'old_debts', entry_date: null, category: 'Commodities', customer: 'Trader (demo)', description: '50kg sugar (demo)', qty: 20, unit_price: 2250, amount: 45000, currency: 'GMD', paid: 15000 },
  ];
}

interface Access { areaLevel(p: Profile, area: Area): InvoiceLevel }

export function demoSales(state: () => DemoSalesState, me: () => Profile, access: Access, changed: () => void) {
  const level = () => access.areaLevel(me(), 'sales_report');
  const writer = () => {
    if (level() !== 'write') throw new Error('You do not have write access to the sales report');
    return me();
  };
  const api: Backend['sales'] = {
    async add(id, e) {
      const a = writer();
      if (!LINES.some((l) => l.key === e.line_key)) throw new Error('Choose a business line');
      if (!e.sale_date || e.sale_date > addDays(new Date().toISOString().slice(0, 10), 1)) throw new Error('Enter the sale date (not in the future)');
      if (!e.item.trim()) throw new Error('Say what was sold');
      if (!(e.qty > 0)) throw new Error('Quantity must be more than zero');
      if (!(e.unit_price >= 0)) throw new Error('Enter a unit price of zero or more');
      const row: SalesEntry = { id, line_key: e.line_key, sale_date: e.sale_date, customer: e.customer.trim(), item: e.item.trim(), qty: e.qty,
        unit_price: e.unit_price, amount: cents(e.qty * e.unit_price), currency: e.currency || 'GMD', note: e.note, recorded_by: a.id,
        recorded_by_name: a.name, created_at: new Date().toISOString(), cancelled: false, cancelled_reason: '', cancelled_by_name: null };
      state().entries.push(row);
      changed();
      return structuredClone(row);
    },
    async cancel(id, reason) {
      const a = writer();
      if (!reason.trim()) throw new Error('Say why the sale is cancelled');
      const row = state().entries.find((x) => x.id === id && !x.cancelled);
      if (!row) throw new Error('Sale not found or already cancelled');
      Object.assign(row, { cancelled: true, cancelled_reason: reason.trim(), cancelled_by_name: a.name });
      changed();
      return structuredClone(row);
    },
    async saveAccount(id, version, input) {
      const a = writer();
      const s = state();
      s.accounts ??= []; s.accountEvents ??= [];
      const r = checkAccount(input);
      const figures = (x: SalesAccountInput) => ({ entry_date: x.entry_date, reference: x.reference, customer: x.customer, description: x.description, amount: x.amount, currency: x.currency, paid: x.paid, status: x.status });
      const event = (account_id: string, action: SalesAccountEvent['action'], before: Record<string, unknown> | null, after: Record<string, unknown> | null) =>
        s.accountEvents!.push({ id: s.accountEvents!.length + 1, account_id, at: new Date().toISOString(), by_name: a.name, action, before, after });
      if (version === null) {
        const row: SalesAccount = { ...r, id, version: 1, recorded_by_name: a.name, created_at: new Date().toISOString(), updated_by_name: null, updated_at: null, cancelled: false, cancelled_reason: '' };
        s.accounts.push(row);
        event(id, 'added', null, figures(row));
        changed();
        return structuredClone(row);
      }
      const row = s.accounts.find((x) => x.id === id);
      if (!row) throw new Error('Row not found');
      if (row.version !== version) throw new Error('This row changed. Reload it and try again.');
      if (row.cancelled) throw new Error('This row is cancelled');
      if (row.register !== r.register) throw new Error('A row cannot move to another register');
      const before = figures(row);
      Object.assign(row, r, { version: row.version + 1, updated_by_name: a.name, updated_at: new Date().toISOString() });
      event(id, 'changed', before, figures(row));
      changed();
      return structuredClone(row);
    },
    async cancelAccount(id, version, reason) {
      const a = writer();
      if (!reason.trim()) throw new Error('Say why the row is cancelled');
      const s = state();
      const row = (s.accounts ?? []).find((x) => x.id === id && !x.cancelled);
      if (!row) throw new Error('Row not found or already cancelled');
      if (row.version !== version) throw new Error('This row changed. Reload it and try again.');
      Object.assign(row, { cancelled: true, cancelled_reason: reason.trim(), version: row.version + 1, updated_by_name: a.name, updated_at: new Date().toISOString() });
      (s.accountEvents ??= []).push({ id: s.accountEvents.length + 1, account_id: id, at: new Date().toISOString(), by_name: a.name, action: 'cancelled', before: { reason: reason.trim() }, after: null });
      changed();
      return structuredClone(row);
    },
  };
  const data = (): SalesData | null => (level() === 'none' ? null : structuredClone({ level: level(), lines: LINES, entries: state().entries, accounts: (state().accounts ??= seedAccounts(new Date().toISOString().slice(0, 8) + '01')), accountEvents: state().accountEvents ?? [] }));
  return { api, data };
}
