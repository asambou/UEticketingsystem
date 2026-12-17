import { h, clear, field, formValues } from './dom';
import type { Backend } from './backend/backend';
import { ConflictError, NotMemberError } from './backend/backend';
import { configureRoles, emptyFilter, initials, isFinished, isManaging, roleLabel, today, type Filter, isManager } from './domain';
import type { Profile, Snapshot } from './types';
import { PAGES, type PageKey } from './pages/registry';
import { openTicketDialog, openNewTicketDialog } from './pages/ticket-dialog';
import { waitingFor } from './invoicing';
import { openAddMaterialDialog } from './pages/reference-pages';

/** Pages where staff start tickets; other pages have their own main action. */
const TICKET_PAGES: PageKey[] = ['overview', 'tickets', 'tech', 'manager'];
import markUrl from './assets/unique-group-mark.png';
import logoUrl from './assets/unique-group-logo.png';

export interface DemoControls { reset(): void; switchUser(id: string): void; users(): Profile[] }

export interface Ctx {
  backend: Backend;
  snap: Snapshot;
  filter: Filter;
  day: string;
  /** Ticket chosen on the Tech, Manager and Report pages, by page. */
  chosen: Record<string, string>;
  demo: DemoControls | null;
  go(route: PageKey): void;
  render(): void;
  refresh(): Promise<void>;
  openTicket(id: string): void;
  toast(message: string): void;
  /** Runs a save: disables the form's buttons, shows any error inside the form. */
  run(form: HTMLElement, task: () => Promise<void>): Promise<boolean>;
}

type AreaKey = 'desk' | 'invoicing' | 'sales' | 'stock' | 'reports' | 'admin';
const AREA_NAV: { key: AreaKey; label: string }[] = [
  { key: 'desk', label: 'Service desk' },
  { key: 'invoicing', label: 'Invoicing' },
  { key: 'sales', label: 'Sales' },
  { key: 'stock', label: 'Stock' },
  { key: 'reports', label: 'Reports' },
  { key: 'admin', label: 'Admin' },
];

/** Pages, grouped into the areas of the left panel; an area's pages show as tabs. */
const NAV: { key: PageKey; label: string; area: AreaKey; when?: (me: Profile, snap: Snapshot) => boolean }[] = [
  { key: 'overview', label: 'Overview', area: 'desk' },
  { key: 'tickets', label: 'Tickets', area: 'desk' },
  { key: 'tech', label: 'Site work', area: 'desk', when: (me) => isManaging(me.role) || me.role === 'technician' },
  { key: 'manager', label: 'Customer updates', area: 'desk', when: (me) => isManaging(me.role) },
  { key: 'report', label: 'Ticket report', area: 'desk' },
  { key: 'workload', label: 'Team workload', area: 'desk' },
  { key: 'catalogue', label: 'Materials', area: 'desk' },
  { key: 'lists', label: 'Lists', area: 'desk' },
  { key: 'invoices', label: 'Invoices', area: 'invoicing', when: (_me, s) => !!s.invoicing },
  { key: 'approvals', label: 'Approvals', area: 'invoicing', when: (_me, s) => !!s.invoicing?.rights.approver },
  { key: 'invoice-settings', label: 'Settings', area: 'invoicing', when: (_me, s) => !!s.invoicing?.rights.owner },
  { key: 'deals', label: 'Deal calculator', area: 'sales', when: (_me, s) => !!s.deals },
  { key: 'weekly', label: 'Weekly report', area: 'sales', when: (_me, s) => !!s.sales },
  { key: 'registers', label: 'Contracts and debts', area: 'sales', when: (_me, s) => !!s.sales },
  { key: 'stock', label: 'Stock levels', area: 'stock', when: (_me, s) => !!s.stock },
  { key: 'stock-ids', label: 'Stock IDs', area: 'stock', when: (_me, s) => !!s.stock },
  { key: 'stock-setup', label: 'Stores and products', area: 'stock', when: (_me, s) => !!s.stock },
  { key: 'exports', label: 'Reports and export', area: 'reports', when: (me) => isManager(me.role) },
  { key: 'access', label: 'Team access', area: 'admin', when: (me) => me.role === 'admin' },
  { key: 'groups', label: 'Groups', area: 'admin', when: (_me, s) => s.rights.owner },
];

