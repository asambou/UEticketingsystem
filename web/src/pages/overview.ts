import { h } from '../dom';
import { STAGES, byUrgency, formatDateTime, isFinished, isOverdue, stageOf, emptyFilter } from '../domain';
import type { Ctx } from '../app';
import { ticketTable } from './components';

export function overviewPage(ctx: Ctx) {
  const { snap, day } = ctx;
  // Technicians see their own work; every other role sees every ticket.
  const ownOnly = snap.me.role === 'technician';
  const mine = ownOnly ? snap.tickets.filter((t) => t.assignee_id === snap.me.id) : snap.tickets;
  const counts = STAGES.map((s) => ({ ...s, n: mine.filter((t) => stageOf(t.status) === s.key).length }));
  const total = mine.length;

  const showStage = (key: string) => {
    Object.assign(ctx.filter, emptyFilter(), { stage: key });
    ctx.go('tickets');
  };

  // The pipeline: one bar, each stage as wide as its share of tickets.
  const strip = h('section', { class: 'pipeline', 'aria-labelledby': 'pipe-h' },
    h('h2', { id: 'pipe-h' }, ownOnly ? 'Where your requests stand' : 'Where every request stands'),
    total
      ? h('div', { class: 'pipe-bar' }, counts.filter((c) => c.n).map((c) =>
          h('button', { type: 'button', class: `pipe-seg s-${c.key}`, style: `flex-grow:${c.n}`, on: { click: () => showStage(c.key) },
            'aria-label': `${c.n} ${c.label}. Show these tickets.` },
            h('span', { class: 'pipe-n' }, String(c.n)), h('span', { class: 'pipe-l' }, c.label))))
      : h('p', { class: 'empty' }, 'No tickets yet.'),
    h('ul', { class: 'pipe-legend' }, counts.map((c) =>
      h('li', { class: `s-${c.key}` }, h('span', { class: 'dot', 'aria-hidden': 'true' }), `${c.label} `, h('strong', null, String(c.n))))));

  const attention = mine.filter((t) => !isFinished(t) && (isOverdue(t, day) || t.status === 'Escalated')).sort(byUrgency(day));
  const recent = snap.events.filter((e) => mine.some((t) => t.id === e.ticket_id)).slice(-6).reverse();
  const numberOf = (id: string) => snap.tickets.find((t) => t.id === id)?.number ?? '';

  return h('div', { class: 'overview' },
    strip,
    h('div', { class: 'two-col' },
      h('section', { class: 'panel attention', 'aria-labelledby': 'att-h' },
        h('div', { class: 'panel-head' },
          h('h2', { id: 'att-h' }, 'Needs attention'),
          attention.length ? h('button', { class: 'link', type: 'button', on: { click: () => { Object.assign(ctx.filter, emptyFilter(), { overdue: true }); ctx.go('tickets'); } } }, 'See all overdue') : null),
        h('p', { class: 'panel-note' }, 'Overdue follow-ups and escalations, most urgent first.'),
        ticketTable(ctx, attention.slice(0, 6), { compact: true, empty: 'Nothing overdue or escalated. Good.' })),
      h('section', { class: 'panel', 'aria-labelledby': 'act-h' },
        h('div', { class: 'panel-head' }, h('h2', { id: 'act-h' }, 'Latest activity')),
        recent.length
          ? h('ul', { class: 'activity' }, recent.map((e) => h('li', null,
              h('button', { class: 'link num', type: 'button', on: { click: () => ctx.openTicket(e.ticket_id) } }, numberOf(e.ticket_id)),
              h('span', { class: 'act-note' }, e.note),
              h('span', { class: 'sub' }, `${e.actor_name}, ${formatDateTime(e.at)}`))))
          : h('p', { class: 'empty' }, 'Activity appears here as the team works.'))));
}
