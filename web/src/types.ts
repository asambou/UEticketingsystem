// Shapes of the data the app works with. They mirror the v2 database
// (database/migrations/005_ticket_model_v2.sql).

/** A key from the staff_roles table (migration 006). */
export type Role = string;

export interface StaffRole {
  key: string;
  label: string;
  sort: number;
  runs_tickets: boolean;
  invoice_eligible: boolean;
}

export interface Profile {
  id: string;
  name: string;
  role: Role;
  active: boolean;
}

export interface Ticket {
  id: string;
  number: string;
  title: string;
  customer: string;
  phone: string;
  location: string;
  category: string;
  priority: string;
  team: string;
  channel: string;
  description: string;
  status: string;
  assignee_id: string | null;
  legacy_assignee: string | null;
  due: string | null;
  resolution: string;
  satisfaction: string;
  created_at: string | null;
  created_by: string | null;
  updated_at: string;
  version: number;
  legacy_source: LegacySource | null;
}

export interface LegacySource {
  ticket?: Record<string, string>;
  activities?: unknown;
  issues?: string[];
  workbook?: string;
  source_sheet?: string;
  source_row?: number | string;
  imported_at?: string;
  [key: string]: unknown;
}

export type EventKind = 'created' | 'update' | 'note' | 'technical' | 'customer' | 'material';

export interface TicketEvent {
  id: number;
  ticket_id: string;
  /** Null only for imported entries whose original time was never recorded. */
  at: string | null;
  actor_id: string | null;
  actor_name: string;
  kind: EventKind;
  update_type: string;
  note: string;
  changes: Record<string, [unknown, unknown]>;
  detail: Record<string, unknown>;
}

export interface MaterialUse {
  id: number;
  ticket_id: string;
  event_id: number | null;
  material: string;
  unit: string;
  qty: number;
  recorded_at: string | null;
  recorded_by: string | null;
  /** The stock ID used, when marked from stock (migration 018). */
  lot_id?: string | null;
}

export interface CatalogueItem {
  name: string;
  unit: string;
}

export interface DirectoryEntry {
  email: string;
  name: string;
  source_role: string;
  source_active: boolean;
  notes: string;
}

/** List key -> values, in display order. Only selectable values are offered in forms. */
export interface Lists {
  [key: string]: { value: string; selectable: boolean }[];
}

export interface Snapshot {
  me: Profile;
  profiles: Profile[];
  tickets: Ticket[];
  events: TicketEvent[];
  materials: MaterialUse[];
  lists: Lists;
  roles: StaffRole[];
  catalogue: CatalogueItem[];
  directory: DirectoryEntry[];
  /** Invoicing data, or null when the signed-in person has no invoicing access. */
  invoicing: InvoiceData | null;
  /** What the signed-in person's groups allow in each area (migration 012). */
  rights: Rights;
  /** Sales deals, or null without calculator access (migration 014). */
  deals: DealData | null;
  /** Weekly sales report data, or null without report access (migration 015). */
  sales: SalesData | null;
  /** Stock, or null without stock access (migration 018). */
  stock: StockData | null;
}

export interface NewTicket {
  title: string;
  customer: string;
  phone: string;
  location: string;
  category: string;
  priority: string;
  team: string;
  channel: string;
  description: string;
  assignee_id: string;
  due: string;
}

/** Fields update_ticket accepts. Technicians may send only status, due, resolution, satisfaction. */
export type TicketChanges = Partial<Record<
  'status' | 'due' | 'resolution' | 'satisfaction' | 'assignee_id' | 'priority' |
  'title' | 'customer' | 'phone' | 'location' | 'category' | 'team' | 'channel' | 'description',
  string>>;

export interface TechnicalActivity {
  activity: string;
  completion: string;
  started: string;
  completed: string;
  vehicle: string;
  action: string;
  notes: string;
  status: string;
}

export interface CustomerUpdate {
  type: string;
  contact: string;
  followup: string;
  due: string;
  escalation: string;
  satisfaction: string;
  status: string;
  resolution: string;
  notes: string;
  next_action: string;
  manager_notes: string;
}

export interface Member {
  id: string;
  name: string;
  email: string;
  role: Role;
  active: boolean;
  last_sign_in_at: string | null;
}

export interface QueueEntry {
  email: string;
  name: string;
  role: Role;
  notes: string;
  included: boolean;
  status: 'pending' | 'sent';
}

export interface Release {
  approved: boolean;
  approval_reference: string;
}

