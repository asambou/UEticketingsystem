import { h, field, options, formValues } from '../dom';
import { listValues } from '../domain';
import { STAGES, emptyFilter, fullExport, initials, isFinished, isOverdue, stageOf, ticketsCsv, today } from '../domain';
import type { Ctx } from '../app';

export function workloadPage(ctx: Ctx) {
  const { snap, day } = ctx;
  const open = snap.tickets.filter((t) => !isFinished(t));
  const people = [
    ...snap.profiles.filter((p) => p.active).map((p) => ({ key: p.id, name: p.name, note: p.role, rows: open.filter((t) => t.assignee_id === p.id), legacy: false })),
    ...[...new Set(open.map((t) => t.legacy_assignee).filter((n): n is string => !!n))].map((n) => ({ key: 'legacy:' + n, name: n, note: 'Historical name, no account', rows: open.filter((t) => t.legacy_assignee === n), legacy: true })),
  ].sort((a, b) => b.rows.length - a.rows.length || a.name.localeCompare(b.name));
  const most = Math.max(1, ...people.map((p) => p.rows.length));
  const unassigned = open.filter((t) => !t.assignee_id && !t.legacy_assignee).length;
  return h('div', null,
    h('p', { class: 'panel-note' }, `${unassigned} open ${unassigned === 1 ? 'ticket has' : 'tickets have'} nobody assigned.`),
    h('ul', { class: 'workload' }, people.map((p) => {
      const late = p.rows.filter((t) => isOverdue(t, day)).length;
      return h('li', { class: p.legacy ? 'legacy' : '' },
        h('span', { class: 'avatar', 'aria-hidden': 'true' }, initials(p.name)),
        h('div', { class: 'who-text' }, h('strong', null, p.name), h('span', { class: 'sub' }, p.note)),
        h('div', { class: 'load' },
          h('div', { class: 'load-bar', 'aria-hidden': 'true' }, h('span', { style: `width:${(p.rows.length / most) * 100}%` })),
          h('span', null, `${p.rows.length} open`, late ? h('span', { class: 'late-tag' }, `${late} overdue`) : null)),
        h('button', { class: 'link', type: 'button', disabled: !p.rows.length, on: { click: () => { Object.assign(ctx.filter, emptyFilter(), { assignee: p.key }); ctx.go('tickets'); } } }, 'Show'));
    })));
}

export function cataloguePage(ctx: Ctx) {
  const body = h('tbody');
  const draw = (q: string) => body.replaceChildren(...ctx.snap.catalogue
    .filter((m) => m.name.toLowerCase().includes(q.toLowerCase()))
    .map((m) => h('tr', null, h('td', null, m.name), h('td', null, m.unit))));
  draw('');
  return h('div', { class: 'panel' },
    h('form', { class: 'filters', role: 'search', on: { submit: (e: Event) => e.preventDefault() } },
      field('Find a material', h('input', { type: 'search', on: { input: (e: Event) => draw((e.target as HTMLInputElement).value) } }))),
    h('p', { class: 'panel-note' }, `${ctx.snap.catalogue.length} standard items. Record usage from a ticket; add a new item with Add material.`),
    h('div', { class: 'table-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Material'), h('th', { scope: 'col' }, 'Unit'))), body)));
}

const LIST_NAMES: Record<string, string> = {
  status: 'Statuses', priority: 'Priorities', category: 'Service categories', team: 'Teams', channel: 'First contact',
  update_type: 'Update types', activity: 'Activities', completion: 'Progress', satisfaction: 'Customer feedback', unit: 'Units', yes_no: 'Yes / No',
};

export function listsPage(ctx: Ctx) {
  const { snap } = ctx;
  return h('div', null,
    h('div', { class: 'lists' }, Object.entries(snap.lists).map(([key, vals]) =>
      h('section', { class: 'panel' },
        h('h2', null, LIST_NAMES[key] ?? key),
        h('ul', null, vals.map((v) => h('li', null, v.value, v.selectable ? null : h('span', { class: 'sub' }, ' (imported tickets only)'))))))));
}

