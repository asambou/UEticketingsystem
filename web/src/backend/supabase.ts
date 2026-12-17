// The live backend: Supabase Auth, PostgREST reads and the v2 write functions.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Backend } from './backend';
import { ConflictError, NotMemberError } from './backend';
import type {
  AccessOverview, CatalogueItem, StockData, StockLot, StockMove, StockProduct, StockStore, StockStoreDetails, StockWarning, SalesAccount, SalesAccountEvent, SalesData, SalesEntry, Deal, DealCost, DealData, DealEvent, DealLine, InvoiceLevel, DirectoryEntry, InvoiceCustomer, InvoiceData, InvoiceDocument, InvoiceEvent, InvoiceLine, InvoiceRights, Rights,
  InvoiceSettings, Lists, MaterialUse, Member, Profile, QueueEntry, Release, Snapshot, StaffRole, Ticket, TicketEvent,
} from '../types';

const DOC_NUMBERS = ['vat_rate', 'discount_value', 'subtotal', 'discount_amount', 'vat_amount', 'total', 'paid_amount'] as const;
/** Numeric columns can arrive as strings; amounts are always numbers in the app. */
export function toDocument(row: Record<string, unknown>): InvoiceDocument {
  const d = { ...row } as Record<string, unknown>;
  for (const k of DOC_NUMBERS) d[k] = Number(d[k] ?? 0);
  return d as unknown as InvoiceDocument;
}

interface DbError { message?: string; code?: string; details?: string }

function fail(error: DbError | null): void {
  if (!error) return;
  if (error.code === '40001') throw new ConflictError();
  throw new Error(error.message || 'The request failed. Check your connection and try again.');
}