// Invoicing (migration 008) ---------------------------------------------------
export type InvoiceKind = 'proforma' | 'invoice' | 'receipt';
export type InvoiceStatus = 'draft' | 'submitted' | 'returned' | 'approved' | 'converted' | 'paid' | 'cancelled' | 'issued';
export type InvoiceLevel = 'none' | 'read' | 'write';
export interface InvoiceRights { level: InvoiceLevel; approver: boolean; owner: boolean }
export interface InvoiceCustomerInfo { code: string; name: string; address: string; phone: string; email: string; vat_no: string }
export interface InvoiceCustomer extends InvoiceCustomerInfo { id: string }
export interface InvoiceLineInput { item_code: string; description: string; quantity: number; unit_price: number }
export interface InvoiceLine extends InvoiceLineInput { position: number; line_total: number }
export interface InvoiceDocument {
  id: string;
  kind: InvoiceKind;
  number: string;
  legacy: boolean;
  status: InvoiceStatus;
  customer_id: string | null;
  customer: InvoiceCustomerInfo;
  title: string;
  issue_date: string | null;
  valid_until: string;
  currency: string;
  vat_rate: number;
  discount_kind: 'none' | 'amount' | 'percent';
  discount_value: number;
  terms: string;
  show_bank_details: boolean;
  subtotal: number;
  discount_amount: number;
  vat_amount: number;
  total: number;
  paid_amount: number;
  payment_method: string;
  payment_reference: string;
  payment_date: string | null;
  source_id: string | null;
  prepared_by: string | null;
  prepared_by_name: string;
  submitted_at: string | null;
  approved_by: string | null;
  approved_by_name: string | null;
  approved_at: string | null;
  review_note: string;
  created_at: string;
  updated_at: string;
  version: number;
  legacy_source: { sheet?: string; heading?: string; excel?: [string, number][]; warnings?: string[] } | null;
  /** Imported documents only: the status the workbook's Invoice Tracker gave them. */
  workbook_status?: string | null;
}
export interface InvoiceEvent {
  id: number;
  document_id: string;
  at: string;
  actor_id: string | null;
  actor_name: string;
  action: string;
  note: string;
  detail: Record<string, unknown>;
}
export interface InvoiceSettings {
  company: { name: string; address: string; phone: string };
  default_vat: number;
  bank_details: Record<string, string>;
  footer: string;
}
export interface InvoiceData {
  rights: InvoiceRights;
  settings: InvoiceSettings;
  stamp: string | null;
  customers: InvoiceCustomer[];
  documents: InvoiceDocument[];
  /** Lines by document id, in position order. */
  lines: Record<string, InvoiceLine[]>;
  events: InvoiceEvent[];
}
/** What the editor sends. Either customer_id (an existing customer) or customer (a new one). */
export interface InvoiceDraft {
  kind?: 'proforma' | 'invoice';
  customer_id?: string;
  customer?: InvoiceCustomerInfo;
  title: string;
  issue_date: string;
  valid_until: string;
  currency: string;
  vat_rate: number;
  discount_kind: 'none' | 'amount' | 'percent';
  discount_value: number;
  terms: string;
  show_bank_details: boolean;
}

// Access groups (migration 012) ------------------------------------------------
export type Area = 'invoicing' | 'sales_calculator' | 'sales_report' | 'stock';
export const AREAS: { key: Area; label: string }[] = [
  { key: 'invoicing', label: 'Invoicing' },
  { key: 'sales_calculator', label: 'Sales calculator' },
  { key: 'sales_report', label: 'Weekly sales report' },
  { key: 'stock', label: 'Stock' },
];
export interface Rights { invoicing: InvoiceLevel; sales_calculator: InvoiceLevel; sales_report: InvoiceLevel; stock?: InvoiceLevel; owner: boolean; groups: string[] }
export interface AccessGroup { key: string; label: string; rights: Partial<Record<Area, InvoiceLevel>> }
export interface AccessPerson { id: string; name: string; role: Role; groups: string[]; approver: boolean; owner: boolean; invoicing: InvoiceLevel }
export interface AccessOverview { groups: AccessGroup[]; people: AccessPerson[] }

