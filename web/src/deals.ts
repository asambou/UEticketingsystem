// Sales deal calculations, following the "Sales Deal & Profitability
// Calculator" workbook. The database (migration 014) holds the same rules;
// tests/deals.test.ts checks both against the workbook's own figures.
//
// Per line (workbook columns D to M):
//   cost        = quantity x unit cost
//   unit price  = the preferred price if given, else unit cost x (1 + target markup)
//                 (the workbook's heading; its formula used the minimum, see migration 016)
//   discount    = quantity x unit price x discount %
//   net sales   = quantity x unit price - discount
//   profit      = net sales - cost
//   markup      = profit / cost
//   tax         = net sales x VAT % when tax is added to the customer price, else 0
//   check       = below the minimum markup: BELOW FLOOR; below the target: BELOW TARGET; else OK.
//                 Lines with no cost (installation, services) are not checked.
// Deal summary (workbook rows 41 to 51):
//   margin after deal costs = (net sales - total deal cost - profit on no-cost lines) / total deal cost
//   required sales          = total deal cost x (1 + target markup)
//   decision                = ENTER SELLING PRICES / LOSS-MAKING / BELOW MINIMUM - ESCALATE /
//                             REVIEW / NEGOTIATE / PROFITABLE - WITHIN TARGET
import { cents } from './invoicing';

export interface DealLineInput { description: string; qty: number; unit_cost: number; price: number | null; bundle: string }
export interface DealCostInput { description: string; qty: number; unit_cost: number }
export interface DealTerms { target_markup: number; min_markup: number; discount_pct: number; vat_rate: number; tax_mode: 'added' | 'none' }

export type LineCheck = 'OK' | 'BELOW TARGET' | 'BELOW FLOOR' | 'NO COST';
export type Decision = 'ENTER SELLING PRICES' | 'LOSS-MAKING' | 'BELOW MINIMUM - ESCALATE' | 'REVIEW / NEGOTIATE' | 'PROFITABLE - WITHIN TARGET';

export interface DealLineFigures { cost: number; unit_price: number; discount: number; net: number; profit: number; markup: number; tax: number; total: number; check: LineCheck }
export interface DealFigures {
  lines: DealLineFigures[];
  item_cost: number; extra_cost: number; deal_cost: number;
  discount: number; net_sales: number; profit: number; tax: number; customer_total: number;
  margin_after_costs: number; required_sales: number; revenue_lost: number;
  decision: Decision;
  /** True when Management must agree before the deal becomes a proforma. */
  needs_ok: boolean;
}

const pct = (x: number) => (Number(x) || 0) / 100;

export function dealFigures(lines: DealLineInput[], costs: DealCostInput[], t: DealTerms): DealFigures {
  const out = lines.map((l): DealLineFigures => {
    const qty = Number(l.qty) || 0;
    const unitCost = Number(l.unit_cost) || 0;
    const cost = cents(qty * unitCost);
    const unit = l.price !== null && l.price !== undefined && String(l.price) !== '' ? Number(l.price) : cents(unitCost * (1 + pct(t.target_markup)));
    const gross = cents(qty * unit);
    const discount = cents(gross * pct(t.discount_pct));
    const net = cents(gross - discount);
    const profit = cents(net - cost);
    const markup = cost > 0 ? profit / cost : 0;
    const tax = t.tax_mode === 'added' ? cents(net * pct(t.vat_rate)) : 0;
    const check: LineCheck = cost <= 0 ? 'NO COST' : markup < pct(t.min_markup) - 1e-9 ? 'BELOW FLOOR' : markup < pct(t.target_markup) - 1e-9 ? 'BELOW TARGET' : 'OK';
    return { cost, unit_price: unit, discount, net, profit, markup, tax, total: cents(net + tax), check };
  });
  const sum = (f: (x: DealLineFigures) => number) => cents(out.reduce((a, x) => a + f(x), 0));
  const item_cost = sum((x) => x.cost);
  const extra_cost = cents(costs.reduce((a, c) => a + cents((Number(c.qty) || 0) * (Number(c.unit_cost) || 0)), 0));
  const deal_cost = cents(item_cost + extra_cost);
  const net_sales = sum((x) => x.net);
  const profit = cents(net_sales - deal_cost);
  const noCostProfit = sum((x) => (x.cost <= 0 ? x.profit : 0));
  const margin_after_costs = deal_cost > 0 ? (profit - noCostProfit) / deal_cost : 0;
  const required_sales = cents(deal_cost * (1 + pct(t.target_markup)));
  const decision: Decision = net_sales === 0 ? 'ENTER SELLING PRICES'
    : profit < 0 ? 'LOSS-MAKING'
    : margin_after_costs < pct(t.min_markup) - 1e-9 ? 'BELOW MINIMUM - ESCALATE'
    : margin_after_costs < pct(t.target_markup) - 1e-9 ? 'REVIEW / NEGOTIATE' : 'PROFITABLE - WITHIN TARGET';
  const needs_ok = decision === 'LOSS-MAKING' || decision === 'BELOW MINIMUM - ESCALATE' || out.some((x) => x.check === 'BELOW FLOOR');
  return {
    lines: out, item_cost, extra_cost, deal_cost, discount: sum((x) => x.discount), net_sales, profit,
    // Totals take VAT on the whole net sales, as the workbook does, so line roundings do not add up.
    tax: t.tax_mode === 'added' ? cents(net_sales * pct(t.vat_rate)) : 0,
    customer_total: cents(net_sales + (t.tax_mode === 'added' ? cents(net_sales * pct(t.vat_rate)) : 0)),
    margin_after_costs, required_sales,
    revenue_lost: Math.max(0, cents(required_sales - net_sales)), decision, needs_ok,
  };
}

/** Proforma lines: each line on its own, except lines sharing a bundle name, which become one line. */
export function proformaLines(lines: DealLineInput[], f: DealFigures) {
  const out: { item_code: string; description: string; quantity: number; unit_price: number }[] = [];
  const bundles = new Map<string, number>();
  lines.forEach((l, i) => {
    const gross = cents(f.lines[i].unit_price * (Number(l.qty) || 0));
    const b = l.bundle.trim();
    if (!b) { out.push({ item_code: '', description: l.description.trim(), quantity: Number(l.qty) || 0, unit_price: f.lines[i].unit_price }); return; }
    if (!bundles.has(b)) { bundles.set(b, out.length); out.push({ item_code: '', description: b, quantity: 1, unit_price: 0 }); }
    const row = out[bundles.get(b)!];
    row.unit_price = cents(row.unit_price + gross);
  });
  return out;
}

export const DECISION_TONE: Record<Decision, 'good' | 'warn' | 'bad' | 'none'> = {
  'ENTER SELLING PRICES': 'none', 'LOSS-MAKING': 'bad', 'BELOW MINIMUM - ESCALATE': 'bad',
  'REVIEW / NEGOTIATE': 'warn', 'PROFITABLE - WITHIN TARGET': 'good',
};
