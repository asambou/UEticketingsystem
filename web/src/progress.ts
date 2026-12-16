// Work progress by person for a month, quarter or year. Pure: tested in
// tests/progress.test.ts. Dates are days in The Gambia (YYYY-MM-DD).
import { isFinished, isOverdue, today } from './domain';
import type { Profile, Ticket, TicketEvent } from './types';

export type PeriodKind = 'month' | 'quarter' | 'year';
export interface Period { kind: PeriodKind; start: string; end: string } // end is exclusive

const DONE = ['Resolved - Pending Confirmation', 'Resolved', 'Closed'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const ymd = (y: number, m: number, d = 1) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.toISOString().slice(0, 10);
};
const parts = (day: string) => day.split('-').map(Number) as [number, number, number];

export function periodFor(kind: PeriodKind, day: string): Period {
  const [y, m] = parts(day);
  if (kind === 'month') return { kind, start: ymd(y, m), end: ymd(y, m + 1) };
  if (kind === 'quarter') { const q = Math.floor((m - 1) / 3) * 3 + 1; return { kind, start: ymd(y, q), end: ymd(y, q + 3) }; }
  return { kind, start: ymd(y, 1), end: ymd(y + 1, 1) };
}

export function shiftPeriod(p: Period, n: number): Period {
  const [y, m] = parts(p.start);
  const step = p.kind === 'month' ? 1 : p.kind === 'quarter' ? 3 : 12;
  return periodFor(p.kind, ymd(y, m + n * step));
}

export function periodLabel(p: Period): string {
  const [y, m] = parts(p.start);
  if (p.kind === 'month') return `${FULL[m - 1]} ${y}`;
  if (p.kind === 'quarter') return `Q${(m - 1) / 3 + 1} ${y} (${MONTHS[m - 1]} to ${MONTHS[m + 1]})`;
  return String(y);
}

/** Columns for the trend chart: weeks of a month, or the months of a quarter or year. */
export function buckets(p: Period): { label: string; start: string; end: string }[] {
  const [y, m] = parts(p.start);
  if (p.kind === 'month') {
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return [1, 8, 15, 22, 29].filter((d) => d <= last).map((d) => {
      const to = Math.min(d + 6, last);
      return { label: `${d}–${to}`, start: ymd(y, m, d), end: ymd(y, m, to + 1) };
    });
  }
  const n = p.kind === 'quarter' ? 3 : 12;
  return Array.from({ length: n }, (_, i) => ({ label: MONTHS[m - 1 + i], start: ymd(y, m + i), end: ymd(y, m + i + 1) }));
}

/** Day of an event in The Gambia, or null for imported entries without a time. */
const dayOf = (e: TicketEvent) => (e.at ? today(new Date(e.at)) : null);
const within = (d: string | null, start: string, end: string) => !!d && d >= start && d < end;

/** Events that finished a ticket: its status moved into resolved or closed. */
function completions(events: TicketEvent[]) {
  return events.filter((e) => {
    const s = e.changes?.status;
    return Array.isArray(s) && DONE.includes(String(s[1])) && !DONE.includes(String(s[0]));
  });
}

export interface PersonProgress {
  id: string;
  name: string;
  role: string;
  completed: number;
  updates: number;
  siteWork: number;
  customer: number;
  openNow: number;
  overdueNow: number;
}

/**
 * Per person in the period: tickets completed (credited to the ticket's
 * assignee, or whoever completed it when unassigned), updates they logged,
 * of which site work and customer updates; plus what is open for them now.
 */
export function progressByPerson(p: Period, tickets: Ticket[], events: TicketEvent[], people: Profile[], day: string): PersonProgress[] {
  const byId = new Map(tickets.map((t) => [t.id, t]));
  const rows = new Map<string, PersonProgress>();
  const row = (id: string) => {
    let r = rows.get(id);
    if (!r) {
      const who = people.find((x) => x.id === id);
      if (!who) return null;
      r = { id, name: who.name, role: who.role, completed: 0, updates: 0, siteWork: 0, customer: 0, openNow: 0, overdueNow: 0 };
      rows.set(id, r);
    }
    return r;
  };
  const counted = new Set<string>();
  for (const e of completions(events)) {
    if (!within(dayOf(e), p.start, p.end)) continue;
    const who = byId.get(e.ticket_id)?.assignee_id ?? e.actor_id;
    if (!who || counted.has(who + e.ticket_id)) continue;
    counted.add(who + e.ticket_id);
    const r = row(who);
    if (r) r.completed++;
  }
  for (const e of events) {
    if (!e.actor_id || e.kind === 'created' || !within(dayOf(e), p.start, p.end)) continue;
    const r = row(e.actor_id);
    if (!r) continue;
    r.updates++;
    if (e.kind === 'technical') r.siteWork++;
    if (e.kind === 'customer') r.customer++;
  }
  for (const t of tickets) {
    if (!t.assignee_id || isFinished(t)) continue;
    const r = people.some((x) => x.id === t.assignee_id && x.active) ? row(t.assignee_id) : null;
    if (!r) continue;
    r.openNow++;
    if (isOverdue(t, day)) r.overdueNow++;
  }
  return [...rows.values()].sort((a, b) => b.completed - a.completed || b.updates - a.updates || a.name.localeCompare(b.name));
}

/** Team totals per column of the trend chart. */
export function trend(p: Period, events: TicketEvent[]) {
  const done = completions(events);
  return buckets(p).map((b) => ({
    label: b.label,
    completed: new Set(done.filter((e) => within(dayOf(e), b.start, b.end)).map((e) => e.ticket_id)).size,
    updates: events.filter((e) => e.kind !== 'created' && within(dayOf(e), b.start, b.end)).length,
  }));
}
