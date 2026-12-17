// Demo invoicing: fictional documents in the browser. The rules copy the
// migration 008 functions so the demo behaves like the real system
// (tests/invoicing.test.ts checks the main ones).
import type { Backend } from './backend';
import { ConflictError } from './backend';
import { cents, invoiceTotals, outstanding } from '../invoicing';
import { addDays } from '../domain';
import type {
  AccessGroup, Area, Rights, InvoiceCustomer, InvoiceData, InvoiceDocument, InvoiceDraft, InvoiceEvent, InvoiceLevel, InvoiceLine, InvoiceLineInput, InvoiceSettings,
  Profile, StaffRole,
} from '../types';

export interface DemoInvoiceState {
  ownerId: string;
  /** Access groups, as in migration 012. */
  groups: AccessGroup[];
  members: Record<string, string[]>;
  approvers: string[];
  settings: InvoiceSettings;
  stamp: string | null;
  customers: InvoiceCustomer[];
  documents: InvoiceDocument[];
  lines: Record<string, InvoiceLine[]>;
  events: InvoiceEvent[];
  seq: { event: number; SLI: number; RCT: number; customer: number };
}

// A plain circular mark: clearly a demo stamp, not the company's.
const DEMO_STAMP = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><g fill="none" stroke="#1d4fa3" stroke-width="3" opacity="0.85">'
  + '<circle cx="60" cy="60" r="55"/><circle cx="60" cy="60" r="42"/></g>'
  + '<text x="60" y="56" text-anchor="middle" font-family="sans-serif" font-size="15" font-weight="700" fill="#1d4fa3">DEMO</text>'
  + '<text x="60" y="74" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#1d4fa3">APPROVED</text></svg>');

const blankDoc = (): Omit<InvoiceDocument, 'id' | 'kind' | 'number' | 'status' | 'customer_id' | 'customer' | 'currency' | 'prepared_by' | 'prepared_by_name'> => ({
  legacy: false, title: '', issue_date: null, valid_until: '', vat_rate: 15, discount_kind: 'none', discount_value: 0, terms: '',
  show_bank_details: false, subtotal: 0, discount_amount: 0, vat_amount: 0, total: 0, paid_amount: 0, payment_method: '',
  payment_reference: '', payment_date: null, source_id: null, submitted_at: null, approved_by: null, approved_by_name: null,
  approved_at: null, review_note: '', created_at: new Date().toISOString(), updated_at: new Date().toISOString(), version: 1, legacy_source: null,
});

