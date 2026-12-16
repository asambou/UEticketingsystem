import { beforeAll, describe, expect, it } from 'vitest';
import { configureRoles } from '../src/domain';
import { DEMO_ROLES } from '../src/backend/reference';

beforeAll(() => configureRoles(DEMO_ROLES));
import {
  addDays, byUrgency, checkTicketState, describeChanges, emptyFilter, filterTickets, initials, isOverdue, statusChoices, stageOf, ticketsCsv, today,
} from '../src/domain';
import type { Profile, Ticket } from '../src/types';

const base: Ticket = {
  id: 't1', number: 'UE-TKT-261201-000001', title: 'Inverter fault', customer: 'Lodge', phone: '', location: 'Kololi',
  category: 'Inverter', priority: 'High', team: 'Technical', channel: 'Call', description: 'x', status: 'Open',
  assignee_id: null, legacy_assignee: null, due: '2026-12-10', resolution: '', satisfaction: 'Not Yet Confirmed',
  created_at: null, created_by: null, updated_at: '2026-12-01T00:00:00Z', version: 1, legacy_source: null,
};
const t = (over: Partial<Ticket>): Ticket => ({ ...base, ...over });
const people: Profile[] = [{ id: 'p1', name: 'Awa Jallow', role: 'technician', active: true }];

describe('dates', () => {
  it('uses Gambian time for today', () => {
    expect(today(new Date('2026-12-11T23:30:00Z'))).toBe('2026-12-11');
  });
  it('adds days across a month end', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
  it('counts waiting tickets as overdue but not finished ones', () => {
    expect(isOverdue(t({ status: 'Pending Parts' }), '2026-12-11')).toBe(true);
    expect(isOverdue(t({ status: 'Closed' }), '2026-12-11')).toBe(false);
    expect(isOverdue(t({ due: null }), '2026-12-11')).toBe(false);
    expect(isOverdue(t({}), '2026-12-10')).toBe(false);
  });
});

describe('filters and ordering', () => {
  const rows = [
    t({ id: 'a', status: 'Open', priority: 'Low', due: '2026-12-20' }),
    t({ id: 'b', status: 'In Progress', priority: 'Critical', due: '2026-12-15', assignee_id: 'p1' }),
    t({ id: 'c', status: 'Escalated', priority: 'Medium', due: '2026-12-01', legacy_assignee: 'Old Name', customer: 'Harbour Stores' }),
  ];
  it('filters by stage, assignee kinds, overdue and search', () => {
    expect(filterTickets(rows, { ...emptyFilter(), stage: 'active' }, '2026-12-11').map((x) => x.id)).toEqual(['b']);
    expect(filterTickets(rows, { ...emptyFilter(), assignee: '__none' }).map((x) => x.id)).toEqual(['a']);
    expect(filterTickets(rows, { ...emptyFilter(), assignee: 'legacy:Old Name' }).map((x) => x.id)).toEqual(['c']);
    expect(filterTickets(rows, { ...emptyFilter(), overdue: true }, '2026-12-11').map((x) => x.id)).toEqual(['c']);
    expect(filterTickets(rows, { ...emptyFilter(), search: 'harbour' }).map((x) => x.id)).toEqual(['c']);
  });
  it('puts overdue first, then priority', () => {
    expect([...rows].sort(byUrgency('2026-12-11')).map((x) => x.id)).toEqual(['c', 'b', 'a']);
  });
  it('maps statuses to stages', () => {
    expect(stageOf('Pending Customer')).toBe('waiting');
    expect(stageOf('Resolved - Pending Confirmation')).toBe('confirm');
  });
});

describe('ticket rules mirror the database', () => {
  it('requires a resolution to resolve and feedback to close', () => {
    expect(checkTicketState(t({ status: 'Resolved' }))).toMatch(/resolution/);
    expect(checkTicketState(t({ status: 'Closed', resolution: 'Done' }))).toMatch(/feedback/);
    expect(checkTicketState(t({ status: 'Closed', resolution: 'Done', satisfaction: 'No Response' }))).toBeNull();
  });
  it('requires someone for Assigned, a historical name counts', () => {
    expect(checkTicketState(t({ status: 'Assigned' }))).toMatch(/assigned/);
    expect(checkTicketState(t({ status: 'Assigned', legacy_assignee: 'Old Name' }))).toBeNull();
  });
  it('does not offer technicians close or cancel unless already set', () => {
    const all = ['Open', 'Closed', 'Cancelled'];
    expect(statusChoices(all, 'technician', 'Open')).toEqual(['Open']);
    expect(statusChoices(all, 'technician', 'Closed')).toEqual(['Open', 'Closed']);
    expect(statusChoices(all, 'manager', 'Open')).toEqual(all);
  });
});

describe('display helpers', () => {
  it('makes initials from the real name', () => {
    expect(initials('Alex Sambou')).toBe('AS');
    expect(initials('Operations Director')).toBe('OD');
  });
  it('describes changes in plain words', () => {
    expect(describeChanges({ status: ['Open', 'In Progress'], due: [null, '2026-12-12'] }))
      .toEqual(['Status: Open to In Progress', 'Follow-up: not set to 2026-12-12']);
  });
  it('neutralises spreadsheet formulas in CSV and includes the assignee name', () => {
    const csv = ticketsCsv([t({ title: '=HYPERLINK("x")', assignee_id: 'p1' })], people);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('"Awa Jallow"');
  });
});