// Sales deals (migration 014) ---------------------------------------------------
export type DealStatus = 'draft' | 'waiting_ok' | 'approved' | 'converted' | 'lost';
export interface Deal {
  id: string; number: string; title: string;
  customer_id: string | null; customer_name: string; customer_phone: string; customer_address: string;
  quote_date: string; currency: string;
  target_markup: number; min_markup: number; discount_pct: number; vat_rate: number; tax_mode: 'added' | 'none'; notes: string;
  status: DealStatus;
  item_cost: number; extra_cost: number; discount: number; net_sales: number; profit: number; tax: number; customer_total: number;
  margin_after_costs: number; required_sales: number; decision: string; needs_ok: boolean;
  prepared_by: string | null; prepared_by_name: string; approved_by: string | null; approved_by_name: string | null; approved_at: string | null;
  review_note: string; proforma_id: string | null; created_at: string; updated_at: string; version: number;
}
export interface DealLine { description: string; qty: number; unit_cost: number; price: number | null; bundle: string }
export interface DealCost { description: string; qty: number; unit_cost: number }
export interface DealEvent { id: number; deal_id: string; at: string; actor_id: string | null; actor_name: string; action: string; note: string }
export interface DealData {
  level: InvoiceLevel;
  approver: boolean;
  deals: Deal[];
  lines: Record<string, DealLine[]>;
  costs: Record<string, DealCost[]>;
  events: DealEvent[];
}
export interface DealDraft {
  title: string; customer_id?: string; customer_name: string; customer_phone: string; customer_address: string;
  quote_date: string; currency: string; target_markup: number; min_markup: number; discount_pct: number; vat_rate: number;
  tax_mode: 'added' | 'none'; notes: string;
}

// Weekly sales report (migration 015) --------------------------------------------
export interface SalesEntry {
  id: string; line_key: string; sale_date: string; customer: string; item: string; qty: number; unit_price: number; amount: number;
  currency: string; note: string; recorded_by: string | null; recorded_by_name: string; created_at: string;
  cancelled: boolean; cancelled_reason: string; cancelled_by_name: string | null;
}
export interface SalesData { level: InvoiceLevel; lines: { key: string; label: string }[]; entries: SalesEntry[]; accounts: SalesAccount[]; accountEvents: SalesAccountEvent[] }

// Weekly report part 2 (migration 017) -------------------------------------------
export type Register = 'nawec_spares' | 'monthly_om' | 'tenders' | 'old_debts';
export interface SalesAccountInput {
  register: Register; entry_date: string | null; reference: string; customer: string; description: string; category: string;
  qty: number | null; unit_price: number | null; amount: number; currency: string; fx_amount: number | null; fx_currency: string | null;
  paid: number; status: string; note: string;
}
export interface SalesAccount extends SalesAccountInput {
  id: string; version: number; recorded_by_name: string; created_at: string; updated_by_name: string | null; updated_at: string | null;
  cancelled: boolean; cancelled_reason: string;
}
export interface SalesAccountEvent { id: number; account_id: string; at: string; by_name: string; action: 'added' | 'changed' | 'cancelled'; before: Record<string, unknown> | null; after: Record<string, unknown> | null }
export interface NewSalesEntry { line_key: string; sale_date: string; customer: string; item: string; qty: number; unit_price: number; currency: string; note: string }

// Stock (migration 018) ------------------------------------------------------------
export interface StockStoreDetails { location: string; keeper_name: string; keeper_email: string; phone: string; hours: string }
export interface StockStore extends Partial<StockStoreDetails> { id: string; name: string; is_main: boolean; active: boolean }
export interface StockProduct { id: string; name: string; unit: string; category: 'energy' | 'commodities'; tracking: 'unit' | 'batch'; catalogue_name: string | null; reorder_level: number; active: boolean }
export interface StockLot { id: string; code: string; product_id: string; qty_received: number; unit_cost: number | null; serial: string; supplier: string; received_at: string; received_by_name: string }
export type StockMoveKind = 'receive' | 'transfer' | 'ticket' | 'issue' | 'invoice' | 'cash_sale' | 'count' | 'return';
export interface StockMove {
  id: number; lot_id: string; kind: StockMoveKind; qty: number; from_store: string | null; to_store: string | null;
  ticket_id: string | null; document_id: string | null; sales_entry_id: string | null; billed_document_id: string | null; returned_by_move: number | null;
  note: string; by_name: string; at: string;
}
export interface StockWarning { id: number; at: string; code: string; document_id: string | null; message: string; resolved: boolean; resolved_by_name: string | null }
export interface StockData { level: InvoiceLevel; stores: StockStore[]; products: StockProduct[]; lots: StockLot[]; moves: StockMove[]; warnings: StockWarning[] }
