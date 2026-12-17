// Demo cash sales book, following migration 015.
import type { Backend } from './backend';
import { cents } from '../invoicing';
import { addDays } from '../domain';
import type { Area, InvoiceLevel, Profile, SalesData, SalesEntry } from '../types';

export interface DemoSalesState { entries: SalesEntry[] }
const LINES = [{ key: 'commodities', label: 'Commodities' }, { key: 'nyamannari', label: 'Nyamannari' }, { key: 'energy', label: 'Energy' }];

export function seedSales(day: string): DemoSalesState {
  const first = day.slice(0, 8) + '01';
  const mk = (n: number, line: string, offset: number, customer: string, item: string, qty: number, price: number): SalesEntry => ({
    id: `demo-sale-${n}`, line_key: line, sale_date: addDays(first, offset) > day ? day : addDays(first, offset), customer, item, qty, unit_price: price,
    amount: cents(qty * price), currency: 'GMD', note: '', recorded_by: 'demo-sales', recorded_by_name: 'Demo Sales', created_at: new Date().toISOString(),
    cancelled: false, cancelled_reason: '', cancelled_by_name: null,
  });
  return { entries: [
    mk(1, 'commodities', 0, 'Walk-in customer', 'Sunflower oil 5 litre (demo)', 2, 850),
    mk(2, 'commodities', 2, 'Walk-in customer', 'Sugar 10 kg (demo)', 1, 650),
    mk(3, 'nyamannari', 1, '', 'Lunch plates (demo)', 12, 150),
    mk(4, 'nyamannari', 9, '', 'Lunch plates (demo)', 15, 150),
    mk(5, 'energy', 3, 'Riverside Office (demo)', 'Backup system assessment (demo)', 1, 1150),
  ] };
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
  };
  const data = (): SalesData | null => (level() === 'none' ? null : structuredClone({ level: level(), lines: LINES, entries: state().entries }));
  return { api, data };
}
