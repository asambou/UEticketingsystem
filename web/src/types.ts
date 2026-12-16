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
