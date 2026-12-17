// Browser-only demo. Fictional data kept in localStorage; never contacts Supabase.
// The write rules copy the v2 database functions so the demo behaves like the
// real desk (tests/demo.test.ts checks the main rules).
import type { Backend } from './backend';
import { ConflictError } from './backend';
import { demoInvoicing, seedInvoices, type DemoInvoiceState } from './demo-invoicing';
import { demoDeals, seedDeals, type DemoDealState } from './demo-deals';
import { demoSales, seedSales, type DemoSalesState } from './demo-sales';
import { demoStock, seedStock, type DemoStockState } from './demo-stock';
import { DEMO_CATALOGUE, DEMO_LISTS, DEMO_ROLES } from './reference';
import { addDays, checkTicketState, configureRoles, isManaging, listValues, today } from '../domain';
import type { MaterialUse, Profile, Snapshot, Ticket, TicketChanges, TicketEvent, CatalogueItem } from '../types';

const KEY = 'ug-service-desk-demo-v7';

interface DemoState {
  meId: string;
  profiles: Profile[];
  tickets: Ticket[];
  events: TicketEvent[];
  materials: MaterialUse[];
  seq: { ticket: number; event: number; material: number };
  invoicing: DemoInvoiceState;
  deals?: DemoDealState;
  sales?: DemoSalesState;
  stock?: DemoStockState;
  catalogue?: CatalogueItem[];
}

const PROFILES: Profile[] = [
  { id: 'demo-ops', name: 'Demo Operations Officer', role: 'operations_officer', active: true },
  { id: 'demo-sales', name: 'Demo Sales', role: 'sales', active: true },
  { id: 'demo-finance', name: 'Demo Finance', role: 'finance', active: true },
  { id: 'demo-tech-a', name: 'Demo Technician A', role: 'technician', active: true },
  { id: 'demo-tech-b', name: 'Demo Technician B', role: 'technician', active: true },
  { id: 'demo-tech-c', name: 'Demo Technician C', role: 'technician', active: true },
  { id: 'demo-tech-d', name: 'Demo Technician D', role: 'technician', active: true },
];

