// Stock figures (migration 018): what each stock ID holds in each store is
// the sum of its moves. Shared by the stock pages and the demo backend.
import type { StockData, StockLot, StockMove, StockProduct } from './types';

export const MOVE_LABEL: Record<StockMove['kind'], string> = {
  receive: 'Received', transfer: 'Moved', ticket: 'Used on ticket', issue: 'Issued', invoice: 'Invoiced',
  cash_sale: 'Cash sale', count: 'Count', return: 'Returned',
};

/** Quantity of one stock ID in one store, or in all stores when store is omitted. */
export function lotLeft(moves: StockMove[], lotId: string, store?: string): number {
  let n = 0;
  for (const m of moves) {
    if (m.lot_id !== lotId) continue;
    if (m.to_store && (store === undefined || m.to_store === store)) n += m.qty;
    if (m.from_store && (store === undefined || m.from_store === store)) n -= m.qty;
  }
  return Math.round(n * 1e6) / 1e6;
}

/** Where a stock ID is now: the stores holding some of it. */
export function lotWhere(data: Pick<StockData, 'moves' | 'stores'>, lotId: string): { store: string; qty: number }[] {
  return data.stores.map((s) => ({ store: s.id, qty: lotLeft(data.moves, lotId, s.id) })).filter((x) => x.qty > 0);
}

export interface ProductLevel { product: StockProduct; byStore: Record<string, number>; total: number; ids: number; low: boolean }

/** Stock per product and store, with the number of stock IDs still holding some. */
export function stockLevels(data: Pick<StockData, 'products' | 'lots' | 'moves' | 'stores'>): ProductLevel[] {
  const left = new Map<string, Map<string, number>>();
  for (const m of data.moves) {
    const per = left.get(m.lot_id) ?? new Map<string, number>();
    if (m.to_store) per.set(m.to_store, (per.get(m.to_store) ?? 0) + m.qty);
    if (m.from_store) per.set(m.from_store, (per.get(m.from_store) ?? 0) - m.qty);
    left.set(m.lot_id, per);
  }
  return data.products.filter((p) => p.active).map((product) => {
    const byStore: Record<string, number> = {};
    let total = 0; let ids = 0;
    for (const l of data.lots.filter((x) => x.product_id === product.id)) {
      let lotTotal = 0;
      for (const [store, q] of left.get(l.id) ?? []) {
        const r = Math.round(q * 1e6) / 1e6;
        if (r > 0) { byStore[store] = (byStore[store] ?? 0) + r; lotTotal += r; }
      }
      if (lotTotal > 0) ids++;
      total += lotTotal;
    }
    return { product, byStore, total: Math.round(total * 1e6) / 1e6, ids, low: product.reorder_level > 0 && total <= product.reorder_level };
  });
}

/** "ug000012, UG000014-UG000016" -> the IDs, as the database reads them. */
export function parseCodes(text: string): string[] {
  const out: string[] = [];
  for (const part of text.toUpperCase().trim().split(/[\s,;/]+/).filter(Boolean)) {
    const m = /^UG(\d{6,})(?:-(?:UG)?(\d{6,}))?$/.exec(part);
    if (!m) throw new Error(`${part} is not a stock ID (stock IDs look like UG000123)`);
    if (!m[2]) { out.push(part); continue; }
    const a = Number(m[1]); const b = Number(m[2]);
    if (b < a || b - a > 199) throw new Error(`The range ${part} is not valid (at most 200 IDs)`);
    for (let i = a; i <= b; i++) out.push('UG' + String(i).padStart(m[1].length, '0'));
  }
  if (out.length > 200) throw new Error('At most 200 stock IDs at a time');
  return out;
}

export const lotByCode = (lots: StockLot[], code: string) => lots.find((l) => l.code === code.toUpperCase().trim());

/** Writes IDs compactly: consecutive numbers become a range (UG000012-UG000015). */
export function compactCodes(codes: string[]): string[] {
  const nums = [...new Set(codes)].map((c) => ({ c, n: Number(c.slice(2)), w: c.length - 2 })).sort((a, b) => a.n - b.n);
  const out: string[] = [];
  for (let i = 0; i < nums.length;) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1].n === nums[j].n + 1 && nums[j + 1].w === nums[i].w) j++;
    out.push(j - i >= 2 ? `${nums[i].c}-${nums[j].c}` : nums.slice(i, j + 1).map((x) => x.c).join(', '));
    i = j + 1;
  }
  return out.flatMap((x) => x.split(', '));
}

/**
 * Invoice lines for stock IDs: one line per product, the IDs in the line's ID
 * column (at most 60 characters, so long lists are split over several lines).
 * Units count one each; a batch line starts at quantity 1 for the user to set.
 */
export function invoiceLinesFor(data: Pick<StockData, 'lots' | 'products'>, text: string): { item_code: string; description: string; quantity: number; unit_price: number }[] {
  const codes = parseCodes(text);
  if (!codes.length) throw new Error('Enter at least one stock ID');
  const byProduct = new Map<string, string[]>();
  for (const c of codes) {
    const lot = lotByCode(data.lots, c);
    if (!lot) throw new Error(`Stock ID ${c} does not exist`);
    byProduct.set(lot.product_id, [...(byProduct.get(lot.product_id) ?? []), c]);
  }
  const lines: { item_code: string; description: string; quantity: number; unit_price: number }[] = [];
  for (const [pid, list] of byProduct) {
    const p = data.products.find((x) => x.id === pid)!;
    if (p.tracking === 'batch') { for (const c of list) lines.push({ item_code: c, description: p.name, quantity: 1, unit_price: 0 }); continue; }
    let chunk: string[] = [];
    const flush = () => {
      if (!chunk.length) return;
      lines.push({ item_code: chunk.join(', '), description: p.name, quantity: chunk.reduce((n, x) => n + (x.includes('-') ? parseCodes(x).length : 1), 0), unit_price: 0 });
      chunk = [];
    };
    for (const part of compactCodes(list)) {
      if ([...chunk, part].join(', ').length > 60) flush();
      chunk.push(part);
    }
    flush();
  }
  return lines;
}
