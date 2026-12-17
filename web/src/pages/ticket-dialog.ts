import { h, clear, field, options, formValues } from '../dom';
import { addDays, assigneeName, canEdit, checkTicketState, formatDate, isManaging, listValues, newId, statusChoices } from '../domain';
import type { Ctx } from '../app';
import type { Ticket, TicketChanges } from '../types';
import { priorityTag, statusBadge, timeline } from './components';

function sheet(labelledBy: string) {
  const dlg = h('dialog', { class: 'sheet', 'aria-labelledby': labelledBy });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  return dlg;
}
const closeButton = (dlg: HTMLDialogElement) => h('button', { class: 'close', type: 'button', 'aria-label': 'Close', on: { click: () => dlg.close() } }, '×');

export function openNewTicketDialog(ctx: Ctx) {
  const { snap } = ctx;
  const dlg = sheet('new-h');
  const staff = snap.profiles.filter((p) => p.active);
  const form: HTMLFormElement = h('form', { class: 'grid-form', on: { submit: (e: Event) => {
    e.preventDefault();
    const f = formValues(form);
    void ctx.run(form, async () => {
      const t = await ctx.backend.createTicket(newId(), {
        title: f.title, customer: f.customer, phone: f.phone, location: f.location, category: f.category, priority: f.priority,
        team: f.team, channel: f.channel, description: f.description, assignee_id: f.assignee_id, due: f.due,
      });
      dlg.close();
      ctx.toast(`Ticket ${t.number} created.`);
      await ctx.refresh();
    });
  } } },
    field('What is the problem?', h('input', { name: 'title', required: true, maxlength: 160, placeholder: 'Inverter stops supplying power' }), undefined, true),
    field('Customer or organisation', h('input', { name: 'customer', required: true, maxlength: 120 })),
    field('Contact number', h('input', { name: 'phone', type: 'tel', maxlength: 40 })),
    field('Site or location', h('input', { name: 'location', required: true, maxlength: 180 }), undefined, true),
    field('Service category', h('select', { name: 'category' }, options(listValues(snap.lists, 'category')))),
    field('Priority', h('select', { name: 'priority' }, options(listValues(snap.lists, 'priority'), 'Medium'))),
    field('Team', h('select', { name: 'team' }, options(listValues(snap.lists, 'team'), 'Technical'))),
    field('Assign to', h('select', { name: 'assignee_id' }, options(staff.map((p) => p.id), '', 'Nobody yet', Object.fromEntries(staff.map((p) => [p.id, p.name]))))),
    field('Follow up by', h('input', { name: 'due', type: 'date', required: true, value: addDays(ctx.day, 1) })),
    field('First contact by', h('select', { name: 'channel' }, options(listValues(snap.lists, 'channel'), 'Call'))),
    field('Details', h('textarea', { name: 'description', required: true, maxlength: 6000, rows: 4, placeholder: 'What happened, what is affected, what the customer needs' }), undefined, true),
    h('div', { class: 'row wide' }, h('button', { class: 'primary', type: 'submit' }, 'Create ticket'), h('button', { type: 'button', class: 'ghost', on: { click: () => dlg.close() } }, 'Cancel')));
  dlg.append(h('header', { class: 'sheet-head' }, h('h2', { id: 'new-h' }, 'New ticket'), closeButton(dlg)), form);
  dlg.showModal();
}

function legacyPanel(t: Ticket) {
  const l = t.legacy_source;
  if (!l) return null;
  const src = (l.ticket ?? {}) as Record<string, string>;
  return h('details', { class: 'legacy' },
    h('summary', null, `Imported from the original workbook (${src['Service Request No.'] || t.number})`),
    h('dl', { class: 'facts' },
      h('dt', null, 'Original created / SLA target'), h('dd', null, `${src['Created Date/Time'] || 'Not recorded'} / ${src['SLA Target Date/Time'] || 'Not recorded'}`),
      h('dt', null, 'Invoice'), h('dd', null, src['Invoice No.'] || 'Not recorded'),
      h('dt', null, 'Original contact'), h('dd', null, src['Phone/Email'] || 'Not recorded'),
      h('dt', null, 'Original notes'), h('dd', null, src['Internal Notes'] || 'None')),
    l.issues?.length ? h('div', null, h('h4', null, 'Source details to review'), h('ul', null, l.issues.map((i) => h('li', null, i)))) : null,
    h('pre', { class: 'raw' }, JSON.stringify({ ticket: src, activities: l.activities }, null, 2)));
}

