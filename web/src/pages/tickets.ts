import { h, options, field } from '../dom';
import { STAGES, byUrgency, emptyFilter, filterTickets, listValues } from '../domain';
import type { Ctx } from '../app';
import { ticketTable } from './components';

export function ticketsPage(ctx: Ctx) {
  const { snap, filter } = ctx;
  const results = h('div', { class: 'results' });
  const draw = () => {
    const rows = filterTickets(snap.tickets, filter, ctx.day).sort(byUrgency(ctx.day));
    results.replaceChildren(
      h('p', { class: 'count-line', role: 'status' }, `${rows.length} of ${snap.tickets.length} tickets`),
      ticketTable(ctx, rows));
  };

  const legacyNames = [...new Set(snap.tickets.map((t) => t.legacy_assignee).filter((n): n is string => !!n))];
  const assignees: [string, string][] = [
    ['__none', 'Unassigned'],
    ...snap.profiles.filter((p) => p.active).map((p): [string, string] => [p.id, p.name]),
    ...legacyNames.map((n): [string, string] => ['legacy:' + n, `${n} (no account)`]),
  ];
  const sel = (key: 'status' | 'priority' | 'assignee' | 'stage', label: string, vals: string[], blank: string, labels: Record<string, string> = {}) =>
    field(label, h('select', { on: { change: (e: Event) => { (filter as unknown as Record<string, string>)[key] = (e.target as HTMLSelectElement).value; draw(); } } },
      options(vals, filter[key], blank, labels)));

  const search = h('input', { type: 'search', value: filter.search, placeholder: 'Number, customer, site or title',
    on: { input: (e: Event) => { filter.search = (e.target as HTMLInputElement).value; draw(); } } });
  const overdue = h('input', { type: 'checkbox', checked: filter.overdue, on: { change: (e: Event) => { filter.overdue = (e.target as HTMLInputElement).checked; draw(); } } });

  const bar = h('form', { class: 'filters', role: 'search', on: { submit: (e: Event) => e.preventDefault() } },
    field('Search', search),
    sel('stage', 'Stage', STAGES.map((s) => s.key), 'Any stage', Object.fromEntries(STAGES.map((s) => [s.key, s.label]))),
    sel('status', 'Status', listValues(snap.lists, 'status'), 'Any status'),
    sel('priority', 'Priority', listValues(snap.lists, 'priority'), 'Any priority'),
    sel('assignee', 'Assigned to', assignees.map((a) => a[0]), 'Anyone', Object.fromEntries(assignees)),
    h('label', { class: 'check' }, overdue, 'Overdue only'),
    h('button', { type: 'button', class: 'ghost', on: { click: () => { Object.assign(filter, emptyFilter()); ctx.render(); } } }, 'Clear filters'));

  draw();
  return h('div', null, bar, results);
}
