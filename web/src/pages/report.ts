import { h } from '../dom';
import { assigneeName, formatDate } from '../domain';
import type { Ctx } from '../app';
import { priorityTag, statusBadge, ticketPicker, timeline } from './components';

export function reportPage(ctx: Ctx) {
  const { snap } = ctx;
  if (!snap.tickets.length) return h('p', { class: 'empty panel' }, 'No tickets yet.');
  const { current: t, picker } = ticketPicker(ctx, 'report', snap.tickets, ctx.render);
  const src = (t.legacy_source?.ticket ?? {}) as Record<string, string>;
  const used = snap.materials.filter((m) => m.ticket_id === t.id);
  return h('div', null,
    h('div', { class: 'panel no-print report-controls' }, picker,
      h('div', { class: 'row' },
        h('button', { class: 'primary', type: 'button', on: { click: () => window.print() } }, 'Print or save as PDF'),
        h('button', { class: 'ghost', type: 'button', on: { click: () => ctx.openTicket(t.id) } }, 'Open ticket'))),
    h('article', { class: 'report panel' },
      h('header', null,
        h('p', { class: 'report-org' }, 'Unique Group service ticket report'),
        h('h2', null, t.number), h('p', { class: 'report-title' }, t.title),
        h('div', { class: 'tags' }, statusBadge(t.status), priorityTag(t.priority))),
      h('dl', { class: 'facts two' },
        h('dt', null, 'Customer'), h('dd', null, t.customer),
        h('dt', null, 'Contact'), h('dd', null, src['Phone/Email'] || t.phone || 'Not recorded'),
        h('dt', null, 'Site'), h('dd', null, t.location),
        h('dt', null, 'Service'), h('dd', null, `${t.category}, ${t.team} team`),
        h('dt', null, 'Assigned to'), h('dd', null, assigneeName(t, snap.profiles) || 'Nobody'),
        h('dt', null, 'Opened'), h('dd', null, t.created_at ? formatDate(t.created_at) : 'Unknown (imported)'),
        h('dt', null, 'Follow up by'), h('dd', null, formatDate(t.due)),
        h('dt', null, 'Original request / invoice'), h('dd', null, `${src['Service Request No.'] || 'Not recorded'} / ${src['Invoice No.'] || 'Not recorded'}`)),
      h('h3', null, 'Request'), h('p', null, t.description),
      h('h3', null, 'Resolution and feedback'), h('p', null, t.resolution || 'Not resolved yet.'), h('p', null, `Customer feedback: ${t.satisfaction}`),
      h('h3', null, 'Materials used'),
      used.length ? h('ul', { class: 'materials' }, used.map((m) => h('li', null, m.material, h('strong', null, `${m.qty} ${m.unit}`)))) : h('p', null, 'None recorded.'),
      h('h3', null, 'History'), timeline(snap.events.filter((e) => e.ticket_id === t.id))));
}
