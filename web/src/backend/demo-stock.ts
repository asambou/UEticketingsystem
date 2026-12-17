// Demo stock, following migration 018: stores, products, stock IDs (one per
// unit or per batch), and moves. Stock leaves once per ID: by the store admin,
// on a ticket, on an approved invoice, or in a cash sale.
import type { Backend } from './backend';
import { lotLeft, parseCodes } from '../stock';
import type { Area, InvoiceDocument, InvoiceLevel, InvoiceLine, Profile, StockData, StockLot, StockMove, StockProduct, StockStore, StockWarning } from '../types';

export interface DemoStockState { stores: StockStore[]; products: StockProduct[]; lots: StockLot[]; moves: StockMove[]; warnings: StockWarning[]; seq: number }

const MAIN = 'demo-store-main';

export function seedStock(catalogue: { name: string; unit: string }[]): DemoStockState {
  const s: DemoStockState = {
    stores: [{ id: MAIN, name: 'Main store', is_main: true, active: true }, { id: 'demo-store-2', name: 'Branch store (demo)', is_main: false, active: true }],
    products: catalogue.map((c, i) => ({ id: `demo-prod-${i + 1}`, name: c.name, unit: c.unit, category: 'energy', tracking: c.unit === 'Unit' ? 'unit' : 'batch',
      catalogue_name: c.name, reorder_level: 0, active: true })),
    lots: [], moves: [], warnings: [], seq: 0,
  };
  s.products.push({ id: 'demo-prod-rice', name: 'Rice 50kg bag (demo)', unit: 'Piece', category: 'commodities', tracking: 'batch', catalogue_name: null, reorder_level: 20, active: true });
  // A little stock to start with: three batteries and some cable, if the list has them.
  const unit = s.products.find((p) => p.tracking === 'unit');
  const bulk = s.products.find((p) => p.tracking === 'batch' && p.category === 'energy');
  const put = (p: StockProduct, qty: number, cost: number) => {
    const lot: StockLot = { id: `demo-lot-${++s.seq}`, code: 'UG' + String(s.seq).padStart(6, '0'), product_id: p.id, qty_received: qty, unit_cost: cost,
      serial: '', supplier: 'Demo supplier', received_at: new Date().toISOString(), received_by_name: 'Demo Operations Officer' };
    s.lots.push(lot);
    s.moves.push({ id: s.moves.length + 1, lot_id: lot.id, kind: 'receive', qty, from_store: null, to_store: MAIN, ticket_id: null, document_id: null,
      sales_entry_id: null, billed_document_id: null, returned_by_move: null, note: '', by_name: 'Demo Operations Officer', at: lot.received_at });
  };
  if (unit) for (let i = 0; i < 3; i++) put(unit, 1, 45000);
  if (bulk) put(bulk, 100, 350);
  put(s.products.find((p) => p.id === 'demo-prod-rice')!, 40, 1400);
  return s;
}

interface Access { areaLevel(p: Profile, area: Area): InvoiceLevel }
interface Hooks {
  /** Records the material on the ticket, as add_ticket_material does; returns nothing. */
  recordTicketMaterial(ticketId: string, product: StockProduct, qty: number, code: string, lotId: string): void;
  canUpdateTicket(ticketId: string): boolean;
  ticketNumber(ticketId: string): string;
  addSale(id: string, line: string, date: string, customer: string, item: string, qty: number, unitPrice: number, currency: string, note: string): Promise<unknown>;
}

