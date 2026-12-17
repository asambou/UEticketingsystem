// Demo sales deals, following migration 014 and using the same calculations
// as the front end (src/deals.ts).
import type { Backend } from './backend';
import { ConflictError } from './backend';
import { dealFigures, proformaLines } from '../deals';
import type { Area, Deal, DealCost, DealData, DealEvent, DealLine, InvoiceLevel, Profile } from '../types';

export interface DemoDealState {
  deals: Deal[];
  lines: Record<string, DealLine[]>;
  costs: Record<string, DealCost[]>;
  events: DealEvent[];
  seq: { deal: number; event: number };
}

export const seedDeals = (): DemoDealState => ({ deals: [], lines: {}, costs: {}, events: [], seq: { deal: 0, event: 0 } });

interface Access {
  areaLevel(p: Profile, area: Area): InvoiceLevel;
  inGroup(p: Profile, key: string): boolean;
  isOwner(p: Profile): boolean;
}

export function demoDeals(state: () => DemoDealState, me: () => Profile, access: Access, invoicing: Backend['invoicing'], changed: () => void) {
  const s = () => state();
  const level = (p: Profile) => access.areaLevel(p, 'sales_calculator');
  const approver = (p: Profile) => level(p) !== 'none' && (access.isOwner(p) || access.inGroup(p, 'management'));
  const actor = (need: 'read' | 'write') => {
    const a = me();
    const l = level(a);
    if (l === 'none' || (need === 'write' && l !== 'write')) throw new Error(`You do not have ${need} access to the sales calculator`);
    return a;
  };
  const event = (id: string, a: Profile, action: string, note = '') =>
    s().events.push({ id: ++s().seq.event, deal_id: id, at: new Date().toISOString(), actor_id: a.id, actor_name: a.name, action, note });
  const locked = (id: string, version: number | null) => {
    const d = s().deals.find((x) => x.id === id);
    if (!d) throw new Error('Deal not found');
    if (version === null || d.version !== version) throw new ConflictError();
    return d;
  };
  const touch = (d: Deal, patch: Partial<Deal>) => Object.assign(d, patch, { version: d.version + 1, updated_at: new Date().toISOString() });
  const recalc = (d: Deal) => {
    const f = dealFigures(s().lines[d.id] ?? [], s().costs[d.id] ?? [], d);
    return Object.assign(d, {
      item_cost: f.item_cost, extra_cost: f.extra_cost, discount: f.discount, net_sales: f.net_sales, profit: f.profit, tax: f.tax,
      customer_total: f.customer_total, margin_after_costs: f.margin_after_costs, required_sales: f.required_sales, decision: f.decision, needs_ok: f.needs_ok,
    });
  };
  const done = (d: Deal) => { changed(); return structuredClone(d); };

  const api: Backend['deals'] = {
    async save(id, version, deal, lines, costs) {
      const a = actor('write');
      if (!['GMD', 'USD', 'EUR'].includes(deal.currency)) throw new Error('Choose GMD, USD or EUR');
      if (!deal.customer_name.trim()) throw new Error('Customer or project name is required');
      lines.forEach((l, i) => { if (!l.description.trim()) throw new Error(`Line ${i + 1} needs a description`); });
      costs.forEach((c, i) => { if (!c.description.trim()) throw new Error(`Extra cost ${i + 1} needs a description`); });
      let d = s().deals.find((x) => x.id === id);
      if (d) {
        d = locked(id, version);
        if (d.status === 'converted' || d.status === 'lost') throw new Error('This deal is closed');
      } else {
        const year = (deal.quote_date || new Date().toISOString()).slice(0, 4);
        d = {
          id, number: `DEAL${year}${String(++s().seq.deal).padStart(3, '0')}`, status: 'draft', prepared_by: a.id, prepared_by_name: a.name,
          approved_by: null, approved_by_name: null, approved_at: null, review_note: '', proforma_id: null, created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(), version: 0,
        } as unknown as Deal;
        s().deals.push(d);
      }
      touch(d, {
        title: deal.title.trim(), customer_id: deal.customer_id ?? null, customer_name: deal.customer_name.trim(), customer_phone: deal.customer_phone.trim(),
        customer_address: deal.customer_address, quote_date: deal.quote_date, currency: deal.currency, target_markup: Number(deal.target_markup),
        min_markup: Number(deal.min_markup), discount_pct: Number(deal.discount_pct) || 0, vat_rate: Number(deal.vat_rate), tax_mode: deal.tax_mode,
        notes: deal.notes, status: 'draft', approved_by: null, approved_by_name: null, approved_at: null,
      });
      s().lines[id] = lines.map((l) => ({ description: l.description.trim(), qty: Number(l.qty) || 0, unit_cost: Number(l.unit_cost) || 0,
        price: l.price === null || l.price === undefined || String(l.price) === '' ? null : Number(l.price), bundle: l.bundle.trim() }));
      s().costs[id] = costs.map((c) => ({ description: c.description.trim(), qty: Number(c.qty) || 0, unit_cost: Number(c.unit_cost) || 0 }));
      recalc(d);
      event(id, a, version === null ? 'created' : 'edited', d.decision);
      return done(d);
    },
    async askOk(id, version) {
      const a = actor('write');
      const d = locked(id, version);
      if (d.status !== 'draft') throw new Error('Only a draft deal can be sent for an OK');
      if (!d.needs_ok) throw new Error('This deal does not need a Management OK');
      touch(d, { status: 'waiting_ok', review_note: '' });
      event(id, a, 'asked_ok');
      return done(d);
    },
    async review(id, version, approve, note) {
      const a = actor('read');
      if (!approver(a)) throw new Error('Only Management can OK a deal');
      const d = locked(id, version);
      if (d.status !== 'waiting_ok') throw new Error('This deal is not waiting for an OK');
      if (d.prepared_by === a.id) throw new Error('You cannot OK a deal you prepared');
      if (!approve && !note.trim()) throw new Error('Say why the deal is sent back');
      touch(d, approve ? { status: 'approved', approved_by: a.id, approved_by_name: a.name, approved_at: new Date().toISOString(), review_note: note.trim() }
        : { status: 'draft', review_note: note.trim() });
      event(id, a, approve ? 'approved' : 'sent_back', note.trim());
      return done(d);
    },
    async convert(id, version, docId) {
      const a = actor('write');
      const d = locked(id, version);
      if (['converted', 'lost', 'waiting_ok'].includes(d.status)) throw new Error('This deal cannot become a proforma now');
      if (d.needs_ok && d.status !== 'approved') throw new Error('This deal needs a Management OK first');
      if (d.net_sales <= 0) throw new Error('Enter selling prices first');
      const lines = s().lines[id] ?? [];
      const doc = await invoicing.save(docId, null, {
        kind: 'proforma',
        ...(d.customer_id ? { customer_id: d.customer_id } : { customer: { name: d.customer_name, code: '', address: d.customer_address, phone: d.customer_phone, email: '', vat_no: '' } }),
        title: d.title, issue_date: new Date().toISOString().slice(0, 10), valid_until: 'Two weeks', currency: d.currency,
        vat_rate: d.tax_mode === 'added' ? d.vat_rate : 0, discount_kind: d.discount > 0 ? 'amount' : 'none', discount_value: d.discount,
        terms: d.notes, show_bank_details: false,
      }, proformaLines(lines, dealFigures(lines, s().costs[id] ?? [], d)));
      touch(d, { status: 'converted', proforma_id: doc.id });
      event(id, a, 'converted', doc.number);
      changed();
      return doc;
    },
    async markLost(id, version, note) {
      const a = actor('write');
      const d = locked(id, version);
      if (d.status === 'converted' || d.status === 'lost') throw new Error('This deal is closed');
      if (!note.trim()) throw new Error('Say why the deal was lost');
      touch(d, { status: 'lost', review_note: note.trim() });
      event(id, a, 'lost', note.trim());
      return done(d);
    },
  };

  function data(): DealData | null {
    const p = me();
    const l = level(p);
    if (l === 'none') return null;
    return structuredClone({ level: l, approver: approver(p), deals: s().deals, lines: s().lines, costs: s().costs, events: s().events });
  }
  return { api, data };
}
