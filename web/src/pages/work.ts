import { h, field, options, formValues } from '../dom';
import { assigneeName, byUrgency, canEdit, checkTicketState, isFinished, listValues, statusChoices } from '../domain';
import type { Ctx } from '../app';
import { statusBadge, ticketPicker, timeline } from './components';

function summary(ctx: Ctx, t: { id: string; title: string; location: string; status: string; customer: string } & Parameters<typeof assigneeName>[0]) {
  return h('div', { class: 'work-summary' },
    h('div', null, h('strong', null, t.title), h('span', { class: 'sub' }, `${t.customer}, ${t.location}. Assigned to ${assigneeName(t, ctx.snap.profiles) || 'nobody'}.`)),
    statusBadge(t.status),
    h('button', { class: 'link', type: 'button', on: { click: () => ctx.openTicket(t.id) } }, 'Open ticket'));
}

export function techPage(ctx: Ctx) {
  const { snap } = ctx;
  const rows = snap.tickets.filter((t) => canEdit(snap.me, t) && !isFinished(t)).sort(byUrgency(ctx.day));
  if (!rows.length) return h('p', { class: 'empty panel' }, 'No open tickets are assigned to you. When dispatch assigns one, it appears here.');
  const { current: t, picker } = ticketPicker(ctx, 'tech', rows, ctx.render);
  const form: HTMLFormElement = h('form', { class: 'grid-form panel', on: { submit: (e: Event) => {
    e.preventDefault();
    const f = formValues(form);
    void ctx.run(form, async () => {
      await ctx.backend.recordTechnical(t.id, t.version, {
        activity: f.activity, completion: f.completion, started: f.started, completed: f.completed,
        vehicle: f.vehicle, action: f.action, notes: f.notes, status: f.status,
      });
      ctx.toast('Site work recorded.');
      await ctx.refresh();
    });
  } } },
    field('Activity', h('select', { name: 'activity' }, options(listValues(snap.lists, 'activity'), 'Inspection'))),
    field('Progress', h('select', { name: 'completion' }, options(listValues(snap.lists, 'completion'), 'In Progress'))),
    field('Started', h('input', { name: 'started', type: 'datetime-local' })),
    field('Finished', h('input', { name: 'completed', type: 'datetime-local' })),
    field('Vehicle', h('input', { name: 'vehicle', maxlength: 80 })),
    field('Ticket status', h('select', { name: 'status' }, options(statusChoices(listValues(snap.lists, 'status'), snap.me.role, t.status), t.status)),
      'Resolving here uses the action taken as the resolution summary.'),
    field('Action taken', h('textarea', { name: 'action', required: true, maxlength: 3000, rows: 3 }), undefined, true),
    field('Notes', h('textarea', { name: 'notes', maxlength: 3000, rows: 2 }), undefined, true),
    h('div', { class: 'row wide' }, h('button', { class: 'primary', type: 'submit' }, 'Record site work')));
  return h('div', { class: 'work' },
    h('div', { class: 'panel' }, picker, summary(ctx, t)),
    form,
    h('section', { class: 'panel' }, h('h2', null, 'Site work so far'), timeline(snap.events.filter((e) => e.ticket_id === t.id), ['technical', 'note', 'material'])));
}

export function managerPage(ctx: Ctx) {
  const { snap } = ctx;
  const rows = [...snap.tickets].sort(byUrgency(ctx.day));
  if (!rows.length) return h('p', { class: 'empty panel' }, 'No tickets yet. Create one with New ticket.');
  const { current: t, picker } = ticketPicker(ctx, 'manager', rows, ctx.render);
  const form: HTMLFormElement = h('form', { class: 'grid-form panel', on: { submit: (e: Event) => {
    e.preventDefault();
    const f = formValues(form);
    void ctx.run(form, async () => {
      const status = f.escalation === 'Yes' ? 'Escalated' : f.status;
      const problem = checkTicketState({ status, resolution: f.resolution, satisfaction: f.satisfaction, assignee_id: t.assignee_id, legacy_assignee: t.legacy_assignee });
      if (problem) throw new Error(problem);
      if (f.followup === 'Yes' && !f.due) throw new Error('Set the next follow-up date.');
      await ctx.backend.recordCustomer(t.id, t.version, {
        type: f.type, contact: f.contact, followup: f.followup, due: f.due, escalation: f.escalation, satisfaction: f.satisfaction,
        status: f.status, resolution: f.resolution, notes: f.notes, next_action: f.next_action, manager_notes: f.manager_notes,
      });
      ctx.toast('Customer update recorded.');
      await ctx.refresh();
    });
  } } },
    field('How you reached them', h('select', { name: 'type' }, options(listValues(snap.lists, 'update_type'), 'Call'))),
    field('Contact used', h('input', { name: 'contact', maxlength: 180, value: t.phone })),
    field('Follow-up needed?', h('select', { name: 'followup' }, options(listValues(snap.lists, 'yes_no'), 'Yes'))),
    field('Next follow-up', h('input', { name: 'due', type: 'date', value: t.due ?? '' })),
    field('Escalate?', h('select', { name: 'escalation' }, options(listValues(snap.lists, 'yes_no'), 'No')), 'Yes sets the status to Escalated.'),
    field('Customer feedback', h('select', { name: 'satisfaction' }, options(listValues(snap.lists, 'satisfaction'), t.satisfaction))),
    field('Status', h('select', { name: 'status' }, options(listValues(snap.lists, 'status'), t.status))),
    field('Resolution summary', h('textarea', { name: 'resolution', maxlength: 3000, rows: 2 }, t.resolution)),
    field('What the customer was told', h('textarea', { name: 'notes', required: true, maxlength: 3000, rows: 3 }), undefined, true),
    field('Next action', h('input', { name: 'next_action', required: true, maxlength: 1000 }), undefined, true),
    field('Manager notes', h('textarea', { name: 'manager_notes', maxlength: 2000, rows: 2 }), 'Internal only.', true),
    h('div', { class: 'row wide' }, h('button', { class: 'primary', type: 'submit' }, 'Record customer update')));
  return h('div', { class: 'work' },
    h('div', { class: 'panel' }, picker, summary(ctx, t)),
    form,
    h('section', { class: 'panel' }, h('h2', null, 'Customer contact so far'), timeline(snap.events.filter((e) => e.ticket_id === t.id), ['customer'])));
}