export function seedInvoices(day: string): DemoInvoiceState {
  const year = day.slice(0, 4);
  const s: DemoInvoiceState = {
    ownerId: 'demo-ops',
    groups: [
      { key: 'management', label: 'Management', rights: { invoicing: 'write', sales_calculator: 'write', sales_report: 'write', stock: 'write' } },
      { key: 'sales', label: 'Sales and business development', rights: { invoicing: 'write', sales_calculator: 'write', sales_report: 'write', stock: 'read' } },
      { key: 'finance', label: 'Finance', rights: { invoicing: 'write', sales_calculator: 'write', sales_report: 'write', stock: 'read' } },
      { key: 'operations', label: 'Operations', rights: { invoicing: 'read', sales_calculator: 'write', sales_report: 'read', stock: 'write' } },
      { key: 'technical', label: 'Technical', rights: { invoicing: 'none', sales_calculator: 'none', sales_report: 'none', stock: 'read' } },
      { key: 'stores', label: 'Stores and logistics', rights: { invoicing: 'none', sales_calculator: 'none', sales_report: 'none', stock: 'write' } },
    ],
    members: { management: [], stores: [], sales: ['demo-sales'], finance: ['demo-finance'], operations: ['demo-ops'], technical: ['demo-tech-a', 'demo-tech-b', 'demo-tech-c', 'demo-tech-d'] },
    approvers: [],
    settings: {
      company: { name: 'Demo Energy Company Ltd', address: '1 Example Road\nThe Gambia', phone: '000 0000' },
      default_vat: 15, bank_details: { USD: 'Demo Bank\nAccount name: Demo Energy\nAccount number: 0000 0000 0000' }, footer: 'Fictional documents for the demo',
    },
    stamp: DEMO_STAMP,
    customers: [
      { id: 'demo-cust-1', code: 'CL', name: 'Coastal Lodge (demo)', address: 'Kololi', phone: '000 0001', email: '', vat_no: '' },
      { id: 'demo-cust-2', code: 'RO', name: 'Riverside Office (demo)', address: 'Banjul', phone: '000 0002', email: '', vat_no: '' },
    ],
    documents: [], lines: {}, events: [], seq: { event: 0, SLI: 0, RCT: 0, customer: 2 },
  };
  const add = (id: string, kind: 'proforma' | 'invoice', customer: InvoiceCustomer, title: string, status: InvoiceDocument['status'],
    by: [string, string], lines: InvoiceLineInput[], offset: number) => {
    const t = invoiceTotals(lines, 15, 'none', 0);
    const d: InvoiceDocument = {
      ...blankDoc(), id, kind, number: `SLI${year}${String(++s.seq.SLI).padStart(3, '0')}`, status, customer_id: customer.id,
      customer: { code: customer.code, name: customer.name, address: customer.address, phone: customer.phone, email: customer.email, vat_no: customer.vat_no },
      currency: 'GMD', title, issue_date: addDays(day, offset), valid_until: 'Two weeks', prepared_by: by[0], prepared_by_name: by[1],
      subtotal: t.subtotal, vat_amount: t.vat, total: t.total,
      ...(status === 'approved' ? { approved_by: 'demo-ops', approved_by_name: 'Demo Operations Officer', approved_at: new Date().toISOString() } : {}),
      ...(status === 'submitted' ? { submitted_at: new Date().toISOString() } : {}),
    };
    s.documents.push(d);
    s.lines[id] = lines.map((l, i) => ({ ...l, position: i + 1, line_total: t.lines[i] }));
    s.events.push({ id: ++s.seq.event, document_id: id, at: d.created_at, actor_id: by[0], actor_name: by[1], action: 'created', note: '', detail: {} });
  };
  const sales: [string, string] = ['demo-sales', 'Demo Sales'];
  add('demo-doc-1', 'proforma', s.customers[0], 'Proforma invoice for a solar backup system (demo)', 'approved', sales,
    [{ item_code: 'INV-5K', description: '5 kVA inverter', quantity: 1, unit_price: 45000 },
      { item_code: 'BAT-200', description: '200 Ah battery', quantity: 4, unit_price: 20000 },
      { item_code: 'INS', description: 'Installation', quantity: 1, unit_price: 10000 }], -6);
  add('demo-doc-2', 'invoice', s.customers[1], 'Invoice for battery replacement (demo)', 'submitted', sales,
    [{ item_code: 'BAT-200', description: '200 Ah battery', quantity: 2, unit_price: 20000 }], -1);
  add('demo-doc-3', 'proforma', s.customers[1], 'Proforma invoice for a load assessment (demo)', 'draft', sales,
    [{ item_code: 'LA', description: 'Site load assessment', quantity: 1, unit_price: 3500 }], 0);
  return s;
}

