// Pure rules and helpers. No DOM, no network: everything here is unit tested.
import type { Lists, Profile, Role, StaffRole, Ticket, TicketEvent, MaterialUse } from './types';

export const TIME_ZONE = 'Africa/Banjul';
export const RESOLVED = ['Resolved - Pending Confirmation', 'Resolved', 'Closed'];
export const FINISHED = ['Resolved', 'Closed', 'Cancelled'];
// Roles come from the database (staff_roles). configureRoles() is called with
// every load, so these follow the table rather than a list in the code.
let runsTickets = new Set<string>();
let roleLabels: Record<string, string> = {};
export function configureRoles(roles: StaffRole[]) {
  runsTickets = new Set(roles.filter((r) => r.runs_tickets).map((r) => r.key));
  roleLabels = Object.fromEntries(roles.map((r) => [r.key, r.label]));
}
/** True for roles that create, assign and close tickets. */
export const isManaging = (role: Role | undefined) => !!role && runsTickets.has(role);
export const roleLabel = (role: Role) => roleLabels[role] ?? role;
/** Managers and administrators: reports and exports. */
export const isManager = (role: Role | undefined) => role === 'admin' || role === 'manager';
export const isFinished = (t: Ticket) => FINISHED.includes(t.status);

/** Today's date (YYYY-MM-DD) in The Gambia, whatever the device clock zone. */
export function today(now = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: TIME_ZONE });
}

export function addDays(day: string, n: number): string {
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Waiting tickets still count as overdue once their follow-up date has passed. */
export const isOverdue = (t: Ticket, day = today()) => !isFinished(t) && !!t.due && t.due < day;

export type Stage = 'open' | 'active' | 'waiting' | 'escalated' | 'confirm' | 'done' | 'cancelled';
export const STAGES: { key: Stage; label: string; statuses: string[] }[] = [
  { key: 'open', label: 'Open', statuses: ['Open'] },
  { key: 'active', label: 'In hand', statuses: ['Assigned', 'In Progress'] },
  { key: 'waiting', label: 'Waiting', statuses: ['Pending Customer', 'Pending Parts'] },
  { key: 'escalated', label: 'Escalated', statuses: ['Escalated'] },
  { key: 'confirm', label: 'Awaiting confirmation', statuses: ['Resolved - Pending Confirmation'] },
  { key: 'done', label: 'Done', statuses: ['Resolved', 'Closed'] },
  { key: 'cancelled', label: 'Cancelled', statuses: ['Cancelled'] },
];
export function stageOf(status: string): Stage {
  return STAGES.find((s) => s.statuses.includes(status))?.key ?? 'open';
}

export function canEdit(me: Profile | null, t: Ticket): boolean {
  if (!me) return false;
  return isManaging(me.role) || t.assignee_id === me.id;
}

export function assigneeName(t: Ticket, profiles: Profile[]): string {
  if (t.assignee_id) return profiles.find((p) => p.id === t.assignee_id)?.name ?? 'Unknown account';
  return t.legacy_assignee ?? '';
}

export function listValues(lists: Lists, key: string, selectableOnly = true): string[] {
  return (lists[key] ?? []).filter((v) => !selectableOnly || v.selectable).map((v) => v.value);
}

export interface Filter {
  search: string;
  status: string;
  stage: Stage | '';
  priority: string;
  assignee: string; // profile id, 'legacy:<name>', '__none', or ''
  overdue: boolean;
}
export const emptyFilter = (): Filter => ({ search: '', status: '', stage: '', priority: '', assignee: '', overdue: false });

export function filterTickets(tickets: Ticket[], f: Filter, day = today()): Ticket[] {
  const q = f.search.trim().toLowerCase();
  return tickets.filter((t) =>
    (!q || [t.number, t.title, t.customer, t.location, t.phone].join(' ').toLowerCase().includes(q)) &&
    (!f.status || t.status === f.status) &&
    (!f.stage || stageOf(t.status) === f.stage) &&
    (!f.priority || t.priority === f.priority) &&
    (!f.assignee ||
      (f.assignee === '__none' ? !t.assignee_id && !t.legacy_assignee
        : f.assignee.startsWith('legacy:') ? t.legacy_assignee === f.assignee.slice(7)
        : t.assignee_id === f.assignee)) &&
    (!f.overdue || isOverdue(t, day)));
}

const PRIORITY_ORDER = ['Critical', 'High', 'Medium', 'Low'];
/** Work queue order: overdue first, then priority, then earliest follow-up. */
export function byUrgency(day = today()) {
  return (a: Ticket, b: Ticket) =>
    Number(isOverdue(b, day)) - Number(isOverdue(a, day)) ||
    PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority) ||
    (a.due ?? '9999').localeCompare(b.due ?? '9999');
}