function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportsPage(ctx: Ctx) {
  const { snap } = ctx;
  const byCategory = [...new Set(snap.tickets.map((t) => t.category))]
    .map((c) => [c, snap.tickets.filter((t) => t.category === c).length] as const).sort((a, b) => b[1] - a[1]);
  const most = Math.max(1, ...byCategory.map((c) => c[1]));
  const byStage = STAGES.map((s) => [s.label, snap.tickets.filter((t) => stageOf(t.status) === s.key).length] as const);
  return h('div', { class: 'two-col' },
    h('section', { class: 'panel' },
      h('h2', null, 'Tickets by service category'),
      byCategory.length ? h('ul', { class: 'bars' }, byCategory.map(([c, n]) =>
        h('li', null, h('span', null, c), h('span', { class: 'bar', 'aria-hidden': 'true' }, h('span', { style: `width:${(n / most) * 100}%` })), h('strong', null, String(n))))) : h('p', { class: 'empty' }, 'No tickets yet.'),
      h('h2', null, 'Tickets by stage'),
      h('ul', { class: 'plain' }, byStage.map(([l, n]) => h('li', null, `${l}: `, h('strong', null, String(n)))))),
    h('section', { class: 'panel' },
      h('h2', null, 'Export'),
      h('p', null, 'Exports contain customer details. Keep them with the company’s protected files.'),
      h('div', { class: 'row' },
        h('button', { type: 'button', on: { click: () => download(`service-desk-tickets-${today()}.csv`, ticketsCsv(snap.tickets, snap.profiles), 'text/csv;charset=utf-8') } }, 'Download tickets (CSV)'),
        h('button', { type: 'button', on: { click: () => download(`service-desk-full-${today()}.json`, JSON.stringify(fullExport(snap.tickets, snap.events, snap.materials, snap.profiles), null, 2), 'application/json') } }, 'Download everything (JSON)')),
      h('p', { class: 'small' }, 'The CSV is for spreadsheets and has one row per ticket. The JSON file also holds every history entry and material record.'),
      ctx.demo ? h('div', null,
        h('h2', null, 'Demo data'),
        h('p', null, 'Put the fictional tickets back the way they started. This removes your demo changes.'),
        h('button', { type: 'button', class: 'ghost', on: { click: () => { if (confirm('Reset the demo tickets?')) { ctx.demo!.reset(); ctx.toast('Demo reset.'); } } } }, 'Reset demo')) : null));
}

export function openAddMaterialDialog(ctx: Ctx) {
  const dlg = h('dialog', { class: 'small-dialog', 'aria-labelledby': 'mat-h' });
  dlg.addEventListener('close', () => dlg.remove());
  const form: HTMLFormElement = h('form', { on: { submit: (e: Event) => {
    e.preventDefault();
    const f = formValues(form);
    void ctx.run(form, async () => {
      await ctx.backend.addCatalogueItem(f.name, f.unit);
      dlg.close();
      ctx.toast(`${f.name.trim()} added to the materials list.`);
      await ctx.refresh();
    });
  } } },
    h('h2', { id: 'mat-h' }, 'Add material'),
    h('p', null, 'New items appear in the list straight away and can be recorded on tickets and added to invoices.'),
    field('Material name', h('input', { name: 'name', required: true, minlength: 2, maxlength: 120, placeholder: 'For example: Lithium battery 15kWh' })),
    field('Unit', h('select', { name: 'unit', required: true }, options(listValues(ctx.snap.lists, 'unit'), 'Unit'))),
    h('div', { class: 'row' }, h('button', { class: 'primary', type: 'submit' }, 'Add material'), h('button', { class: 'ghost', type: 'button', on: { click: () => dlg.close() } }, 'Cancel')));
  dlg.append(form);
  document.body.append(dlg);
  dlg.showModal();
}