export function seedDemo(day = today()): DemoState {
  const rows: [string, string, string, string, string, string, string | null, number][] = [
    ['Inverter shuts down under load', 'Coastal Lodge (demo)', 'Kololi', 'Inverter', 'Critical', 'In Progress', 'demo-tech-a', -1],
    ['Battery backup needs assessment', 'Riverside Office (demo)', 'Banjul', 'Battery Bank', 'High', 'Assigned', 'demo-tech-b', 0],
    ['Replace damaged solar connectors', 'Greenfield Farm (demo)', 'Brikama', 'Solar System', 'Medium', 'Pending Parts', 'demo-tech-c', 2],
    ['Generator preventive maintenance', 'Harbour Stores (demo)', 'Bakau', 'Generator', 'Medium', 'Open', null, 3],
    ['Streetlight circuit inspection', 'West Coast Estate (demo)', 'Bijilo', 'Streetlight', 'Low', 'Resolved - Pending Confirmation', 'demo-tech-d', 1],
    ['New site load assessment', 'Community Centre (demo)', 'Lamin', 'Load Assessment', 'Medium', 'Assigned', 'demo-tech-a', 4],
    ['Changeover switch fault', 'Palm Guesthouse (demo)', 'Kotu', 'Changeover / ATS', 'High', 'Escalated', 'demo-tech-b', -2],
    ['Solar panel cleaning completed', 'Valley School (demo)', 'Serrekunda', 'Preventive Maintenance', 'Low', 'Closed', 'demo-tech-c', -3],
  ];
  const now = Date.now();
  const yymmdd = day.replaceAll('-', '').slice(2);
  const state: DemoState = { meId: 'demo-ops', profiles: PROFILES, tickets: [], events: [], materials: [], seq: { ticket: 0, event: 0, material: 0 }, invoicing: seedInvoices(day) };
  rows.forEach(([title, customer, location, category, priority, status, assignee, dueOffset], i) => {
    const created = new Date(now - (i + 2) * 86_400_000).toISOString();
    const id = `demo-ticket-${i + 1}`;
    const done = status === 'Closed' || status.startsWith('Resolved');
    state.tickets.push({
      id, number: `UE-TKT-${yymmdd}-${String(++state.seq.ticket).padStart(6, '0')}`, title, customer, phone: '', location,
      category, priority, team: 'Technical', channel: 'Call',
      description: 'Fictional example for reviewing the workflow. No real customer information.',
      status, assignee_id: assignee, legacy_assignee: null, due: addDays(day, dueOffset),
      resolution: done ? 'Inspected and serviced; system tested under normal load.' : '',
      satisfaction: status === 'Closed' ? 'Satisfied' : 'Not Yet Confirmed',
      created_at: created, created_by: 'demo-ops', updated_at: created, version: 1, legacy_source: null,
    });
    state.events.push({ id: ++state.seq.event, ticket_id: id, at: created, actor_id: 'demo-ops', actor_name: 'Demo Operations Officer', kind: 'created', update_type: 'Internal Follow-up', note: 'Ticket created.', changes: {}, detail: {} });
    if (done) {
      const tech = PROFILES.find((p) => p.id === assignee)!;
      state.events.push({ id: ++state.seq.event, ticket_id: id, at: new Date(now - (i + 1) * 86_400_000).toISOString(), actor_id: tech.id, actor_name: tech.name, kind: 'technical', update_type: 'Internal Follow-up', note: 'Technical activity: Repair - Completed', changes: { status: ['In Progress', status === 'Closed' ? 'Resolved - Pending Confirmation' : status] }, detail: { activity: 'Repair', completion: 'Completed', action: 'Work completed and tested.' } });
    }
    if (i === 0) {
      state.events.push({ id: ++state.seq.event, ticket_id: id, at: new Date(now - 3_600_000).toISOString(), actor_id: 'demo-tech-a', actor_name: 'Demo Technician A', kind: 'technical', update_type: 'Internal Follow-up', note: 'Technical activity: Troubleshooting - In Progress', changes: { status: ['Assigned', 'In Progress'] }, detail: { activity: 'Troubleshooting', completion: 'In Progress', action: 'Checked the inverter error log; trips when the borehole pump starts.', vehicle: 'Demo van 1' } });
    }
  });
  return state;
}

const MANAGER_KEYS = ['status', 'due', 'resolution', 'satisfaction', 'assignee_id', 'priority', 'title', 'customer', 'phone', 'location', 'category', 'team', 'channel', 'description'] as const;
const TECH_KEYS = ['status', 'due', 'resolution', 'satisfaction'];
const LIST_OF: Record<string, string> = { category: 'category', priority: 'priority', team: 'team', channel: 'channel', status: 'status', satisfaction: 'satisfaction' };
const LENGTHS: Record<string, [number, number]> = { title: [1, 160], customer: [1, 120], location: [1, 180], description: [1, 6000] };