export function openTicketDialog(first: Ctx, id: string) {
  const dlg = sheet('tk-h');
  let dirty = false;
  let ctx = first;
  /** Own saves: clear the edited flag first so the refresh redraws instead of warning. */
  const saved = async (message: string) => { dirty = false; ctx.toast(message); await ctx.refresh(); };

  function draw() {
    const { snap } = ctx;
    const t = snap.tickets.find((x) => x.id === id);
    if (!t) { dlg.close(); ctx.toast('That ticket is no longer available.'); return; }
    dirty = false;
    const me = snap.me;
    const edit = canEdit(me, t);
    const managing = isManaging(me.role);
    const events = snap.events.filter((e) => e.ticket_id === id);
    const used = snap.materials.filter((m) => m.ticket_id === id);
    const staff = snap.profiles.filter((p) => p.active);
    const assigneeOptions = [...staff.map((p) => p.id)];
    const labels = Object.fromEntries(staff.map((p) => [p.id, p.name]));
    if (t.assignee_id && !assigneeOptions.includes(t.assignee_id)) { assigneeOptions.push(t.assignee_id); labels[t.assignee_id] = assigneeName(t, snap.profiles) + ' (inactive)'; }
    const legacySel = t.legacy_assignee ? '__legacy' : t.assignee_id ?? '';
    if (t.legacy_assignee) { assigneeOptions.unshift('__legacy'); labels.__legacy = `${t.legacy_assignee} (no account)`; }

    const markDirty = () => { dirty = true; };
    const update: HTMLFormElement = h('form', { class: 'stack', on: { input: markDirty, submit: (e: Event) => {
      e.preventDefault();
      const f = formValues(update);
      void ctx.run(update, async () => {
        const next = { status: f.status, resolution: (f.resolution ?? '').trim(), satisfaction: f.satisfaction, assignee_id: managing && f.assignee_id !== '__legacy' ? f.assignee_id || null : t.assignee_id, legacy_assignee: managing && f.assignee_id !== '__legacy' ? null : t.legacy_assignee };
        const problem = checkTicketState(next);
        if (problem) throw new Error(problem);
        const changes: TicketChanges = {};
        if (f.status !== t.status) changes.status = f.status;
        if ((f.due || null) !== t.due) changes.due = f.due;
        if (next.resolution !== t.resolution) changes.resolution = next.resolution;
        if (f.satisfaction !== t.satisfaction) changes.satisfaction = f.satisfaction;
        if (managing) {
          if (f.priority !== t.priority) changes.priority = f.priority;
          if (f.assignee_id !== '__legacy' && (f.assignee_id || null) !== t.assignee_id) changes.assignee_id = f.assignee_id;
        }
        if (!Object.keys(changes).length) throw new Error('Nothing has changed.');
        await ctx.backend.updateTicket(t.id, t.version, changes);
        await saved('Ticket saved.');
      });
    } } },
      h('h3', null, 'Status and ownership'),
      field('Status', h('select', { name: 'status', disabled: !edit }, options(statusChoices(listValues(snap.lists, 'status'), me.role, t.status), t.status))),
      field('Assigned to', h('select', { name: 'assignee_id', disabled: !managing }, options(assigneeOptions, legacySel, 'Nobody', labels))),
      field('Priority', h('select', { name: 'priority', disabled: !managing }, options(listValues(snap.lists, 'priority'), t.priority))),
      field('Follow up by', h('input', { name: 'due', type: 'date', value: t.due ?? '', required: !(t.legacy_source && !t.due), disabled: !edit })),
      field('Resolution summary', h('textarea', { name: 'resolution', rows: 3, maxlength: 6000, disabled: !edit }, t.resolution), 'Needed before resolving or closing.'),
      field('Customer feedback', h('select', { name: 'satisfaction', disabled: !edit }, options(listValues(snap.lists, 'satisfaction'), t.satisfaction)), 'Closing needs feedback, or No Response.'),
      edit ? h('button', { class: 'primary', type: 'submit' }, 'Save changes') : h('p', { class: 'muted' }, 'Only the assigned technician and managers can change this ticket.'));

    const note: HTMLFormElement = h('form', { class: 'stack', on: { input: markDirty, submit: (e: Event) => {
      e.preventDefault();
      const f = formValues(note);
      void ctx.run(note, async () => {
        await ctx.backend.addNote(t.id, f.type, f.activity, f.completion, f.note);
        await saved('Note added.');
      });
    } } },
      h('h3', null, 'Add a note'),
      h('div', { class: 'three' },
        field('How', h('select', { name: 'type' }, options(listValues(snap.lists, 'update_type'), 'Internal Follow-up'))),
        field('Work', h('select', { name: 'activity' }, options(listValues(snap.lists, 'activity'), 'Troubleshooting'))),
        field('Progress', h('select', { name: 'completion' }, options(listValues(snap.lists, 'completion'), 'In Progress')))),
      field('What was done and what happens next', h('textarea', { name: 'note', rows: 3, required: true, maxlength: 6000 })),
      h('button', { type: 'submit' }, 'Add note'));

    const material: HTMLFormElement = h('form', { class: 'material-form', on: { input: markDirty, submit: (e: Event) => {
      e.preventDefault();
      const f = formValues(material);
      void ctx.run(material, async () => {
        await ctx.backend.addMaterial(t.id, f.material, Number(f.qty));
        await saved('Material recorded.');
      });
    } } },
      field('Material', h('select', { name: 'material' }, options(snap.catalogue.map((m) => m.name), '', undefined,
        Object.fromEntries(snap.catalogue.map((m) => [m.name, `${m.name} (${m.unit})`]))))),
      field('Quantity', h('input', { name: 'qty', type: 'number', min: 0.01, max: 100000, step: 0.01, value: 1, required: true })),
      h('button', { type: 'submit' }, 'Record'));

    // Stock IDs: records the material and takes the stock out, once (migration 018).
    const stockForm: HTMLFormElement | null = snap.stock ? h('form', { class: 'material-form', on: { input: markDirty, submit: (e: Event) => {
      e.preventDefault();
      const f = formValues(stockForm!);
      void ctx.run(stockForm!, async () => {
        const n = await ctx.backend.stock.useOnTicket(t.id, f.codes, f.qty ? Number(f.qty) : null);
        await saved(n === 1 ? 'Stock recorded and taken out of the store.' : `${n} stock IDs recorded and taken out of the store.`);
      });
    } } },
      field('Stock IDs', h('input', { name: 'codes', required: true, placeholder: 'UG000012, UG000013', autocomplete: 'off' }), 'From the label on the item. Several: separate with commas.'),
      field('Quantity', h('input', { name: 'qty', type: 'number', min: 0.01, step: 0.01, placeholder: 'Batch only' })),
      h('button', { type: 'submit' }, 'Use from stock')) : null;

    clear(dlg,
      h('header', { class: 'sheet-head' },
        h('div', null,
          h('p', { class: 'num' }, t.number),
          h('h2', { id: 'tk-h' }, t.title),
          h('div', { class: 'tags' }, statusBadge(t.status), priorityTag(t.priority), h('span', { class: 'muted' }, `Follow up ${formatDate(t.due)}`))),
        closeButton(dlg)),
      h('p', { class: 'banner stale', hidden: true, role: 'status' }, 'A colleague changed this ticket. ',
        h('button', { class: 'link', type: 'button', on: { click: () => draw() } }, 'Show the latest version')),
      h('div', { class: 'sheet-body' },
        h('div', { class: 'sheet-main' },
          h('dl', { class: 'facts' },
            h('dt', null, 'Customer'), h('dd', null, t.customer, t.phone ? h('span', { class: 'sub' }, t.phone) : null),
            h('dt', null, 'Site'), h('dd', null, t.location),
            h('dt', null, 'Service'), h('dd', null, `${t.category}, ${t.team} team`),
            h('dt', null, 'First contact'), h('dd', null, t.channel),
            h('dt', null, 'Assigned to'), h('dd', null, assigneeName(t, snap.profiles) || 'Nobody yet'),
            h('dt', null, 'Opened'), h('dd', null, t.created_at ? formatDate(t.created_at) : 'Unknown (imported)')),
          h('p', { class: 'description' }, t.description),
          legacyPanel(t),
          h('h3', null, 'History'),
          timeline(events)),
        h('div', { class: 'sheet-side' },
          update,
          edit ? note : null,
          h('section', null,
            h('h3', null, 'Materials used'),
            used.length ? h('ul', { class: 'materials' }, used.map((m) => h('li', null, m.material,
              m.lot_id ? h('span', { class: 'sub' }, snap.stock?.lots.find((l) => l.id === m.lot_id)?.code ?? 'From stock') : null,
              h('strong', null, `${m.qty} ${m.unit}`)))) : h('p', { class: 'empty' }, 'None recorded.'),
            edit && stockForm ? h('details', { class: 'stock-use' }, h('summary', null, 'Use items from stock'), stockForm) : null,
            edit ? (stockForm ? h('details', null, h('summary', null, 'Record without a stock ID'), material) : material) : null))));
  }

  // The app fires desk:data with fresh data after every reload (own saves and colleagues' changes).
  const onData = (e: Event) => {
    if (!dlg.isConnected) return;
    const latest = (e as CustomEvent<Ctx>).detail;
    const sig = (c: Ctx) => {
      const t = c.snap.tickets.find((x) => x.id === id);
      return `${t?.version}|${c.snap.events.filter((ev) => ev.ticket_id === id).length}|${c.snap.materials.filter((m) => m.ticket_id === id).length}`;
    };
    const changed = sig(latest) !== sig(ctx);
    ctx = latest;
    if (!changed) return;
    if (dirty) (dlg.querySelector('.stale') as HTMLElement).hidden = false;
    else draw();
  };
  document.addEventListener('desk:data', onData);
  dlg.addEventListener('close', () => document.removeEventListener('desk:data', onData));
  draw();
  dlg.showModal();
}
