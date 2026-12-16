import { describe, expect, it } from 'vitest';
import { buckets, periodFor, periodLabel, progressByPerson, shiftPeriod, trend } from '../src/progress';
import type { Profile, Ticket, TicketEvent } from '../src/types';

const people: Profile[] = [
  { id: 'a', name: 'Awa', role: 'technician', active: true },
  { id: 'b', name: 'Bakary', role: 'manager', active: true },
];
const ticket = (id: string, assignee: string | null, status = 'In Progress', due = '2026-12-30') =>
  ({ id, assignee_id: assignee, status, due } as unknown as Ticket);
let seq = 0;
const ev = (ticket_id: string, actor: string, at: string, kind: TicketEvent['kind'], changes: TicketEvent['changes'] = {}) =>
  ({ id: ++seq, ticket_id, actor_id: actor, actor_name: actor, at, kind, update_type: '', note: '', changes, detail: {} } as TicketEvent);

describe('periods', () => {
  it('builds month, quarter and year periods and moves between them', () => {
    expect(periodFor('month', '2026-12-16')).toEqual({ kind: 'month', start: '2026-12-01', end: '2027-01-01' });
    expect(periodFor('quarter', '2026-11-03')).toEqual({ kind: 'quarter', start: '2026-10-01', end: '2027-01-01' });
    expect(shiftPeriod(periodFor('quarter', '2026-02-10'), -1).start).toBe('2025-10-01');
    expect(periodLabel(periodFor('quarter', '2026-05-01'))).toBe('Q2 2026 (Apr to Jun)');
    expect(buckets(periodFor('month', '2026-02-10')).map((b) => b.label)).toEqual(['1–7', '8–14', '15–21', '22–28']);
    expect(buckets(periodFor('year', '2026-02-10'))).toHaveLength(12);
  });
});

describe('work progress', () => {
  const tickets = [ticket('t1', 'a', 'Resolved'), ticket('t2', 'a', 'In Progress', '2026-12-01'), ticket('t3', null, 'Closed')];
  const events = [
    ev('t1', 'a', '2026-12-05T10:00:00Z', 'technical', { status: ['In Progress', 'Resolved'] }),
    ev('t1', 'b', '2026-12-06T10:00:00Z', 'customer'),
    ev('t2', 'a', '2026-11-20T10:00:00Z', 'note'),
    ev('t3', 'b', '2026-12-07T10:00:00Z', 'update', { status: ['Open', 'Closed'] }),
    ev('t1', 'a', '2026-12-08T10:00:00Z', 'update', { status: ['Resolved', 'Closed'] }),
  ];
  it('credits completions to the assignee and counts each ticket once', () => {
    const rows = progressByPerson(periodFor('month', '2026-12-16'), tickets, events, people, '2026-12-16');
    const a = rows.find((r) => r.id === 'a')!;
    const b = rows.find((r) => r.id === 'b')!;
    expect(a).toMatchObject({ completed: 1, updates: 2, siteWork: 1, openNow: 1, overdueNow: 1 });
    expect(b).toMatchObject({ completed: 1, updates: 2, customer: 1 });
  });
  it('splits the period into chart columns', () => {
    const cols = trend(periodFor('month', '2026-12-16'), events);
    expect(cols[0]).toEqual({ label: '1–7', completed: 2, updates: 3 });
    expect(cols[1]).toEqual({ label: '8–14', completed: 0, updates: 1 });
  });
});
