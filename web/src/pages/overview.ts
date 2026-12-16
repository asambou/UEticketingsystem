import { h, clear } from '../dom';
import { STAGES, byUrgency, formatDateTime, isFinished, isOverdue, roleLabel, stageOf, emptyFilter } from '../domain';
import { periodFor, periodLabel, progressByPerson, shiftPeriod, trend, type Period, type PeriodKind } from '../progress';
import type { Ticket, TicketEvent } from '../types';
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
  // The three tickets with the most recent activity, newest entry each.
  const recent: typeof snap.events = [];
  for (const e of snap.events.filter((x) => mine.some((t) => t.id === x.ticket_id)).slice().reverse()) {
    if (recent.length === 3) break;
    if (!recent.some((r) => r.ticket_id === e.ticket_id)) recent.push(e);
  }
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
          : h('p', { class: 'empty' }, 'Activity appears here as the team works.'))),
    progressPanel(ctx, mine, snap.events.filter((e) => mine.some((t) => t.id === e.ticket_id)), ownOnly));
}

// Kept while the app is open, so moving between pages keeps the chosen period.
let period: Period | null = null;

function progressPanel(ctx: Ctx, tickets: Ticket[], events: TicketEvent[], ownOnly: boolean) {
  const { snap, day } = ctx;
  period ??= periodFor('month', day);
  const body = h('div', { class: 'progress-body' });
  const label = h('p', { class: 'period-label', 'aria-live': 'polite' });
  const kinds: [PeriodKind, string][] = [['month', 'Monthly'], ['quarter', 'Quarterly'], ['year', 'Yearly']];
  const kindButtons = kinds.map(([k, text]) => h('button', { type: 'button', class: 'seg', on: { click: () => { period = periodFor(k, period!.start); draw(); } } }, text));
  const prev = h('button', { type: 'button', class: 'ghost icon', 'aria-label': 'Previous period', on: { click: () => { period = shiftPeriod(period!, -1); draw(); } } }, '‹');
  const next = h('button', { type: 'button', class: 'ghost icon', 'aria-label': 'Next period', on: { click: () => { period = shiftPeriod(period!, 1); draw(); } } }, '›');

  function draw() {
    const p = period!;
    kindButtons.forEach((b, i) => b.setAttribute('aria-pressed', String(kinds[i][0] === p.kind)));
    next.disabled = shiftPeriod(p, 1).start > day;
    label.textContent = periodLabel(p);
    const people = progressByPerson(p, tickets, events, snap.profiles, day).filter((r) => !ownOnly || r.id === snap.me.id);
    const cols = trend(p, events);
    clear(body, trendChart(cols), personTable(people, ownOnly));
  }
  draw();
  return h('section', { class: 'panel progress', 'aria-labelledby': 'prog-h' },
    h('div', { class: 'panel-head progress-head' },
      h('div', null,
        h('h2', { id: 'prog-h' }, ownOnly ? 'Your work progress' : 'Work progress by person'),
        label),
      h('div', { class: 'progress-tools no-print' },
        h('div', { class: 'segmented', role: 'group', 'aria-label': 'Report period' }, kindButtons),
        prev, next,
        h('button', { type: 'button', class: 'ghost', on: { click: () => window.print() } }, 'Print report'))),
    h('p', { class: 'panel-note' }, 'Completed means a ticket moved to resolved or closed in the period, credited to the person it is assigned to. Updates are every entry a person logged. Open and overdue are as of today.'),
    body);
}

function trendChart(cols: { label: string; completed: number; updates: number }[]) {
  const max = Math.max(1, ...cols.flatMap((c) => [c.completed, c.updates]));
  const total = cols.reduce((a, c) => ({ completed: a.completed + c.completed, updates: a.updates + c.updates }), { completed: 0, updates: 0 });
  const bar = (n: number, cls: string, what: string, col: string) =>
    h('span', { class: `col-bar ${cls}`, style: `height:${(n / max) * 100}%`, title: `${col}: ${n} ${what}` },
      h('span', { class: 'col-val' }, n ? String(n) : ''));
  return h('figure', { class: 'trend' },
    h('div', { class: 'trend-totals' },
      h('p', null, h('strong', null, String(total.completed)), ' tickets completed'),
      h('p', null, h('strong', null, String(total.updates)), ' updates logged')),
    h('ul', { class: 'legend', 'aria-hidden': 'true' },
      h('li', { class: 'k-done' }, 'Tickets completed'), h('li', { class: 'k-upd' }, 'Updates logged')),
    h('div', { class: 'cols', role: 'img', 'aria-label': cols.map((c) => `${c.label}: ${c.completed} completed, ${c.updates} updates`).join('; ') },
      cols.map((c) => h('div', { class: 'col' },
        h('div', { class: 'col-pair' }, bar(c.completed, 'done', 'completed', c.label), bar(c.updates, 'upd', 'updates', c.label)),
        h('span', { class: 'col-label' }, c.label)))));
}

function personTable(rows: ReturnType<typeof progressByPerson>, ownOnly: boolean) {
  if (!rows.length) return h('p', { class: 'empty' }, 'No work recorded in this period.');
  const maxDone = Math.max(1, ...rows.map((r) => r.completed));
  const maxUpd = Math.max(1, ...rows.map((r) => r.updates));
  const meter = (n: number, max: number, cls: string) =>
    h('span', { class: 'meter' }, h('span', { class: `meter-fill ${cls}`, style: `width:${(n / max) * 100}%` }), h('span', { class: 'meter-n' }, String(n)));
  return h('div', { class: 'table-wrap' }, h('table', { class: 'people-progress' },
    h('thead', null, h('tr', null,
      h('th', { scope: 'col' }, ownOnly ? 'You' : 'Person'),
      h('th', { scope: 'col' }, 'Tickets completed'), h('th', { scope: 'col' }, 'Updates logged'),
      h('th', { scope: 'col', class: 'n' }, 'Site work'), h('th', { scope: 'col', class: 'n' }, 'Customer updates'),
      h('th', { scope: 'col', class: 'n' }, 'Open now'), h('th', { scope: 'col', class: 'n' }, 'Overdue now'))),
    h('tbody', null, rows.map((r) => h('tr', null,
      h('td', null, h('strong', null, r.name), h('span', { class: 'sub' }, roleLabel(r.role))),
      h('td', null, meter(r.completed, maxDone, 'done')),
      h('td', null, meter(r.updates, maxUpd, 'upd')),
      h('td', { class: 'n' }, String(r.siteWork)),
      h('td', { class: 'n' }, String(r.customer)),
      h('td', { class: 'n' }, String(r.openNow)),
      h('td', { class: r.overdueNow ? 'n late' : 'n' }, String(r.overdueNow)))))));
}