export function demoBackend(storage: Storage = window.localStorage): Backend & { reset(): void; switchUser(id: string): void; users(): Profile[] } {
  configureRoles(DEMO_ROLES);
  let s: DemoState;
  try { s = JSON.parse(storage.getItem(KEY) ?? 'null') ?? seedDemo(); } catch { s = seedDemo(); }
  const save = () => storage.setItem(KEY, JSON.stringify(s));
  save();
  const listeners = new Set<() => void>();
  const changed = () => { save(); listeners.forEach((f) => f()); };
  const me = () => s.profiles.find((p) => p.id === s.meId && p.active)!;
  const find = (id: string) => {
    const t = s.tickets.find((x) => x.id === id);
    if (!t) throw new Error('Ticket not found');
    return t;
  };
  const catalogue = () => s.catalogue ?? DEMO_CATALOGUE;
  const invoicing = demoInvoicing(() => s.invoicing, me, () => DEMO_ROLES, () => s.profiles, changed);
  const deals = demoDeals(() => (s.deals ??= seedDeals()), me, invoicing, invoicing.api, changed);
  const sales = demoSales(() => (s.sales ??= seedSales(today())), me, invoicing, changed);
  const stock = demoStock(() => (s.stock ??= seedStock(catalogue())), me, invoicing, {
    canUpdateTicket: (id) => isManaging(me().role) || find(id).assignee_id === me().id,
    ticketNumber: (id) => find(id).number,
    recordTicketMaterial: (id, p, qty, code, lotId) => {
      const e = event(id, 'material', 'Internal Follow-up', `Material used: ${p.name} × ${qty} ${p.unit} (${code})`, {}, { material: p.name, qty, unit: p.unit, stock_id: code });
      s.materials.push({ id: ++s.seq.material, ticket_id: id, event_id: e.id, material: p.name, unit: p.unit, qty, recorded_at: e.at, recorded_by: me().id, lot_id: lotId });
    },
    addSale: (id, line, date, customer, item, qty, unitPrice, currency, note) => sales.api.add(id, { line_key: line, sale_date: date, customer, item, qty, unit_price: unitPrice, currency, note }),
  }, changed);
  invoicing.hooks.status = (d, lines, from) => stock.invoiceStatus(d, lines, from);
  const nameOf = (id: string | null) => s.profiles.find((p) => p.id === id)?.name ?? null;
  const ref = (list: string, v: string, label: string) => {
    if (!listValues(DEMO_LISTS, list).includes(v)) throw new Error(`Invalid ${label}: ${v || 'empty'}`);
  };
  const event = (ticket_id: string, kind: TicketEvent['kind'], update_type: string, note: string, changes = {}, detail = {}) => {
    const e: TicketEvent = { id: ++s.seq.event, ticket_id, at: new Date().toISOString(), actor_id: me().id, actor_name: me().name, kind, update_type, note, changes, detail };
    s.events.push(e);
    return e;
  };

  function check(n: Ticket, o: Ticket | null) {
    for (const [field, list] of Object.entries(LIST_OF)) {
      const v = n[field as keyof Ticket] as string;
      if (!o || v !== o[field as keyof Ticket]) ref(list, v, field);
    }
    if (n.assignee_id && n.assignee_id !== o?.assignee_id && !s.profiles.some((p) => p.id === n.assignee_id && p.active)) throw new Error('Assignee must be active staff');
    if (!n.due && (!o || o.due || !o.legacy_source)) throw new Error('A valid follow-up date is required');
    for (const [k, [min, max]] of Object.entries(LENGTHS)) {
      const len = String(n[k as keyof Ticket] ?? '').trim().length;
      if (len < min || len > max) throw new Error(`${k[0].toUpperCase() + k.slice(1)} must be ${min}-${max} characters`);
    }
    const problem = checkTicketState(n);
    if (problem) throw new Error(problem);
  }

  function change(id: string, version: number, c: Record<string, string>, kind: TicketEvent['kind'], type: string, note: string | null, detail: Record<string, unknown> = {}): Ticket {
    const actor = me();
    const managing = isManaging(actor.role);
    const o = find(id);
    if (o.version !== version) throw new ConflictError();
    if (!managing && o.assignee_id !== actor.id) throw new Error('Only the assigned technician may update this ticket');
    for (const k of Object.keys(c)) {
      if (!(managing ? (MANAGER_KEYS as readonly string[]) : TECH_KEYS).includes(k)) throw new Error(`Field not allowed: ${k}`);
    }
    const n: Ticket = { ...o, ...c } as Ticket;
    if (c.due === '') n.due = null;
    if (c.assignee_id === '') n.assignee_id = null;
    if (n.assignee_id !== o.assignee_id) n.legacy_assignee = null;
    if (!managing && ['Closed', 'Cancelled'].includes(n.status) && n.status !== o.status) throw new Error('Only managers can close or cancel tickets');
    check(n, o);
    const diff: Record<string, [unknown, unknown]> = {};
    for (const k of MANAGER_KEYS) {
      if (n[k] !== o[k]) {
        if (k === 'assignee_id') diff.assignee = [nameOf(o.assignee_id) ?? o.legacy_assignee, nameOf(n.assignee_id)];
        else diff[k] = [o[k], n[k]];
      }
    }
    if (!Object.keys(diff).length && kind === 'update') throw new Error('No changes to save');
    n.version = o.version + 1;
    n.updated_at = new Date().toISOString();
    s.tickets = s.tickets.map((t) => (t.id === id ? n : t));
    const summary = Object.entries(diff).map(([k, v]) => `${k}: ${v[1] ?? 'not set'}`).join('; ');
    event(id, kind, type, (note ?? '').trim() || summary, diff, detail);
    changed();
    return n;
  }

  const required = (v: string | undefined, label: string, max: number) => {
    const len = (v ?? '').trim().length;
    if (len < 1 || len > max) throw new Error(`${label} is required (maximum ${max} characters)`);
  };

  return {
    mode: 'demo',
    async hasSession() { return true; },
    async signIn() { throw new Error('The demo has no sign-in. Open the staff workspace to sign in.'); },
    async signOut() {},
    async requestPasswordReset() {},
    async setOwnPassword() {},
    async load(): Promise<Snapshot> {
      return structuredClone({ me: me(), profiles: s.profiles, tickets: [...s.tickets].reverse(), events: s.events, materials: s.materials, lists: DEMO_LISTS, roles: DEMO_ROLES, catalogue: catalogue(), directory: [], invoicing: invoicing.data(), rights: invoicing.rights(), deals: deals.data(), sales: sales.data(), stock: stock.data() });
    },
    async myMembership() { return { role: me().role, active: true }; },

    async createTicket(id, t) {
      const actor = me();
      if (!isManaging(actor.role)) throw new Error('Your role cannot create tickets');
      if (s.tickets.some((x) => x.id === id)) throw new Error('This ticket was already created');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(t.due)) throw new Error('A valid follow-up date is required');
      const n: Ticket = {
        id, number: `UE-TKT-${today().replaceAll('-', '').slice(2)}-${String(++s.seq.ticket).padStart(6, '0')}`,
        title: t.title.trim(), customer: t.customer.trim(), phone: t.phone.trim(), location: t.location.trim(),
        category: t.category, priority: t.priority, team: t.team, channel: t.channel, description: t.description.trim(),
        status: t.assignee_id ? 'Assigned' : 'Open', assignee_id: t.assignee_id || null, legacy_assignee: null, due: t.due,
        resolution: '', satisfaction: 'Not Yet Confirmed', created_at: new Date().toISOString(), created_by: actor.id,
        updated_at: new Date().toISOString(), version: 1, legacy_source: null,
      };
      check(n, null);
      s.tickets.push(n);
      event(id, 'created', 'Internal Follow-up', 'Ticket created.');
      changed();
      return n;
    },
    async updateTicket(id, version, changes: TicketChanges, note) {
      return change(id, version, changes as Record<string, string>, 'update', 'Internal Follow-up', note ?? null);
    },
    async addNote(id, type, activity, completion, note) {
      const t = find(id);
      if (!isManaging(me().role) && t.assignee_id !== me().id) throw new Error('Only the assigned technician may update this ticket');
      ref('update_type', type, 'update type'); ref('activity', activity, 'activity'); ref('completion', completion, 'completion');
      required(note, 'Update details', 6000);
      event(id, 'note', type, note.trim(), {}, { activity, completion });
      changed();
    },
    async recordTechnical(id, version, a) {
      ref('activity', a.activity, 'activity'); ref('completion', a.completion, 'completion');
      required(a.action, 'Action taken', 3000);
      if (a.completed && !a.started) throw new Error('Record a start time before a completion time');
      if (a.completed && a.started && a.completed < a.started) throw new Error('Completion must be after the start time');
      const o = find(id);
      const c: Record<string, string> = {};
      if (a.status !== o.status) c.status = a.status;
      if (['Resolved', 'Resolved - Pending Confirmation', 'Closed'].includes(a.status) && (a.status !== o.status || !o.resolution.trim())) c.resolution = a.action.trim();
      const detail = Object.fromEntries(Object.entries({ activity: a.activity, completion: a.completion, started: a.started, completed: a.completed, vehicle: a.vehicle.trim(), action: a.action.trim(), notes: a.notes.trim() }).filter(([, v]) => v));
      return change(id, version, c, 'technical', 'Internal Follow-up', `Technical activity: ${a.activity} - ${a.completion}`, detail);
    },
    async recordCustomer(id, version, u) {
      if (!isManaging(me().role)) throw new Error('Your role cannot record customer updates');
      ref('update_type', u.type, 'update type'); ref('yes_no', u.followup, 'follow-up answer'); ref('yes_no', u.escalation, 'escalation answer');
      required(u.notes, 'Customer update notes', 3000);
      required(u.next_action, 'Next action', 1000);
      if (u.followup === 'Yes' && !u.due) throw new Error('Set the next follow-up date');
      const o = find(id);
      const c: Record<string, string> = {};
      const status = u.escalation === 'Yes' ? 'Escalated' : u.status;
      if (status !== o.status) c.status = status;
      if (u.satisfaction !== o.satisfaction) c.satisfaction = u.satisfaction;
      if (u.resolution.trim() !== o.resolution) c.resolution = u.resolution.trim();
      if (u.due && u.due !== o.due) c.due = u.due;
      const detail = Object.fromEntries(Object.entries({ contact: u.contact.trim(), followup: u.followup, next_due: u.due, escalation: u.escalation, satisfaction: u.satisfaction, notes: u.notes.trim(), next_action: u.next_action.trim(), manager_notes: u.manager_notes.trim() }).filter(([, v]) => v));
      return change(id, version, c, 'customer', u.type, `Customer update: ${u.notes.trim()}`, detail);
    },
    async addMaterial(id, material, qty) {
      const t = find(id);
      if (!isManaging(me().role) && t.assignee_id !== me().id) throw new Error('Only the assigned technician may update this ticket');
      const m = catalogue().find((x) => x.name === material);
      if (!m) throw new Error('Material is not in the catalogue');
      if (!(qty > 0 && qty <= 100000)) throw new Error('Enter a positive quantity');
      const e = event(id, 'material', 'Internal Follow-up', `Material used: ${m.name} × ${qty} ${m.unit}`, {}, { material: m.name, qty, unit: m.unit });
      s.materials.push({ id: ++s.seq.material, ticket_id: id, event_id: e.id, material: m.name, unit: m.unit, qty, recorded_at: e.at, recorded_by: me().id });
      changed();
    },
    async addCatalogueItem(name, unit) {
      if (!isManaging(me().role)) throw new Error('Your role cannot add materials');
      const n = name.trim();
      if (n.length < 2 || n.length > 120) throw new Error('Give the material a name (2 to 120 characters)');
      if (!DEMO_LISTS.unit?.some((u) => u.value === unit)) throw new Error('Choose a unit from the list');
      if (catalogue().some((m) => m.name.toLowerCase() === n.toLowerCase())) throw new Error('That material is already in the list');
      s.catalogue = [...catalogue(), { name: n, unit }];
      stock.materialAdded(n, unit);
      changed();
    },
    subscribe(onChange) { listeners.add(onChange); return () => listeners.delete(onChange); },
    invoicing: invoicing.api,
    access: invoicing.access,
    deals: deals.api,
    sales: { ...sales.api, async cancel(id, reason) { const e = await sales.api.cancel(id, reason); stock.saleCancelled(id); changed(); return e; } },
    stock: stock.api,
    admin: null,
    reset() { s = seedDemo(); changed(); },
    switchUser(id) { if (s.profiles.some((p) => p.id === id)) { s.meId = id; changed(); } },
    users: () => s.profiles,
  };
}