// The tab last opened in each area, so going back to an area returns there.
const LAST_TABS = 'ug-last-tabs';
function lastTabs(): Partial<Record<AreaKey, PageKey>> {
  try { return JSON.parse(localStorage.getItem(LAST_TABS) ?? '{}'); } catch { return {}; }
}
function rememberTab(area: AreaKey, page: PageKey) {
  try { localStorage.setItem(LAST_TABS, JSON.stringify({ ...lastTabs(), [area]: page })); } catch { /* storage can be unavailable */ }
}

export function startApp(root: HTMLElement, backend: Backend, opts: { demo: DemoControls | null; authType: string | null; authError: string | null }) {
  let snap: Snapshot | null = null;
  const filter = emptyFilter();
  const chosen: Record<string, string> = {};
  let unsubscribe: (() => void) | null = null;
  let reloadTimer: number | undefined;
  const toastBox = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite', hidden: true });
  document.body.append(toastBox);

  const route = (): PageKey => {
    const key = location.hash.slice(1) as PageKey;
    return key in PAGES ? key : 'overview';
  };

  function toast(message: string) {
    toastBox.textContent = message;
    toastBox.hidden = false;
    window.clearTimeout((toast as unknown as { t: number }).t);
    (toast as unknown as { t: number }).t = window.setTimeout(() => (toastBox.hidden = true), 5000);
  }

  async function run(form: HTMLElement, task: () => Promise<void>): Promise<boolean> {
    const buttons = [...form.querySelectorAll('button')];
    let msg = form.querySelector<HTMLElement>(':scope > .form-error');
    if (!msg) { msg = h('p', { class: 'form-error', role: 'alert', hidden: true }); form.prepend(msg); }
    msg.hidden = true;
    buttons.forEach((b) => (b.disabled = true));
    try {
      await task();
      return true;
    } catch (e) {
      msg.textContent = (e as Error).message;
      msg.hidden = false;
      msg.scrollIntoView({ block: 'nearest' });
      if (e instanceof ConflictError) await refresh();
      return false;
    } finally {
      buttons.forEach((b) => (b.disabled = false));
    }
  }

  async function refresh() {
    snap = await backend.load();
    configureRoles(snap.roles);
    render();
  }

  const ctx = (): Ctx => ({
    backend, snap: snap!, filter, day: today(), chosen, demo: opts.demo,
    go: (r) => { location.hash = r; },
    render, refresh, toast, run,
    openTicket: (id) => openTicketDialog(ctx(), id),
  });

  function shell(page: PageKey, content: HTMLElement) {
    const me = snap!.me;
    const def = PAGES[page];
    const active = snap!.tickets.filter((t) => !isFinished(t)).length;
    const waiting = snap!.invoicing ? waitingFor(snap!.invoicing, me.id).approvals.length : 0;
    const dealsWaiting = snap!.deals?.approver ? snap!.deals.deals.filter((d) => d.status === 'waiting_ok' && d.prepared_by !== me.id).length : 0;
    const stockChecks = snap!.stock?.level === 'write' ? snap!.stock.warnings.filter((w) => !w.resolved).length : 0;
    const counts: Partial<Record<PageKey, [number, string]>> = { tickets: [active, 'open'], approvals: [waiting, 'waiting'], deals: [dealsWaiting, 'waiting for your OK'], stock: [stockChecks, 'to check'] };
    const badge = (c?: [number, string]) => c && c[0] ? h('span', { class: 'count', 'aria-label': `${c[0]} ${c[1]}` }, String(c[0])) : null;
    const visible = NAV.filter((n) => !n.when || n.when(me, snap!));
    const area = visible.find((n) => n.key === page)?.area ?? NAV.find((n) => n.key === page)!.area;
    rememberTab(area, page);
    const remembered = lastTabs();
    const nav = h('nav', { 'aria-label': 'Areas' },
      AREA_NAV.map((a) => {
        const pages = visible.filter((n) => n.area === a.key);
        if (!pages.length) return null;
        const target = pages.find((n) => n.key === remembered[a.key]) ?? pages[0];
        const areaCount = a.key === 'desk' ? counts.tickets : a.key === 'invoicing' ? counts.approvals : a.key === 'sales' ? counts.deals : a.key === 'stock' ? counts.stock : undefined;
        return h('a', { href: '#' + target.key, class: a.key === area ? 'current' : '', 'aria-current': a.key === area ? 'true' : null }, a.label, badge(areaCount));
      }));
    const tabsInArea = visible.filter((n) => n.area === area);
    const tabs = tabsInArea.length > 1 ? h('nav', { class: 'tabs', 'aria-label': `${AREA_NAV.find((a) => a.key === area)!.label} pages` },
      tabsInArea.map((n) => h('a', { href: '#' + n.key, class: n.key === page ? 'current' : '', 'aria-current': n.key === page ? 'page' : null }, n.label, badge(counts[n.key])))) : null;
    const demoSwitch = opts.demo
      ? field('Viewing as', h('select', { on: { change: (e: Event) => opts.demo!.switchUser((e.target as HTMLSelectElement).value) } },
          opts.demo.users().map((u) => h('option', { value: u.id, selected: u.id === me.id }, `${u.name} (${roleLabel(u.role)})`))))
      : null;
    clear(root,
      h('a', { class: 'skip', href: '#page' }, 'Skip to content'),
      h('aside', { class: 'rail' },
        h('a', { class: 'brand', href: '#overview' },
          h('img', { src: markUrl, alt: '', width: 36, height: 36 }),
          h('span', null, h('strong', null, 'Unique Group'), h('span', null, 'Service desk'))),
        nav,
        h('div', { class: 'who' },
          h('span', { class: 'avatar', 'aria-hidden': 'true' }, initials(me.name)),
          h('span', null, h('strong', null, me.name), h('span', null, roleLabel(me.role))),
          opts.demo ? null : h('button', { class: 'ghost', type: 'button', on: { click: signOut } }, 'Sign out'))),
      h('div', { class: 'main' },
        tabs,
        h('header', { class: 'top' },
          h('div', null, h('h1', null, def.title), def.lede ? h('p', { class: 'lede' }, def.lede) : null),
          h('div', { class: 'top-actions' },
            demoSwitch,
            isManaging(me.role) && TICKET_PAGES.includes(page) ? h('button', { class: 'primary', type: 'button', on: { click: () => openNewTicketDialog(ctx()) } }, 'New ticket') : null,
            isManaging(me.role) && page === 'catalogue' ? h('button', { class: 'primary', type: 'button', on: { click: () => openAddMaterialDialog(ctx()) } }, 'Add material') : null)),
        opts.demo ? h('p', { class: 'banner demo' }, 'Demo with fictional tickets. Changes stay in this browser only and are never shared. ', h('a', { href: './' }, 'Go to the staff workspace')) : null,
        h('main', { id: 'page', tabindex: '-1' }, content)));
  }

  function render() {
    if (!snap) return;
    const page = route();
    const def = PAGES[page];
    if (def.allowed && !def.allowed(snap.me, snap)) { location.hash = 'overview'; return; }
    shell(page, def.render(ctx()));
    // Keep an open ticket in step with the latest data.
    document.dispatchEvent(new CustomEvent('desk:data', { detail: ctx() }));
  }

  function scheduleReload() {
    window.clearTimeout(reloadTimer);
    reloadTimer = window.setTimeout(() => { refresh().catch(() => toast('Could not load the latest changes. Refresh the page.')); }, 350);
  }

  async function enter() {
    try {
      snap = await backend.load();
      configureRoles(snap.roles);
    } catch (e) {
      if (e instanceof NotMemberError && backend.mode === 'live') {
        await backend.signOut();
        return signedOut(e.message);
      }
      return signedOut('The workspace could not load: ' + (e as Error).message);
    }
    unsubscribe?.();
    unsubscribe = backend.subscribe(scheduleReload);
    render();
  }

  async function signOut() {
    unsubscribe?.(); unsubscribe = null;
    snap = null;
    document.querySelectorAll('dialog[open]').forEach((d) => (d as HTMLDialogElement).close());
    await backend.signOut();
    signedOut();
  }

  function signedOut(message = '') {
    const msg = h('p', { class: 'form-error', role: 'alert', hidden: !message }, message);
    const form = h('form', { class: 'signin-form', on: { submit: (e: Event) => {
      e.preventDefault();
      const f = formValues(form);
      void run(form, async () => { await backend.signIn(f.email.trim(), f.password); await enter(); });
    } } },
      field('Email', h('input', { name: 'email', type: 'email', autocomplete: 'username', required: true })),
      field('Password', h('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true })),
      h('div', { class: 'row' },
        h('button', { class: 'primary', type: 'submit' }, 'Sign in'),
        h('button', { class: 'link', type: 'button', on: { click: () => {
          const email = (form.elements.namedItem('email') as HTMLInputElement).value.trim();
          void run(form, async () => {
            if (!email) throw new Error('Enter your staff email first, then choose Reset password.');
            await backend.requestPasswordReset(email);
            toast('If that account exists, a reset email is on its way.');
          });
        } } }, 'Reset password')));
    clear(root, h('div', { class: 'signin' },
      h('section', { class: 'signin-card', 'aria-labelledby': 'signin-title' },
        h('img', { src: logoUrl, alt: 'Unique Group', width: 104, height: 120 }),
        h('h1', { id: 'signin-title' }, 'Service desk'),
        h('p', null, 'Sign in with the staff account your administrator set up for you.'),
        msg, form,
        h('p', { class: 'small' }, 'Just looking? ', h('a', { href: 'demo.html' }, 'Open the demo'), ' with fictional tickets.'))));
    (form.elements.namedItem('email') as HTMLInputElement).focus();
  }

  function setPasswordDialog(kind: string) {
    const form: HTMLFormElement = h('form', { method: 'dialog', on: { submit: (e: Event) => {
      e.preventDefault();
      const f = formValues(form);
      void run(form, async () => {
        if (f.password.length < 8) throw new Error('Use at least 8 characters.');
        if (f.password !== f.confirm) throw new Error('The two passwords do not match.');
        await backend.setOwnPassword(f.password);
        dlg.close(); dlg.remove();
        toast('Password saved.');
        await enter();
      });
    } } },
      h('h2', null, kind === 'invite' ? 'Choose your password' : 'Set a new password'),
      h('p', null, 'You will use this with your staff email to sign in.'),
      field('New password', h('input', { name: 'password', type: 'password', autocomplete: 'new-password', minlength: 8, required: true })),
      field('Repeat password', h('input', { name: 'confirm', type: 'password', autocomplete: 'new-password', minlength: 8, required: true })),
      h('div', { class: 'row' }, h('button', { class: 'primary', type: 'submit' }, 'Save password')));
    const dlg = h('dialog', { class: 'small-dialog' }, form);
    document.body.append(dlg);
    dlg.showModal();
  }

  // Deactivated or re-roled accounts take effect without waiting for a reload.
  async function checkMembership() {
    if (!snap || backend.mode !== 'live') return;
    try {
      const m = await backend.myMembership();
      if (!m || !m.active) { await signOut(); signedOut('Your access is no longer active. Contact an administrator.'); }
      else if (m.role !== snap.me.role) await refresh();
    } catch { /* a network blip proves nothing; the database still enforces access */ }
  }
  window.setInterval(checkMembership, 60_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void checkMembership(); });
  window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); document.getElementById('page')?.focus({ preventScroll: true }); });

  (async () => {
    if (opts.authError) return signedOut(opts.authError);
    if (await backend.hasSession()) {
      if (opts.authType === 'invite' || opts.authType === 'recovery') { signedOut(); setPasswordDialog(opts.authType); return; }
      await enter();
    } else signedOut();
  })();
}
