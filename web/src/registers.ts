// Weekly report part 2: the NAWEC O&M spare parts, monthly O&M, tenders and
// old debts sheets as registers (migration 017). Each row is owed in one
// currency, with one running paid total, as the workbook keeps them.
import { cents } from './invoicing';
import type { Register, SalesAccount, SalesAccountInput } from './types';

export interface RegisterInfo {
  key: Register; label: string; lede: string;
  /** Which optional fields the form and table show. */
  date: boolean; reference: string | null; customer: boolean; status: boolean; fx: boolean; qty: boolean; categories: string[] | null;
  defaults: Partial<SalesAccountInput>;
}

export const REGISTERS: RegisterInfo[] = [
  { key: 'nawec_spares', label: 'NAWEC O&M spare parts', lede: 'Spare parts and works for the NAWEC operations and maintenance service, with delivery status.',
    date: true, reference: 'PO or item number', customer: true, status: true, fx: false, qty: false, categories: null, defaults: { customer: 'NAWEC O&M', currency: 'EUR' } },
  { key: 'monthly_om', label: 'Monthly O&M', lede: 'The monthly O&M invoice: the euro amount and the GMD amount it is paid in.',
    date: true, reference: 'Invoice number', customer: true, status: false, fx: true, qty: false, categories: null, defaults: { customer: 'NAWEC O&M', currency: 'GMD', fx_currency: 'EUR' } },
  { key: 'tenders', label: 'Tenders', lede: 'Tenders won: the amount won and the payment received.',
    date: true, reference: 'Tender reference', customer: true, status: true, fx: false, qty: false, categories: null, defaults: { currency: 'GMD' } },
  { key: 'old_debts', label: 'Old debts', lede: 'Commodities and oil sold on credit before the system, still being paid off.',
    date: true, reference: null, customer: true, status: false, fx: false, qty: true, categories: ['Commodities', 'Oil'], defaults: { currency: 'GMD', category: 'Commodities' } },
];
export const registerInfo = (k: Register) => REGISTERS.find((r) => r.key === k)!;

export const balance = (r: Pick<SalesAccount, 'amount' | 'paid'>) => cents(r.amount - r.paid);

export interface RegisterTotals { currency: string; amount: number; paid: number; balance: number }

/** Totals per currency, leaving out cancelled rows. */
export function registerTotals(rows: SalesAccount[]): RegisterTotals[] {
  const m = new Map<string, RegisterTotals>();
  for (const r of rows) {
    if (r.cancelled) continue;
    const t = m.get(r.currency) ?? { currency: r.currency, amount: 0, paid: 0, balance: 0 };
    t.amount = cents(t.amount + r.amount); t.paid = cents(t.paid + r.paid); t.balance = cents(t.amount - t.paid);
    m.set(r.currency, t);
  }
  const order = ['GMD', 'EUR', 'USD'];
  return [...m.values()].sort((a, b) => order.indexOf(a.currency) - order.indexOf(b.currency));
}

/** Rows of one register: open balances first, then by date, newest first. */
export function registerRows(all: SalesAccount[], key: Register, category?: string): SalesAccount[] {
  return all.filter((r) => r.register === key && (category === undefined || r.category === category))
    .sort((a, b) => Number(a.cancelled) - Number(b.cancelled) || Number(balance(a) <= 0) - Number(balance(b) <= 0)
      || (b.entry_date ?? '').localeCompare(a.entry_date ?? '') || a.created_at.localeCompare(b.created_at));
}

/** The rules save_sales_account applies, so the demo and the form agree with the database. */
export function checkAccount(r: SalesAccountInput): SalesAccountInput {
  if (!REGISTERS.some((x) => x.key === r.register)) throw new Error('Choose a register');
  if (!r.description.trim()) throw new Error('Describe what this row is for');
  const amount = r.qty !== null && r.unit_price !== null ? cents(r.qty * r.unit_price) : r.amount;
  if (!(amount >= 0)) throw new Error('Enter the amount (zero or more)');
  if (!(r.paid >= 0)) throw new Error('The amount paid cannot be negative');
  if ((r.fx_amount === null) !== (r.fx_currency === null)) throw new Error('Give both the other amount and its currency, or neither');
  return { ...r, amount, description: r.description.trim(), customer: r.customer.trim(), reference: r.reference.trim(), status: r.status.trim(), category: r.category.trim() };
}