export function liveBackend(url: string, publishableKey: string): Backend {
  const sb: SupabaseClient = createClient(url, publishableKey, {
    // Sessions end when the tab closes: staff often share devices.
    auth: { storage: window.sessionStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  const userId = async () => (await sb.auth.getSession()).data.session?.user.id ?? null;

  async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await sb.rpc(fn, args);
    fail(error);
    return data as T;
  }

  async function edge(body: Record<string, unknown>): Promise<Record<string, string>> {
    const { data, error } = await sb.functions.invoke('energy-members', { body });
    if (error) {
      // The function answers with {message}; show that rather than a generic HTTP error.
      const res = (error as { context?: Response }).context;
      const parsed = res ? await res.json().catch(() => null) : null;
      throw new Error(parsed?.message || error.message);
    }
    return data;
  }

  /** Reads every row: the API returns at most 1000 rows per request. */
  async function all<T>(table: string, columns: string, order: string): Promise<T[]> {
    const out: T[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from(table).select(columns).order(order).range(from, from + 999);
      fail(error);
      out.push(...(data as T[]));
      if (!data || data.length < 1000) return out;
    }
  }

  async function loadInvoicing(): Promise<InvoiceData | null> {
    const r = await sb.rpc('my_invoice_rights', {});
    // Before migration 008 the function does not exist: tickets keep working.
    if (r.error?.code === 'PGRST202') return null;
    fail(r.error);
    const rights = r.data as InvoiceRights;
    if (!rights || rights.level === 'none') return null;
    const [settings, stamp, customers, documents, lines, events] = await Promise.all([
      sb.from('invoice_settings').select('company,default_vat,bank_details,footer').maybeSingle(),
      sb.from('invoice_stamp').select('image').maybeSingle(),
      all<InvoiceCustomer>('invoice_customers', 'id,code,name,address,phone,email,vat_no', 'name'),
      all<Record<string, unknown>>('invoice_documents', '*', 'created_at'),
      all<InvoiceLine & { document_id: string }>('invoice_lines', 'document_id,position,item_code,description,quantity,unit_price,line_total', 'id'),
      all<InvoiceEvent>('invoice_events', '*', 'id'),
    ]);
    fail(settings.error); fail(stamp.error);
    const byDoc: Record<string, InvoiceLine[]> = {};
    for (const l of lines) {
      (byDoc[l.document_id] ??= []).push({ position: l.position, item_code: l.item_code, description: l.description,
        quantity: Number(l.quantity), unit_price: Number(l.unit_price), line_total: Number(l.line_total) });
    }
    for (const k of Object.keys(byDoc)) byDoc[k].sort((a, b) => a.position - b.position);
    const s = settings.data as InvoiceSettings;
    return {
      rights, settings: { ...s, default_vat: Number(s.default_vat) }, stamp: (stamp.data as { image: string } | null)?.image ?? null,
      customers, documents: documents.map(toDocument), lines: byDoc, events,
    };
  }

  /** Rights from the groups. Before migration 012 they follow the invoicing rights. */
  async function loadAccess(): Promise<{ invoicing: InvoiceData | null; rights: Rights }> {
    const invoicing = await loadInvoicing();
    const r = await sb.rpc('my_rights', {});
    if (r.error?.code === 'PGRST202') {
      const lvl = invoicing?.rights.level ?? 'none';
      return { invoicing, rights: { invoicing: lvl, sales_calculator: 'none', sales_report: 'none', stock: 'none', owner: !!invoicing?.rights.owner, groups: [] } };
    }
    fail(r.error);
    return { invoicing, rights: r.data as Rights };
  }

  const DEAL_NUMBERS = ['target_markup', 'min_markup', 'discount_pct', 'vat_rate', 'item_cost', 'extra_cost', 'discount', 'net_sales', 'profit',
    'tax', 'customer_total', 'margin_after_costs', 'required_sales'] as const;
  const toDeal = (row: Record<string, unknown>) => {
    const d = { ...row };
    for (const k of DEAL_NUMBERS) d[k] = Number(d[k] ?? 0);
    return d as unknown as Deal;
  };

  const dealRpc = async (fn: string, args: Record<string, unknown>) => toDeal(await rpc<Record<string, unknown>>(fn, args));

  async function loadDeals(rights: Rights): Promise<DealData | null> {
    if (rights.sales_calculator === 'none') return null;
    const [who, deals, lines, costs, events] = await Promise.all([
      rpc<{ level: InvoiceLevel; approver: boolean }>('my_deal_rights', {}),
      all<Record<string, unknown>>('sales_deals', '*', 'created_at'),
      all<DealLine & { deal_id: string; position: number }>('sales_deal_lines', 'deal_id,position,description,qty,unit_cost,price,bundle', 'id'),
      all<DealCost & { deal_id: string; position: number }>('sales_deal_costs', 'deal_id,position,description,qty,unit_cost', 'id'),
      all<DealEvent>('sales_deal_events', '*', 'id'),
    ]);
    const byDeal = <T extends { deal_id: string; position: number }>(rows: T[], pick: (r: T) => unknown) => {
      const out: Record<string, unknown[]> = {};
      for (const r of [...rows].sort((a, b) => a.position - b.position)) (out[r.deal_id] ??= []).push(pick(r));
      return out;
    };
    return {
      level: who.level, approver: who.approver, deals: deals.map(toDeal), events,
      lines: byDeal(lines, (l) => ({ description: l.description, qty: Number(l.qty), unit_cost: Number(l.unit_cost), price: l.price === null ? null : Number(l.price), bundle: l.bundle })) as Record<string, DealLine[]>,
      costs: byDeal(costs, (c) => ({ description: c.description, qty: Number(c.qty), unit_cost: Number(c.unit_cost) })) as Record<string, DealCost[]>,
    };
  }

  const toEntry = (r: Record<string, unknown>) => ({ ...r, qty: Number(r.qty), unit_price: Number(r.unit_price), amount: Number(r.amount) }) as unknown as SalesEntry;
  const entryRpc = async (fn: string, args: Record<string, unknown>) => toEntry(await rpc<Record<string, unknown>>(fn, args));
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const toAccount = (r: Record<string, unknown>) => ({ ...r, qty: num(r.qty), unit_price: num(r.unit_price), amount: Number(r.amount),
    fx_amount: num(r.fx_amount), paid: Number(r.paid) }) as unknown as SalesAccount;
  const accountRpc = async (fn: string, args: Record<string, unknown>) => toAccount(await rpc<Record<string, unknown>>(fn, args));

  async function loadSales(rights: Rights): Promise<SalesData | null> {
    if (rights.sales_report === 'none') return null;
    const [lines, entries, accounts, accountEvents] = await Promise.all([
      sb.from('sales_business_lines').select('key,label').order('sort'),
      all<Record<string, unknown>>('sales_entries', '*', 'sale_date'),
      all<Record<string, unknown>>('sales_accounts', '*', 'created_at'),
      all<SalesAccountEvent>('sales_account_events', '*', 'id'),
    ]);
    fail(lines.error);
    return { level: rights.sales_report, lines: lines.data as { key: string; label: string }[], entries: entries.map(toEntry), accounts: accounts.map(toAccount), accountEvents };
  }

  /** Stores, with their details once migration 019 has run. */
  async function loadStores(): Promise<StockStore[]> {
    try { return await all<StockStore>('stock_stores', 'id,name,is_main,active,location,keeper_name,keeper_email,phone,hours', 'name'); }
    catch { return all<StockStore>('stock_stores', 'id,name,is_main,active', 'name'); }
  }

  async function loadStock(rights: Rights): Promise<StockData | null> {
    if (!rights.stock || rights.stock === 'none') return null;
    const [stores, products, lots, moves, warnings] = await Promise.all([
      loadStores(),
      all<Record<string, unknown>>('stock_products', 'id,name,unit,category,tracking,catalogue_name,reorder_level,active', 'name'),
      all<Record<string, unknown>>('stock_lots', 'id,code,product_id,qty_received,unit_cost,serial,supplier,received_at,received_by_name', 'code'),
      all<Record<string, unknown>>('stock_moves', 'id,lot_id,kind,qty,from_store,to_store,ticket_id,document_id,sales_entry_id,billed_document_id,returned_by_move,note,by_name,at', 'id'),
      all<StockWarning>('stock_warnings', 'id,at,code,document_id,message,resolved,resolved_by_name', 'id'),
    ]);
    return {
      level: rights.stock, stores, warnings,
      products: products.map((p) => ({ ...p, reorder_level: Number(p.reorder_level) }) as unknown as StockProduct),
      lots: lots.map((l) => ({ ...l, qty_received: Number(l.qty_received), unit_cost: l.unit_cost === null ? null : Number(l.unit_cost) }) as unknown as StockLot),
      moves: moves.map((m) => ({ ...m, qty: Number(m.qty) }) as unknown as StockMove),
    };
  }

  const doc = async (fn: string, args: Record<string, unknown>) => toDocument(await rpc<Record<string, unknown>>(fn, args));

  return {
    mode: 'live',
    async hasSession() { return !!(await userId()); },
    async signIn(email, password) {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw new Error(error.message === 'Invalid login credentials' ? 'Email or password is incorrect.' : error.message);
    },
    async signOut() { await sb.auth.signOut(); },
    async requestPasswordReset(email) {
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
      fail(error);
    },
    async setOwnPassword(password) {
      const { error } = await sb.auth.updateUser({ password });
      fail(error);
    },

    async load(): Promise<Snapshot> {
      const uid = await userId();
      if (!uid) throw new NotMemberError();
      const [profiles, tickets, events, materials, refs, catalogue, directory, roles] = await Promise.all([
        sb.from('profiles').select('id,name,role,active').order('name'),
        sb.from('tickets').select('*').order('created_at', { ascending: false, nullsFirst: false }),
        // Insertion order is the true order; imported entries may have no time.
        sb.from('ticket_events').select('*').order('id'),
        sb.from('ticket_materials').select('*').order('id'),
        sb.from('ref_values').select('list_key,value,sort,selectable').order('list_key').order('sort'),
        sb.from('material_catalogue').select('name,unit').eq('active', true).order('sort'),
        sb.from('staff_directory').select('email,name,source_role,source_active,notes').order('name'),
        sb.from('staff_roles').select('key,label,sort,runs_tickets,invoice_eligible').order('sort'),
      ]);
      for (const r of [profiles, tickets, events, materials, refs, catalogue, directory, roles]) fail(r.error);
      const everyone = profiles.data as Profile[];
      const me = everyone.find((p) => p.id === uid && p.active);
      if (!me) throw new NotMemberError();
      const lists: Lists = {};
      for (const r of refs.data as { list_key: string; value: string; selectable: boolean }[]) {
        (lists[r.list_key] ??= []).push({ value: r.value, selectable: r.selectable });
      }
      return {
        me, profiles: everyone, lists, roles: roles.data as StaffRole[],
        ...(await loadAccess().then(async (x) => ({ ...x, deals: await loadDeals(x.rights), sales: await loadSales(x.rights), stock: await loadStock(x.rights) }))),
        tickets: tickets.data as Ticket[],
        events: events.data as TicketEvent[],
        materials: (materials.data as MaterialUse[]).map((m) => ({ ...m, qty: Number(m.qty) })),
        catalogue: catalogue.data as CatalogueItem[],
        directory: directory.data as DirectoryEntry[],
      };
    },
    async myMembership() {
      const uid = await userId();
      if (!uid) return null;
      const { data, error } = await sb.from('profiles').select('role,active').eq('id', uid).maybeSingle();
      if (error) throw new Error(error.message);
      return data as Pick<Profile, 'role' | 'active'> | null;
    },

    createTicket: (id, t) => rpc('create_ticket', { p_id: id, p_ticket: t }),
    updateTicket: (id, version, changes, note) => rpc('update_ticket', { p_id: id, p_version: version, p_changes: changes, p_note: note ?? null }),
    addNote: async (id, type, activity, completion, note) => { await rpc('add_ticket_note', { p_id: id, p_type: type, p_activity: activity, p_completion: completion, p_note: note }); },
    recordTechnical: (id, version, a) => rpc('record_technical_activity', { p_id: id, p_version: version, p: a }),
    recordCustomer: (id, version, u) => rpc('record_customer_update', { p_id: id, p_version: version, p: u }),
    addMaterial: async (id, material, qty) => { await rpc('add_ticket_material', { p_id: id, p_material: material, p_qty: qty }); },
    addCatalogueItem: async (name, unit) => { await rpc('add_catalogue_item', { p_name: name, p_unit: unit }); },

    subscribe(onChange) {
      const channel = sb.channel('service-desk');
      for (const table of ['tickets', 'ticket_events', 'ticket_materials', 'invoice_documents', 'invoice_events', 'sales_deals', 'sales_entries', 'sales_accounts', 'stock_moves', 'stock_lots', 'stock_products', 'stock_stores', 'stock_warnings']) {
        channel.on('postgres_changes', { event: '*', schema: 'public', table }, () => onChange());
      }
      channel.subscribe();
      return () => { void sb.removeChannel(channel); };
    },

    invoicing: {
      save: (id, version, d, lines) => doc('save_invoice_document', { p_id: id, p_version: version, p_doc: d, p_lines: lines }),
      submit: (id, version) => doc('submit_invoice_document', { p_id: id, p_version: version }),
      review: (id, version, approve, note) => doc('review_invoice_document', { p_id: id, p_version: version, p_approve: approve, p_note: note }),
      convert: (id, version, newId) => doc('convert_proforma_to_invoice', { p_id: id, p_version: version, p_new_id: newId }),
      pay: (invoiceId, receiptId, amount, date, method, reference) => doc('record_invoice_payment', {
        p_invoice_id: invoiceId, p_receipt_id: receiptId, p_amount: amount, p_date: date, p_method: method, p_reference: reference }),
      cancel: (id, version, note) => doc('cancel_invoice_document', { p_id: id, p_version: version, p_note: note }),
      updateSettings: async (s) => { await rpc('update_invoice_settings', { p: s }); },
      setStamp: async (image) => { await rpc('set_invoice_stamp', { p_image: image ?? '' }); },
    },

    deals: {
      save: async (id, version, deal, lines, costs) => dealRpc('save_deal', { p_id: id, p_version: version, p_deal: deal, p_lines: lines, p_costs: costs }),
      askOk: async (id, version) => dealRpc('ask_deal_ok', { p_id: id, p_version: version }),
      review: async (id, version, approve, note) => dealRpc('review_deal', { p_id: id, p_version: version, p_approve: approve, p_note: note }),
      convert: (id, version, docId) => doc('convert_deal_to_proforma', { p_id: id, p_version: version, p_doc_id: docId }),
      markLost: async (id, version, note) => dealRpc('mark_deal_lost', { p_id: id, p_version: version, p_note: note }),
    },

    sales: {
      add: (id, e) => entryRpc('add_sales_entry', { p_id: id, p_line: e.line_key, p_date: e.sale_date, p_customer: e.customer, p_item: e.item,
        p_qty: e.qty, p_unit_price: e.unit_price, p_currency: e.currency, p_note: e.note }),
      cancel: (id, reason) => entryRpc('cancel_sales_entry', { p_id: id, p_reason: reason }),
      saveAccount: (id, version, row) => accountRpc('save_sales_account', { p_id: id, p_version: version, p_row: row }),
      cancelAccount: (id, version, reason) => accountRpc('cancel_sales_account', { p_id: id, p_version: version, p_reason: reason }),
    },

    stock: {
      saveStore: (id, name, active) => rpc<StockStore>('save_stock_store', { p_id: id, p_name: name, p_active: active }),
      saveStoreDetails: (id, d: StockStoreDetails) => rpc<StockStore>('save_stock_store_details', { p_id: id, p_location: d.location, p_keeper_name: d.keeper_name,
        p_keeper_email: d.keeper_email, p_phone: d.phone, p_hours: d.hours }),
      saveProduct: (id, p) => rpc<StockProduct>('save_stock_product', { p_id: id, p_name: p.name, p_unit: p.unit, p_category: p.category, p_tracking: p.tracking,
        p_reorder_level: p.reorder_level, p_active: p.active }),
      receive: (product, store, qty, unitCost, serials, supplier, note) => rpc<StockLot[]>('receive_stock', { p_product: product, p_store: store, p_qty: qty,
        p_unit_cost: unitCost, p_serials: serials, p_supplier: supplier, p_note: note }),
      transfer: (codes, qty, from, to, note) => rpc<number>('transfer_stock', { p_codes: codes, p_qty: qty, p_from: from, p_to: to, p_note: note }),
      issue: (codes, qty, note) => rpc<number>('issue_stock', { p_codes: codes, p_qty: qty, p_note: note }),
      count: (code, store, counted, note) => rpc<number>('count_stock', { p_code: code, p_store: store, p_counted: counted, p_note: note }),
      returnMove: async (moveId, store, note) => { await rpc('return_stock', { p_move: moveId, p_store: store, p_note: note }); },
      resolveWarning: async (id) => { await rpc('resolve_stock_warning', { p_id: id }); },
      useOnTicket: (ticketId, codes, qty) => rpc<number>('use_stock_on_ticket', { p_ticket: ticketId, p_codes: codes, p_qty: qty }),
      sale: async (id, line, date, customer, codes, qty, unitPrice, currency, note) => { await rpc('add_stock_sale', { p_id: id, p_line: line, p_date: date,
        p_customer: customer, p_codes: codes, p_qty: qty, p_unit_price: unitPrice, p_currency: currency, p_note: note }); },
    },

    access: {
      overview: () => rpc<AccessOverview>('access_overview', {}),
      createGroup: (label) => rpc<string>('create_access_group', { p_label: label }),
      setRight: async (group, area, level) => { await rpc('set_group_right', { p_group: group, p_area: area, p_level: level }); },
      setMember: async (group, profileId, member) => { await rpc('set_group_member', { p_group: group, p_profile: profileId, p_member: member }); },
      setApprover: async (profileId, approver) => { await rpc('set_invoice_approver', { p_profile: profileId, p_approver: approver }); },
    },

    admin: {
      members: () => rpc<Member[]>('list_energy_members', {}),
      updateMember: async (id, role, active) => { await rpc('admin_update_member', { p_id: id, p_role: role, p_active: active }); },
      async queue() {
        const [q, r] = await Promise.all([
          sb.from('energy_invitation_queue').select('*').order('name'),
          sb.from('energy_invitation_release').select('approved,approval_reference'),
        ]);
        fail(q.error); fail(r.error);
        return { queue: q.data as QueueEntry[], release: (r.data?.[0] as Release) ?? { approved: false, approval_reference: '' } };
      },
      stage: async (email, name, role, notes, included) => { await rpc('energy_stage_invitation', { p_email: email, p_name: name, p_role: role, p_notes: notes, p_included: included }); },
      setRelease: async (approved, reference) => { await rpc('energy_set_invitation_release', { p_approved: approved, p_reference: reference }); },
      markSent: async (email) => { await rpc('energy_mark_invitation_sent', { p_email: email }); },
      invite: async (email, name, role) => (await edge({ email, name, role })).message,
      async setupLink(memberId) {
        const r = await edge({ action: 'recovery_link', member_id: memberId });
        return { link: r.action_link, email: r.email };
      },
      setMemberPassword: async (memberId, password) => (await edge({ action: 'set_member_password', member_id: memberId, password })).message,
    },
  };
}
