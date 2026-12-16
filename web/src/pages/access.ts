import { h, append, clear, field, options, formValues } from '../dom';
import { formatDateTime, roleLabel } from '../domain';
import type { Ctx } from '../app';
import type { Member, QueueEntry, Release, Role } from '../types';


function modal(title: string, ...body: Node[]) {
  const dlg = h('dialog', { class: 'small-dialog', 'aria-label': title });
  dlg.append(h('header', { class: 'sheet-head' }, h('h2', null, title), h('button', { class: 'close', type: 'button', 'aria-label': 'Close', on: { click: () => dlg.close() } }, '×')), ...body);
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

export function accessPage(ctx: Ctx) {
  // Roles come from the staff_roles table, in its order.
  const ROLES: Role[] = ctx.snap.roles.map((r) => r.key);
  const ROLE_LABELS: Record<string, string> = Object.fromEntries(ctx.snap.roles.map((r) => [r.key, roleLabel(r.key)]));
  const admin = ctx.backend.admin;
  if (!admin) return h('section', { class: 'panel' }, h('h2', null, 'Not available in the demo'),
    h('p', null, 'In the staff workspace, administrators invite colleagues by email, choose their role and switch access off when someone leaves.'));

  const queueBox = h('section', { class: 'panel', 'aria-labelledby': 'q-h' }, h('h2', { id: 'q-h' }, 'Invitations waiting for approval'), h('p', null, 'Loading…'));
  const membersBox = h('section', { class: 'panel', 'aria-labelledby': 'm-h' }, h('h2', { id: 'm-h' }, 'People with access'), h('p', null, 'Loading…'));

  async function loadMembers() {
    const members = await admin!.members();
    clear(membersBox, h('h2', { id: 'm-h' }, 'People with access'),
      h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, ['Person', 'Role', 'Access', 'Last sign-in', ''].map((c) => h('th', { scope: 'col' }, c)))),
        h('tbody', null, members.map((m) => memberRow(m))))));
  }

  function memberRow(m: Member) {
    const role = h('select', { 'aria-label': `Role for ${m.name}` }, options(ROLES, m.role, undefined, ROLE_LABELS));
    const row = h('tr', { class: m.active ? '' : 'inactive' },
      h('td', null, h('strong', null, m.name), h('span', { class: 'sub' }, m.email)),
      h('td', null, role),
      h('td', null, m.active ? 'Active' : 'Switched off'),
      h('td', null, m.last_sign_in_at ? formatDateTime(m.last_sign_in_at) : 'Never'),
      h('td', { class: 'actions' }));
    const actions = row.lastElementChild as HTMLElement;
    const change = (r: Role, active: boolean, verb: string) => void ctx.run(actions, async () => {
      if (!confirm(`${verb} for ${m.name}?`)) return;
      await admin!.updateMember(m.id, r, active);
      ctx.toast(`${m.name}: ${verb.toLowerCase()} done.`);
      await loadMembers();
    });
    append(actions, [
      h('button', { type: 'button', on: { click: () => change(role.value as Role, m.active, `Save role ${ROLE_LABELS[role.value]}`) } }, 'Save role'),
      h('button', { type: 'button', class: m.active ? 'danger' : '', on: { click: () => change(m.role, !m.active, m.active ? 'Switch off access' : 'Switch access back on') } }, m.active ? 'Switch off' : 'Switch on'),
      m.active ? h('button', { type: 'button', class: 'ghost', on: { click: () => setupLink(m) } }, 'Setup link') : null,
      m.active ? h('button', { type: 'button', class: 'ghost', on: { click: () => setPassword(m) } }, 'Set password') : null]);
    return row;
  }

  function setupLink(m: Member) {
    if (!confirm(`Create a private password-setup link for ${m.name} (${m.email})? No email is sent.`)) return;
    void ctx.run(membersBox, async () => {
      const r = await admin!.setupLink(m.id);
      const box = h('textarea', { rows: 5, readonly: true, on: { focus: (e: Event) => (e.target as HTMLTextAreaElement).select() } });
      box.value = r.link;
      const dlg = modal('Private setup link',
        h('p', null, `For ${r.email} only. Anyone with this link can set the password, so send it directly to them. It expires; make a new one if it stops working.`),
        field('Link', box));
      dlg.addEventListener('close', () => (box.value = ''));
      box.focus();
    });
  }

  function setPassword(m: Member) {
    const form: HTMLFormElement = h('form', { class: 'stack', on: { submit: (e: Event) => {
      e.preventDefault();
      const f = formValues(form);
      void ctx.run(form, async () => {
        if (f.pw !== f.pw2) throw new Error('The two passwords do not match.');
        if (!confirm(`Set a new password for ${m.name}?`)) return;
        try { ctx.toast(await admin!.setMemberPassword(m.id, f.pw)); dlg.close(); } finally { form.reset(); }
      });
    } } },
      h('p', null, `Account: ${m.name}, ${m.email}. Share the password privately. It does not expire and is not shown again.`),
      field('New password', h('input', { name: 'pw', type: 'password', autocomplete: 'new-password', minlength: 16, maxlength: 128, required: true }), '16 to 128 characters.'),
      field('Repeat password', h('input', { name: 'pw2', type: 'password', autocomplete: 'new-password', minlength: 16, maxlength: 128, required: true })),
      h('button', { class: 'primary', type: 'submit' }, 'Save password'));
    const dlg = modal('Set a password', form);
    dlg.addEventListener('close', () => form.reset());
  }

  async function loadQueue() {
    const [{ queue, release }, members] = await Promise.all([admin!.queue(), admin!.members()]);
    drawQueue(queue, release, members);
  }

  function drawQueue(queue: QueueEntry[], release: Release, members: Member[]) {
    const rows = queue.map((q) => ({
      q,
      include: h('input', { type: 'checkbox', checked: q.included, disabled: q.status === 'sent', 'aria-label': `Include ${q.name}` }),
      role: h('select', { disabled: q.status === 'sent', 'aria-label': `Role for ${q.name}` }, options(ROLES, q.role, undefined, ROLE_LABELS)),
    }));
    const reference = h('input', { value: release.approval_reference, placeholder: 'Approver, date and reference' });
    const confirmBox = h('input', { type: 'checkbox' });
    const status = h('p', { role: 'status' });
    const pending = () => rows.filter((r) => r.q.status === 'pending');
    const unsaved = () => pending().some((r) => r.include.checked !== r.q.included || r.role.value !== r.q.role);
    clear(queueBox,
      h('h2', { id: 'q-h' }, 'Invitations waiting for approval'),
      h('p', { class: release.approved ? 'banner ok' : 'banner hold' }, release.approved ? 'Operations approval recorded. Ready to send.' : 'On hold until Operations approves.'),
      h('p', { class: 'panel-note' }, 'Nobody here can sign in yet. Check every name and role; any change puts the whole batch back on hold.'),
      queue.length ? h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, ['Include', 'Person', 'Role', 'Status', ''].map((c) => h('th', { scope: 'col' }, c)))),
        h('tbody', null, rows.map(({ q, include, role }) => {
          const cell = h('td');
          if (q.status === 'pending') cell.append(h('button', { type: 'button', on: { click: () => void ctx.run(queueBox, async () => {
            await admin!.stage(q.email, q.name, role.value as Role, q.notes, include.checked);
            ctx.toast('Saved. The batch is on hold.');
            await loadQueue();
          }) } }, 'Save'));
          return h('tr', null, h('td', null, include), h('td', null, h('strong', null, q.name), h('span', { class: 'sub' }, q.email)), h('td', null, role),
            h('td', null, q.status === 'sent' ? 'Sent' : q.included ? 'Waiting' : 'Left out'), cell);
        })))) : h('p', { class: 'empty' }, 'No invitations prepared.'),
      field('Operations approval reference', reference, undefined, true),
      h('label', { class: 'check' }, confirmBox, 'Operations has approved these names and roles.'),
      h('div', { class: 'row' },
        h('button', { class: 'primary', type: 'button', on: { click: () => void ctx.run(queueBox, async () => {
          if (!confirmBox.checked) throw new Error('Confirm Operations approval first.');
          const ref = reference.value.trim();
          if (ref.length < 5) throw new Error('Enter the Operations approval reference.');
          if (unsaved()) throw new Error('Save your changes to the list before sending.');
          const send = pending().filter((r) => r.q.included).map((r) => r.q);
          if (!send.length) throw new Error('No included invitations to send.');
          if (!confirm(`Approval: ${ref}\nSend ${send.length} invitations and give these people access now?`)) return;
          await admin!.setRelease(true, ref);
          let done = 0;
          try {
            for (const q of send) {
              status.textContent = `Sending to ${q.name} (${done + 1} of ${send.length})…`;
              if (members.some((m) => m.email.toLowerCase() === q.email)) await admin!.markSent(q.email);
              else await admin!.invite(q.email, q.name, q.role);
              done++;
            }
            ctx.toast(`${done} invitations sent.`);
          } finally {
            // Always put the batch back on hold, even if a send failed part-way.
            await admin!.setRelease(false, ref);
            await loadQueue(); await loadMembers();
          }
        }) } }, 'Record approval and send'),
        h('button', { type: 'button', class: 'ghost', on: { click: () => void ctx.run(queueBox, async () => { await admin!.setRelease(false, ''); await loadQueue(); }) } }, 'Keep on hold')),
      status);
  }

  const prepare: HTMLFormElement = h('form', { class: 'grid-form', on: { submit: (e: Event) => {
    e.preventDefault();
    const f = formValues(prepare);
    void ctx.run(prepare, async () => {
      await admin.stage(f.email.trim(), f.name.trim(), f.role as Role, 'Added by administrator', true);
      prepare.reset();
      ctx.toast('Saved on hold. Nothing is sent and no access is given yet.');
      await loadQueue();
    });
  } } },
    field('Full name', h('input', { name: 'name', required: true, maxlength: 120 })),
    field('Work email', h('input', { name: 'email', type: 'email', required: true, maxlength: 254 })),
    field('Role', h('select', { name: 'role' }, options(ROLES, 'technician', undefined, ROLE_LABELS)),
      'Administrators, managers, operations officers and sales run tickets. Sales executives and finance can view them. Technicians update their own. Only administrators manage access.'),
    h('div', { class: 'row wide' }, h('button', { class: 'primary', type: 'submit' }, 'Add to invitations')));

  void ctx.run(queueBox, loadQueue);
  void ctx.run(membersBox, loadMembers);
  return h('div', { class: 'access' },
    queueBox,
    h('section', { class: 'panel', 'aria-labelledby': 'p-h' }, h('h2', { id: 'p-h' }, 'Invite someone'),
      h('p', { class: 'panel-note' }, 'Only colleagues who should use the service desk. They join the list above and wait for Operations approval.'), prepare),
    membersBox,
    h('p', { class: 'small' }, 'Switching someone off blocks them at their next action. Anything they already exported or printed cannot be recalled.'));
}