export function demoInvoicing(state: () => DemoInvoiceState, me: () => Profile, _roles: () => StaffRole[], profiles: () => Profile[], changed: () => void) {
  /** Set by the demo stock: told when a document is approved or cancelled. */
  const hooks: { status?: (d: InvoiceDocument, lines: InvoiceLine[], from: string) => void } = {};
  const s = () => state();
  const RANK: Record<InvoiceLevel, number> = { none: 0, read: 1, write: 2 };
  const areaLevel = (p: Profile | undefined, area: Area): InvoiceLevel => {
    if (!p || !p.active) return 'none';
    if (p.id === s().ownerId) return 'write';
    let best: InvoiceLevel = 'none';
    for (const g of s().groups) {
      const l = g.rights[area] ?? 'none';
      if ((s().members[g.key] ?? []).includes(p.id) && RANK[l] > RANK[best]) best = l;
    }
    return best;
  };
  const level = (p: Profile | undefined) => areaLevel(p, 'invoicing');
  const owner = () => { if (me().id !== s().ownerId) throw new Error('Only the owners manage groups'); };
  const dropApproversWithoutAccess = () => { s().approvers = s().approvers.filter((id) => level(profiles().find((p) => p.id === id)) !== 'none'); };
  const approver = (p: Profile) => level(p) !== 'none' && (p.id === s().ownerId || s().approvers.includes(p.id));
  const actor = (need: 'read' | 'write') => {
    const a = me();
    const l = level(a);
    if (l === 'none' || (need === 'write' && l !== 'write')) throw new Error(`You do not have ${need} access to invoicing`);
    return a;
  };
  const event = (id: string, a: Profile, action: string, note = '', detail: Record<string, unknown> = {}) =>
    s().events.push({ id: ++s().seq.event, document_id: id, at: new Date().toISOString(), actor_id: a.id, actor_name: a.name, action, note, detail });
  const nextNumber = (series: 'SLI' | 'RCT', date: string | null) => {
    const y = (date || new Date().toISOString()).slice(0, 4);
    let n: string;
    do n = `${series}${y}${String(++s().seq[series]).padStart(3, '0')}`; while (s().documents.some((d) => d.number === n));
    return n;
  };
  const locked = (id: string, version: number | null) => {
    const d = s().documents.find((x) => x.id === id);
    if (!d) throw new Error('Document not found');
    if (d.legacy) throw new Error('Imported workbook documents are kept as issued and cannot be changed');
    if (version === null || d.version !== version) throw new ConflictError();
    return d;
  };
  const touch = (d: InvoiceDocument, patch: Partial<InvoiceDocument>) => {
    Object.assign(d, patch, { version: d.version + 1, updated_at: new Date().toISOString() });
    return d;
  };
  const recalc = (d: InvoiceDocument) => {
    if (d.kind === 'receipt') return Object.assign(d, { subtotal: d.paid_amount, discount_amount: 0, vat_amount: 0, total: d.paid_amount });
    const ls = s().lines[d.id] ?? [];
    const t = invoiceTotals(ls, d.vat_rate, d.discount_kind, d.discount_value);
    ls.forEach((l, i) => (l.line_total = t.lines[i]));
    return Object.assign(d, { subtotal: t.subtotal, discount_amount: t.discount, vat_amount: t.vat, total: t.total });
  };
  const done = (d: InvoiceDocument) => { changed(); return structuredClone(d); };

  const api: Backend['invoicing'] = {
    async save(id, version, doc: InvoiceDraft, lines) {
      const a = actor('write');
      const existing = s().documents.find((x) => x.id === id);
      let d: InvoiceDocument;
      if (existing) {
        d = locked(id, version);
        if (d.status !== 'draft' && d.status !== 'returned') throw new Error('Only draft or returned documents can be edited');
        if (d.kind === 'receipt') throw new Error('Receipts are changed by recording the payment again');
      } else if (doc.kind !== 'proforma' && doc.kind !== 'invoice') {
        throw new Error('Choose Proforma invoice or Invoice');
      }
      let cust: InvoiceCustomer | undefined;
      if (doc.customer_id) {
        cust = s().customers.find((c) => c.id === doc.customer_id);
        if (!cust) throw new Error('Customer not found');
      } else {
        const c = doc.customer;
        if (!c || !c.name.trim() || c.name.trim().length > 200) throw new Error('Customer name is required');
        cust = { id: `demo-cust-${++s().seq.customer}`, code: c.code.trim(), name: c.name.trim(), address: c.address, phone: c.phone.trim(), email: c.email.trim(), vat_no: c.vat_no.trim() };
        s().customers.push(cust);
      }
      if (!['GMD', 'USD', 'EUR'].includes(doc.currency)) throw new Error('Choose GMD, USD or EUR');
      if (lines.length > 500) throw new Error('A document can have at most 500 lines');
      lines.forEach((l, i) => {
        if (!l.description.trim()) throw new Error(`Line ${i + 1} needs a description`);
        if (!(l.quantity >= 0) || !(l.unit_price >= 0)) throw new Error(`Line ${i + 1} needs a quantity and price of zero or more`);
      });
      if (doc.discount_kind === 'percent' && doc.discount_value > 100) throw new Error('A percentage discount cannot exceed 100');
      const fields: Partial<InvoiceDocument> = {
        customer_id: cust.id, customer: { code: cust.code, name: cust.name, address: cust.address, phone: cust.phone, email: cust.email, vat_no: cust.vat_no },
        title: doc.title.trim(), issue_date: doc.issue_date || new Date().toISOString().slice(0, 10), valid_until: doc.valid_until.trim(),
        currency: doc.currency, vat_rate: Number(doc.vat_rate), discount_kind: doc.discount_kind, discount_value: Number(doc.discount_value) || 0,
        terms: doc.terms, show_bank_details: doc.show_bank_details, status: 'draft',
      };
      if (existing) d = touch(existing, fields);
      else {
        d = { ...blankDoc(), id, kind: doc.kind!, number: nextNumber('SLI', doc.issue_date), status: 'draft', customer_id: cust.id, customer: fields.customer!,
          currency: doc.currency, prepared_by: a.id, prepared_by_name: a.name, ...fields } as InvoiceDocument;
        s().documents.push(d);
      }
      s().lines[id] = lines.map((l, i) => ({ item_code: l.item_code.trim(), description: l.description.trim(), quantity: Number(l.quantity), unit_price: Number(l.unit_price), position: i + 1, line_total: 0 }));
      recalc(d);
      event(id, a, existing ? 'edited' : 'created', '', { total: d.total, lines: lines.length });
      return done(d);
    },
    async submit(id, version) {
      const a = actor('write');
      const d = locked(id, version);
      if (d.status !== 'draft' && d.status !== 'returned') throw new Error('Only draft or returned documents can be submitted');
      if (d.kind !== 'receipt' && !(s().lines[id] ?? []).length) throw new Error('Add at least one line before submitting');
      touch(d, { status: 'submitted', submitted_at: new Date().toISOString(), review_note: '' });
      event(id, a, 'submitted');
      return done(d);
    },
    async review(id, version, approve, note) {
      const a = actor('read');
      if (!approver(a)) throw new Error('You are not an approver');
      const d = locked(id, version);
      if (d.status !== 'submitted') throw new Error('Only submitted documents can be reviewed');
      if (d.prepared_by === a.id) throw new Error('You cannot approve or return a document you prepared');
      if (!approve && !note.trim()) throw new Error('Say why the document is returned');
      if (approve) {
        touch(d, { status: 'approved', approved_by: a.id, approved_by_name: a.name, approved_at: new Date().toISOString(), review_note: note.trim() });
        hooks.status?.(d, s().lines[d.id] ?? [], 'submitted');
        if (d.kind === 'receipt') {
          const inv = s().documents.find((x) => x.id === d.source_id)!;
          const paid = cents(inv.paid_amount + d.paid_amount);
          touch(inv, { paid_amount: paid, status: paid >= inv.total ? 'paid' : inv.status });
          event(inv.id, a, inv.status === 'paid' ? 'paid' : 'payment', '', { receipt: d.number, amount: d.paid_amount });
        }
        event(id, a, 'approved', note.trim());
      } else {
        touch(d, { status: 'returned', review_note: note.trim() });
        event(id, a, 'returned', note.trim());
      }
      return done(d);
    },
    async convert(id, version, newId) {
      const a = actor('write');
      const p = locked(id, version);
      if (p.kind !== 'proforma' || p.status !== 'approved') throw new Error('Only an approved proforma invoice can be converted');
      const today = new Date().toISOString().slice(0, 10);
      const d: InvoiceDocument = {
        ...blankDoc(), id: newId, kind: 'invoice', number: nextNumber('SLI', today), status: 'draft', customer_id: p.customer_id, customer: { ...p.customer },
        title: p.title, issue_date: today, currency: p.currency, vat_rate: p.vat_rate, discount_kind: p.discount_kind, discount_value: p.discount_value,
        terms: p.terms, show_bank_details: p.show_bank_details, source_id: p.id, prepared_by: a.id, prepared_by_name: a.name,
      };
      s().documents.push(d);
      s().lines[newId] = (s().lines[p.id] ?? []).map((l) => ({ ...l }));
      recalc(d);
      touch(p, { status: 'converted' });
      event(p.id, a, 'converted', '', { invoice: d.number });
      event(newId, a, 'created', '', { from: p.number });
      return done(d);
    },
    async pay(invoiceId, receiptId, amount, date, method, reference) {
      const a = actor('write');
      const inv = s().documents.find((x) => x.id === invoiceId);
      if (!inv || inv.kind !== 'invoice' || inv.status !== 'approved' || inv.legacy) throw new Error('Payments are recorded against an approved invoice');
      const left = outstanding(inv, s().documents);
      if (!(amount > 0) || amount > left) throw new Error(`Enter an amount between 0 and the outstanding ${left}`);
      if (!method.trim()) throw new Error('Say how it was paid');
      const d: InvoiceDocument = {
        ...blankDoc(), id: receiptId, kind: 'receipt', number: nextNumber('RCT', date), status: 'draft', customer_id: inv.customer_id,
        customer: { ...inv.customer }, title: `Payment for invoice ${inv.number}`, issue_date: date, currency: inv.currency, vat_rate: 0,
        paid_amount: cents(amount), payment_method: method.trim(), payment_reference: reference.trim(), payment_date: date, source_id: inv.id,
        prepared_by: a.id, prepared_by_name: a.name,
      };
      s().documents.push(d);
      s().lines[receiptId] = [];
      recalc(d);
      event(receiptId, a, 'created', '', { invoice: inv.number, amount: d.total });
      return done(d);
    },
    async cancel(id, version, note) {
      const a = actor('read');
      const d = locked(id, version);
      if (!note.trim()) throw new Error('Say why the document is cancelled');
      if (['draft', 'returned', 'submitted'].includes(d.status)) {
        if (level(a) !== 'write') throw new Error('You do not have write access to invoicing');
      } else if (d.status === 'approved') {
        if (!approver(a)) throw new Error('Only an approver can cancel an approved document');
        if (d.kind === 'invoice' && d.paid_amount > 0) throw new Error('This invoice has payments recorded');
      } else throw new Error('This document cannot be cancelled');
      const from = d.status;
      touch(d, { status: 'cancelled', review_note: note.trim() });
      hooks.status?.(d, s().lines[d.id] ?? [], from);
      event(id, a, 'cancelled', note.trim());
      return done(d);
    },
    async updateSettings(next) {
      if (me().id !== s().ownerId) throw new Error('Only the invoicing owner changes settings');
      if (!next.company.name.trim()) throw new Error('The company name is required');
      s().settings = structuredClone(next);
      changed();
    },
    async setStamp(image) {
      if (me().id !== s().ownerId) throw new Error('Only the invoicing owner changes the stamp');
      s().stamp = image || null;
      changed();
    },
  };

  function data(): InvoiceData | null {
    const p = me();
    const l = level(p);
    if (l === 'none') return null;
    return structuredClone({
      rights: { level: l, approver: approver(p), owner: p.id === s().ownerId },
      settings: s().settings, stamp: s().stamp, customers: s().customers, documents: s().documents, lines: s().lines, events: s().events,
    });
  }
  const access: Backend['access'] = {
    async overview() {
      owner();
      return structuredClone({
        groups: s().groups,
        people: profiles().filter((p) => p.active).map((p) => ({
          id: p.id, name: p.name, role: p.role, groups: s().groups.filter((g) => (s().members[g.key] ?? []).includes(p.id)).map((g) => g.key),
          approver: p.id === s().ownerId || s().approvers.includes(p.id), owner: p.id === s().ownerId, invoicing: level(p),
        })),
      });
    },
    async createGroup(label) {
      owner();
      const name = label.trim();
      if (name.length < 2 || name.length > 60) throw new Error('Give the group a name (2 to 60 characters)');
      if (s().groups.some((g) => g.label.toLowerCase() === name.toLowerCase())) throw new Error('A group with that name already exists');
      let key = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30);
      if (!/^[a-z]/.test(key)) key = 'g_' + key;
      while (s().groups.some((g) => g.key === key)) key += '_2';
      s().groups.push({ key, label: name, rights: { invoicing: 'none', sales_calculator: 'none', sales_report: 'none' } });
      s().members[key] = [];
      changed();
      return key;
    },
    async setRight(group, area, lvl) {
      owner();
      const g = s().groups.find((x) => x.key === group);
      if (!g) throw new Error('Group not found');
      g.rights[area] = lvl;
      dropApproversWithoutAccess();
      changed();
    },
    async setMember(group, profileId, member) {
      owner();
      if (!s().groups.some((x) => x.key === group)) throw new Error('Group not found');
      if (!profiles().some((p) => p.id === profileId && p.active)) throw new Error('Choose an active staff member');
      const list = (s().members[group] ??= []);
      s().members[group] = member ? [...new Set([...list, profileId])] : list.filter((x) => x !== profileId);
      dropApproversWithoutAccess();
      changed();
    },
    async setApprover(profileId, isApprover) {
      owner();
      if (profileId === s().ownerId) throw new Error('Owners always approve');
      const p = profiles().find((x) => x.id === profileId && x.active);
      if (!p) throw new Error('Choose an active staff member');
      if (isApprover && level(p) === 'none') throw new Error('An approver needs invoice access through a group first');
      s().approvers = s().approvers.filter((x) => x !== profileId).concat(isApprover ? [profileId] : []);
      changed();
    },
  };

  function rights(): Rights {
    const p = me();
    return {
      invoicing: level(p), sales_calculator: areaLevel(p, 'sales_calculator'), sales_report: areaLevel(p, 'sales_report'), stock: areaLevel(p, 'stock'),
      owner: p.id === s().ownerId,
      groups: s().groups.filter((g) => (s().members[g.key] ?? []).includes(p.id)).map((g) => g.label),
    };
  }
  const inGroup = (p: Profile, key: string) => (s().members[key] ?? []).includes(p.id);
  return { api, data, access, rights, areaLevel, inGroup, hooks, isOwner: (p: Profile) => p.id === s().ownerId };
}