/** The same rules the database enforces, checked first so people get a clear message. */
export function checkTicketState(t: Pick<Ticket, 'status' | 'resolution' | 'satisfaction' | 'assignee_id' | 'legacy_assignee'>): string | null {
  if (t.status === 'Assigned' && !t.assignee_id && !t.legacy_assignee) return 'Choose who the ticket is assigned to before marking it Assigned.';
  if (RESOLVED.includes(t.status) && !t.resolution.trim()) return 'Add a resolution summary before resolving or closing.';
  if (t.status === 'Closed' && t.satisfaction === 'Not Yet Confirmed') return 'Record the customer feedback, or No Response, before closing.';
  return null;
}

/** Status options a person may pick: technicians cannot newly close or cancel. */
export function statusChoices(all: string[], role: Role | undefined, current: string): string[] {
  if (isManaging(role)) return all;
  return all.filter((s) => !['Closed', 'Cancelled'].includes(s) || s === current);
}

export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join('').toUpperCase() || '?';
}

export function formatDate(d: string | null | undefined): string {
  if (!d) return 'Not set';
  const date = new Date(d.length === 10 ? d + 'T12:00:00Z' : d);
  if (Number.isNaN(date.getTime())) return d;
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: TIME_ZONE });
}

export function formatDateTime(d: string | null | undefined): string {
  if (!d) return 'Not recorded';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return d;
  return date.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: TIME_ZONE });
}

const FIELD_LABELS: Record<string, string> = {
  status: 'Status', assignee: 'Assigned to', priority: 'Priority', due: 'Follow-up', resolution: 'Resolution',
  satisfaction: 'Customer feedback', title: 'Title', customer: 'Customer', phone: 'Contact number',
  location: 'Site', category: 'Category', team: 'Team', channel: 'First contact', description: 'Description',
};
/** "Status: Assigned to In Progress" lines for the history. */
export function describeChanges(changes: TicketEvent['changes']): string[] {
  return Object.entries(changes ?? {}).map(([k, [from, to]]) => {
    const show = (v: unknown) => (v === null || v === undefined || v === '' ? 'not set' : String(v));
    return `${FIELD_LABELS[k] ?? k}: ${show(from)} to ${show(to)}`;
  });
}

const csvCell = (v: unknown) => {
  const s = String(v ?? '');
  // A leading = + - @ would run as a formula in spreadsheet apps.
  const safe = /^[=+\-@\t\r]/.test(s.trimStart()) ? "'" + s : s;
  return '"' + safe.replaceAll('"', '""') + '"';
};
export function ticketsCsv(tickets: Ticket[], profiles: Profile[]): string {
  const cols: [string, (t: Ticket) => unknown][] = [
    ['number', (t) => t.number], ['title', (t) => t.title], ['customer', (t) => t.customer], ['phone', (t) => t.phone],
    ['location', (t) => t.location], ['category', (t) => t.category], ['team', (t) => t.team], ['status', (t) => t.status],
    ['priority', (t) => t.priority], ['assignee', (t) => assigneeName(t, profiles)], ['due', (t) => t.due ?? ''],
    ['resolution', (t) => t.resolution], ['satisfaction', (t) => t.satisfaction], ['created_at', (t) => t.created_at ?? ''],
  ];
  return '﻿' + [cols.map((c) => c[0]).join(','), ...tickets.map((t) => cols.map((c) => csvCell(c[1](t))).join(','))].join('\r\n');
}

export function fullExport(tickets: Ticket[], events: TicketEvent[], materials: MaterialUse[], profiles: Profile[]) {
  return {
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    tickets: tickets.map((t) => ({
      ...t,
      assignee: assigneeName(t, profiles),
      events: events.filter((e) => e.ticket_id === t.id),
      materials: materials.filter((m) => m.ticket_id === t.id),
    })),
  };
}

/** A fresh client-side id for create_ticket, so a retried request cannot create two tickets. */
export const newId = () => crypto.randomUUID();
