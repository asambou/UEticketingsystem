import { h } from '../dom';
import { assigneeName, describeChanges, formatDate, formatDateTime, isOverdue, stageOf } from '../domain';
import type { Ctx } from '../app';
import type { Ticket, TicketEvent } from '../types';

export const statusBadge = (status: string) => h('span', { class: `status s-${stageOf(status)}` }, status);
export const priorityTag = (p: string) => h('span', { class: `prio p-${p.toLowerCase()}` }, p);

export function dueCell(t: Ticket, day: string) {
  const late = isOverdue(t, day);
  return h('span', { class: late ? 'due late' : 'due' }, formatDate(t.due), late ? h('span', { class: 'late-tag' }, 'Overdue') : null);
}

export function ticketTable(ctx: Ctx, rows: Ticket[], opts: { compact?: boolean; empty?: string } = {}) {
  if (!rows.length) return h('p', { class: 'empty' }, opts.empty ?? 'No tickets match. Clear a filter or create a ticket.');
  const open = (t: Ticket) => ctx.openTicket(t.id);
  return h('div', { class: 'table-wrap' }, h('table', { class: 'tickets' },
    h('thead', null, h('tr', null,
      h('th', { scope: 'col' }, 'Ticket'), h('th', { scope: 'col' }, 'Status'), h('th', { scope: 'col' }, 'Priority'),
      opts.compact ? null : h('th', { scope: 'col' }, 'Assigned to'), h('th', { scope: 'col' }, 'Follow-up'))),
    h('tbody', null, rows.map((t) => h('tr', { class: `ticket-row s-${stageOf(t.status)}` },
      h('td', null,
        h('button', { class: 'ticket-link', type: 'button', on: { click: () => open(t) } },
          h('span', { class: 'num' }, t.number), h('span', { class: 'title' }, t.title)),
        h('span', { class: 'sub' }, `${t.customer}, ${t.location}`)),
      h('td', null, statusBadge(t.status)),
      h('td', null, priorityTag(t.priority)),
      opts.compact ? null : h('td', null, assigneeName(t, ctx.snap.profiles) || h('span', { class: 'muted' }, 'Unassigned')),
      h('td', null, dueCell(t, ctx.day)))))));
}

const KIND_LABEL: Record<string, string> = {
  created: 'Created', update: 'Updated', note: 'Work note', technical: 'Site work', customer: 'Customer update', material: 'Material used',
};
const DETAIL_LABEL: Record<string, string> = {
  activity: 'Activity', completion: 'Completion', started: 'Started', completed: 'Finished', vehicle: 'Vehicle', action: 'Action taken',
  notes: 'Notes', contact: 'Contact', followup: 'Follow-up needed', next_due: 'Next follow-up', escalation: 'Escalate',
  satisfaction: 'Customer feedback', next_action: 'Next action', manager_notes: 'Manager notes',
};

export function timeline(events: TicketEvent[], kinds?: TicketEvent['kind'][]) {
  const list = events.filter((e) => !kinds || kinds.includes(e.kind)).slice().reverse();
  if (!list.length) return h('p', { class: 'empty' }, 'Nothing recorded yet.');
  return h('ol', { class: 'timeline' }, list.map((e) => {
    const details = Object.entries(e.detail ?? {}).filter(([k]) => DETAIL_LABEL[k] && k !== 'material' && k !== 'qty' && k !== 'unit');
    const changes = describeChanges(e.changes);
    // Structured fields say it better than the generated summary line.
    const showNote = !(e.kind === 'technical' || e.kind === 'customer') || !details.length;
    return h('li', { class: `ev k-${e.kind}` },
      h('div', { class: 'ev-head' },
        h('strong', null, KIND_LABEL[e.kind] ?? e.kind),
        h('span', null, `${e.actor_name}, ${formatDateTime(e.at)}`),
        e.update_type && e.update_type !== 'Internal Follow-up' ? h('span', { class: 'via' }, e.update_type) : null),
      showNote ? h('p', { class: 'ev-note' }, e.note) : null,
      details.length ? h('dl', { class: 'ev-detail' }, details.flatMap(([k, v]) => [h('dt', null, DETAIL_LABEL[k]), h('dd', null, String(v))])) : null,
      changes.length ? h('ul', { class: 'ev-changes' }, changes.map((c) => h('li', null, c))) : null,
      e.detail?.v1_extra ? h('details', { class: 'ev-extra' }, h('summary', null, 'Original workbook record'),
        h('pre', { class: 'raw' }, JSON.stringify(e.detail.v1_extra, null, 2))) : null);
  }));
}

/** Ticket picker for the work pages: urgent first, remembers the choice per page. */
export function ticketPicker(ctx: Ctx, page: string, rows: Ticket[], onPick: () => void) {
  const current = rows.find((t) => t.id === ctx.chosen[page]) ?? rows[0];
  if (current) ctx.chosen[page] = current.id;
  const select = h('select', { id: `pick-${page}`, on: { change: (e: Event) => { ctx.chosen[page] = (e.target as HTMLSelectElement).value; onPick(); } } },
    rows.map((t) => h('option', { value: t.id, selected: t.id === current?.id }, `${t.number}: ${t.title} (${t.status})`)));
  return { current, picker: h('div', { class: 'field wide' }, h('label', { for: select.id }, 'Ticket'), select) };
}