export function demoStock(state: () => DemoStockState, me: () => Profile, access: Access, hooks: Hooks, changed: () => void) {
  const level = () => access.areaLevel(me(), 'stock');
  const writer = () => {
    if (level() !== 'write') throw new Error('You do not have write access to stock');
    return me();
  };
  const s = state;
  const product = (id: string) => s().products.find((p) => p.id === id)!;
  const move = (m: Omit<StockMove, 'id' | 'at' | 'billed_document_id' | 'returned_by_move' | 'ticket_id' | 'document_id' | 'sales_entry_id'> & Partial<StockMove>) => {
    const row: StockMove = { ticket_id: null, document_id: null, sales_entry_id: null, billed_document_id: null, returned_by_move: null, ...m, id: s().moves.length + 1, at: new Date().toISOString() };
    s().moves.push(row);
    return row;
  };
  const left = (lotId: string, store?: string) => lotLeft(s().moves, lotId, store);
  const lot = (code: string) => {
    const l = s().lots.find((x) => x.code === code);
    if (!l) throw new Error(`Stock ID ${code} does not exist`);
    return l;
  };
  /** Takes qty out, main store first; returns what could not be taken. */
  const take = (l: StockLot, qty: number, kind: StockMove['kind'], by: string, note: string, refs: Partial<StockMove> = {}) => {
    let need = qty;
    for (const st of [...s().stores].sort((a, b) => Number(b.is_main) - Number(a.is_main) || a.name.localeCompare(b.name))) {
      if (need <= 0) break;
      const here = left(l.id, st.id);
      if (here <= 0) continue;
      const q = Math.min(here, need);
      move({ lot_id: l.id, kind, qty: q, from_store: st.id, to_store: null, note, by_name: by, ...refs });
      need -= q;
    }
    return need;
  };
  const forUse = (codes: string, qty: number | null) => {
    const list = parseCodes(codes);
    if (!list.length) throw new Error('Enter at least one stock ID');
    return list.map((c) => {
      const l = lot(c); const p = product(l.product_id); const all = left(l.id);
      if (p.tracking === 'unit') {
        if (all < 1) throw new Error(`${c} (${p.name}) is already out of stock`);
        return { l, p, qty: 1 };
      }
      if (list.length > 1) throw new Error('Give one batch ID at a time, with its quantity');
      if (!qty || qty <= 0) throw new Error(`Enter the quantity taken from batch ${c}`);
      if (qty > all) throw new Error(`Batch ${c} (${p.name}) has only ${all} ${p.unit} left`);
      return { l, p, qty };
    });
  };
  const store = (id: string, mustBeActive = true) => {
    const st = s().stores.find((x) => x.id === id && (!mustBeActive || x.active));
    if (!st) throw new Error('Choose a store');
    return st;
  };

  const api: Backend['stock'] = {
    async saveStore(id, name, active) {
      writer();
      const n = name.trim();
      if (n.length < 2 || n.length > 80) throw new Error('Give the store a name (2 to 80 characters)');
      if (s().stores.some((x) => x.id !== id && x.name.toLowerCase() === n.toLowerCase())) throw new Error('A store with that name already exists');
      let st = s().stores.find((x) => x.id === id);
      if (st?.is_main && !active) throw new Error('The main store cannot be closed');
      if (st && !active && s().lots.some((l) => left(l.id, st!.id) > 0)) throw new Error(`Move the stock out of ${st.name} before closing it`);
      if (st) Object.assign(st, { name: n, active }); else { st = { id, name: n, is_main: false, active }; s().stores.push(st); }
      changed();
      return structuredClone(st);
    },
    async saveStoreDetails(id, d) {
      writer();
      const email = d.keeper_email.trim().toLowerCase();
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('That email address does not look right');
      const st = s().stores.find((x) => x.id === id);
      if (!st) throw new Error('Store not found');
      Object.assign(st, { location: d.location.trim(), keeper_name: d.keeper_name.trim(), keeper_email: email, phone: d.phone.trim(), hours: d.hours.trim() });
      changed();
      return structuredClone(st);
    },
    async saveProduct(id, p) {
      writer();
      const n = p.name.trim();
      if (n.length < 2 || n.length > 120) throw new Error('Give the product a name (2 to 120 characters)');
      if (!p.unit.trim()) throw new Error('Choose a unit');
      if (s().products.some((x) => x.id !== id && x.name.toLowerCase() === n.toLowerCase())) throw new Error('A product with that name already exists');
      if (p.reorder_level < 0) throw new Error('The reorder level cannot be negative');
      let row = s().products.find((x) => x.id === id);
      if (row && row.tracking !== p.tracking && s().lots.some((l) => l.product_id === id)) throw new Error('This product already has stock IDs, so how it is counted cannot change');
      if (row?.catalogue_name && row.name.toLowerCase() !== n.toLowerCase()) throw new Error('This product comes from the materials list; its name stays the same');
      if (row) Object.assign(row, { ...p, name: n }); else { row = { id, ...p, name: n, catalogue_name: null }; s().products.push(row); }
      changed();
      return structuredClone(row);
    },
    async receive(productId, storeId, qty, unitCost, serials, supplier, note) {
      const a = writer();
      const p = s().products.find((x) => x.id === productId && x.active);
      if (!p) throw new Error('Choose a product');
      store(storeId);
      if (!(qty > 0)) throw new Error('Enter the quantity received');
      if (unitCost !== null && unitCost < 0) throw new Error('The unit cost cannot be negative');
      if (p.tracking === 'unit' && (!Number.isInteger(qty) || qty > 500)) throw new Error('Units are received as a whole number, at most 500 at a time');
      if (p.tracking === 'unit' && serials.length > qty) throw new Error('More serial numbers than units');
      const out: StockLot[] = [];
      for (let i = 0; i < (p.tracking === 'unit' ? qty : 1); i++) {
        const l: StockLot = { id: `demo-lot-${++s().seq}`, code: 'UG' + String(s().seq).padStart(6, '0'), product_id: p.id, qty_received: p.tracking === 'unit' ? 1 : qty,
          unit_cost: unitCost, serial: (serials[i] ?? '').trim(), supplier: supplier.trim(), received_at: new Date().toISOString(), received_by_name: a.name };
        s().lots.push(l);
        move({ lot_id: l.id, kind: 'receive', qty: l.qty_received, from_store: null, to_store: storeId, note, by_name: a.name });
        out.push(structuredClone(l));
      }
      changed();
      return out;
    },
    async transfer(codes, qty, from, to, note) {
      const a = writer();
      if (from === to) throw new Error('Choose two different stores');
      store(to); store(from, false);
      const list = parseCodes(codes);
      if (!list.length) throw new Error('Enter at least one stock ID');
      for (const c of list) {
        const l = lot(c); const p = product(l.product_id);
        if (p.tracking === 'batch' && list.length > 1) throw new Error('Give one batch ID at a time, with its quantity');
        const q = p.tracking === 'unit' ? 1 : qty;
        if (!q || q <= 0) throw new Error('Enter the quantity to move');
        if (left(l.id, from) < q) throw new Error(`${c} (${p.name}) is not in that store in that quantity`);
        move({ lot_id: l.id, kind: 'transfer', qty: q, from_store: from, to_store: to, note, by_name: a.name });
      }
      changed();
      return list.length;
    },
    async issue(codes, qty, note) {
      const a = writer();
      if (!note.trim()) throw new Error('Say what the stock was issued for');
      const use = forUse(codes, qty);
      for (const x of use) take(x.l, x.qty, 'issue', a.name, note.trim());
      changed();
      return use.length;
    },
    async count(code, storeId, counted, note) {
      const a = writer();
      const l = lot(code.toUpperCase().trim()); const p = product(l.product_id);
      store(storeId, false);
      if (!(counted >= 0)) throw new Error('Enter what was counted (zero or more)');
      if (p.tracking === 'unit' && counted !== 0 && counted !== 1) throw new Error('A unit is either there (1) or not (0)');
      if (!note.trim()) throw new Error('Say why the count differs');
      const diff = counted - left(l.id, storeId);
      if (diff > 0) move({ lot_id: l.id, kind: 'count', qty: diff, from_store: null, to_store: storeId, note: note.trim(), by_name: a.name });
      if (diff < 0) move({ lot_id: l.id, kind: 'count', qty: -diff, from_store: storeId, to_store: null, note: note.trim(), by_name: a.name });
      changed();
      return diff;
    },
    async returnMove(moveId, storeId, note) {
      const a = writer();
      const m = s().moves.find((x) => x.id === moveId);
      if (!m || !['ticket', 'issue'].includes(m.kind) || m.to_store) throw new Error('Only stock used on a ticket or issued can be returned here');
      if (m.returned_by_move) throw new Error('This stock has already been returned');
      if (m.billed_document_id) throw new Error('This stock is on an approved invoice; cancel the invoice instead');
      store(storeId);
      const r = move({ lot_id: m.lot_id, kind: 'return', qty: m.qty, from_store: null, to_store: storeId, ticket_id: m.ticket_id, note, by_name: a.name });
      m.returned_by_move = r.id;
      changed();
    },
    async resolveWarning(id) {
      const a = writer();
      const w = s().warnings.find((x) => x.id === id && !x.resolved);
      if (!w) throw new Error('Warning not found or already resolved');
      Object.assign(w, { resolved: true, resolved_by_name: a.name });
      changed();
    },
    async useOnTicket(ticketId, codes, qty) {
      const a = me();
      if (!hooks.canUpdateTicket(ticketId) && level() !== 'write') throw new Error('Only the assigned technician or the store admin may mark stock on this ticket');
      const use = forUse(codes, qty);
      for (const x of use) {
        hooks.recordTicketMaterial(ticketId, x.p, x.qty, x.l.code, x.l.id);
        take(x.l, x.qty, 'ticket', a.name, `Ticket ${hooks.ticketNumber(ticketId)}`, { ticket_id: ticketId });
      }
      changed();
      return use.length;
    },
    async sale(id, line, date, customer, codes, qty, unitPrice, currency, note) {
      const use = forUse(codes, qty);
      if (new Set(use.map((x) => x.p.id)).size > 1) throw new Error('One sale is for one product; record other products as separate sales');
      const total = use.reduce((n, x) => n + x.qty, 0);
      await hooks.addSale(id, line, date, customer, use[0].p.name, total, unitPrice, currency, `${note} Stock: ${use.map((x) => x.l.code).join(', ')}`.trim());
      for (const x of use) take(x.l, x.qty, 'cash_sale', me().name, 'Cash sale', { sales_entry_id: id });
      changed();
    },
  };

  /** A cash sale was cancelled: its stock goes back where it came from. */
  function saleCancelled(entryId: string) {
    for (const m of s().moves.filter((x) => x.sales_entry_id === entryId && x.kind === 'cash_sale' && !x.returned_by_move)) {
      const r = move({ lot_id: m.lot_id, kind: 'return', qty: m.qty, from_store: null, to_store: m.from_store, sales_entry_id: entryId, note: 'Sale cancelled', by_name: me().name });
      m.returned_by_move = r.id;
    }
  }

  /** An invoice was approved or cancelled: same rules as the database trigger. */
  function invoiceStatus(d: InvoiceDocument, lines: InvoiceLine[], from: string) {
    const warn = (code: string, message: string) => s().warnings.push({ id: s().warnings.length + 1, at: new Date().toISOString(), code, document_id: d.id, message, resolved: false, resolved_by_name: null });
    if (d.kind !== 'invoice' || d.legacy) return;
    if (d.status === 'approved' && from !== 'approved') {
      for (const ln of lines.filter((x) => /UG\d{6}/i.test(x.item_code))) {
        let codes: string[];
        try { codes = parseCodes(ln.item_code); } catch (e) { warn(ln.item_code, `${d.number} line ${ln.position}: ${(e as Error).message}`); continue; }
        for (const c of codes) {
          const l = s().lots.find((x) => x.code === c);
          if (!l) { warn(c, `${d.number}: stock ID ${c} does not exist`); continue; }
          const p = product(l.product_id);
          let need = p.tracking === 'unit' ? 1 : codes.length === 1 ? ln.quantity : null;
          if (need === null) { warn(c, `${d.number}: batch ${c} shares a line with other IDs; quantity not known, nothing taken`); continue; }
          for (const m of s().moves.filter((x) => x.lot_id === l.id && x.kind === 'ticket' && !x.billed_document_id && !x.returned_by_move)) {
            if (need <= 0) break;
            m.billed_document_id = d.id; need -= m.qty;
          }
          if (need > 0) {
            const short = take(l, need, 'invoice', me().name, `Invoice ${d.number}`, { document_id: d.id });
            if (short > 0) warn(c, `${d.number}: ${short} ${p.unit} of ${p.name} (${c}) was not in stock`);
          }
        }
      }
    } else if (d.status === 'cancelled' && from === 'approved') {
      for (const m of s().moves.filter((x) => x.document_id === d.id && x.kind === 'invoice' && !x.returned_by_move)) {
        const r = move({ lot_id: m.lot_id, kind: 'return', qty: m.qty, from_store: null, to_store: m.from_store, document_id: d.id, note: `Invoice ${d.number} cancelled`, by_name: me().name });
        m.returned_by_move = r.id;
      }
      for (const m of s().moves.filter((x) => x.billed_document_id === d.id)) m.billed_document_id = null;
    }
  }

  /** A new material on the list becomes a product. */
  function materialAdded(name: string, unit: string) {
    if (s().products.some((p) => p.name.toLowerCase() === name.toLowerCase())) return;
    s().products.push({ id: `demo-prod-${s().products.length + 1}-${Date.now()}`, name, unit, category: 'energy', tracking: unit === 'Unit' ? 'unit' : 'batch', catalogue_name: name, reorder_level: 0, active: true });
  }

  const data = (): StockData | null => (level() === 'none' ? null : structuredClone({ level: level(), stores: s().stores, products: s().products, lots: s().lots, moves: s().moves, warnings: s().warnings }));
  return { api, data, saleCancelled, invoiceStatus, materialAdded };
}
