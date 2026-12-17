// Groups (migration 012): what each group can use, who is in which group,
// and who approves invoices. Owners only.
import { h, clear, options } from '../dom';
import { roleLabel } from '../domain';
import type { Ctx } from '../app';
import { AREAS, type AccessOverview, type Area, type InvoiceLevel } from '../types';

const LEVELS: Record<InvoiceLevel, string> = { none: 'No access', read: 'Read', write: 'Read and write' };

export function groupsPage(ctx: Ctx) {
  const body = h('div', null, h('p', { class: 'muted' }, 'Loading groups...'));
  const load = async () => {
    try {
      const o = await ctx.backend.access.overview();
      clear(body, rightsPanel(ctx, o, load), membersPanel(ctx, o, load), newGroupPanel(ctx, load));
    } catch (e) { clear(body, h('p', { class: 'form-error', role: 'alert' }, (e as Error).message)); }
  };
  void load();
  return h('div', null,
    h('p', { class: 'panel-note' }, 'Each group gives no access, read, or read and write in each area. Someone in several groups gets the highest. Owners always have full access. Ticket rights follow the role: office roles run tickets, technicians update the tickets assigned to them.'),
    body);
}

function rightsPanel(ctx: Ctx, o: AccessOverview, reload: () => Promise<void>) {
  const panel: HTMLElement = h('section', { class: 'panel' },
    h('h2', null, 'What each group can use'),
    h('div', { class: 'table-wrap' }, h('table', { class: 'tickets matrix' },
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Group'), AREAS.map((a) => h('th', { scope: 'col' }, a.label)))),
      h('tbody', null, o.groups.map((g) => h('tr', null,
        h('th', { scope: 'row' }, g.label, h('span', { class: 'sub' }, ((n) => `${n} ${n === 1 ? 'person' : 'people'}`)(o.people.filter((p) => p.groups.includes(g.key)).length))),
        AREAS.map((a) => h('td', null, h('select', {
          'aria-label': `${a.label} for ${g.label}`,
          on: { change: (e: Event) => void ctx.run(panel, async () => {
            await ctx.backend.access.setRight(g.key, a.key as Area, (e.target as HTMLSelectElement).value as InvoiceLevel);
            ctx.toast(`${g.label}: ${a.label} set to ${LEVELS[(e.target as HTMLSelectElement).value as InvoiceLevel].toLowerCase()}.`);
            await reload(); await ctx.refresh();
          }) },
        }, options(Object.keys(LEVELS), g.rights[a.key] ?? 'none', undefined, LEVELS))))))))));
  return panel;
}

function membersPanel(ctx: Ctx, o: AccessOverview, reload: () => Promise<void>) {
  const panel: HTMLElement = h('section', { class: 'panel' },
    h('h2', null, 'Who is in each group'),
    h('p', { class: 'small' }, 'Tick the groups each person belongs to. Approvers check and stamp invoices; they need invoice access through a group, and nobody approves a document they prepared.'),
    h('div', { class: 'table-wrap' }, h('table', { class: 'tickets matrix' },
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Staff member'), o.groups.map((g) => h('th', { scope: 'col' }, g.label)),
        h('th', { scope: 'col' }, 'Invoice approver'))),
      h('tbody', null, o.people.map((p) => h('tr', null,
        h('th', { scope: 'row' }, h('strong', null, p.name), h('span', { class: 'sub' }, roleLabel(p.role) + (p.owner ? ', owner' : ''))),
        o.groups.map((g) => h('td', { class: 'c' }, h('input', {
          type: 'checkbox', checked: p.groups.includes(g.key), 'aria-label': `${p.name} in ${g.label}`,
          on: { change: (e: Event) => void ctx.run(panel, async () => {
            const on = (e.target as HTMLInputElement).checked;
            await ctx.backend.access.setMember(g.key, p.id, on);
            ctx.toast(on ? `${p.name} added to ${g.label}.` : `${p.name} removed from ${g.label}.`);
            await reload(); await ctx.refresh();
          }) },
        }))),
        h('td', { class: 'c' }, p.owner ? 'Owner' : h('input', {
          type: 'checkbox', checked: p.approver, disabled: !p.approver && p.invoicing === 'none',
          'aria-label': `${p.name} approves invoices`,
          title: p.invoicing === 'none' ? 'Give invoice access through a group first' : '',
          on: { change: (e: Event) => void ctx.run(panel, async () => {
            const on = (e.target as HTMLInputElement).checked;
            await ctx.backend.access.setApprover(p.id, on);
            ctx.toast(on ? `${p.name} can now approve invoices.` : `${p.name} no longer approves invoices.`);
            await reload(); await ctx.refresh();
          }) },
        }))))))));
  return panel;
}

function newGroupPanel(ctx: Ctx, reload: () => Promise<void>) {
  const input = h('input', { name: 'label', maxlength: 60, required: true, placeholder: 'For example: Field supervisors' });
  const form: HTMLFormElement = h('form', { class: 'panel row new-group', on: { submit: (e: Event) => {
    e.preventDefault();
    void ctx.run(form, async () => {
      await ctx.backend.access.createGroup(input.value);
      ctx.toast(`Group ${input.value.trim()} added with no access. Set what it can use above.`);
      await reload();
    });
  } } },
    h('label', { class: 'field' }, h('span', null, 'New group'), input),
    h('button', { class: 'primary', type: 'submit' }, 'Add group'));
  return form;
}
