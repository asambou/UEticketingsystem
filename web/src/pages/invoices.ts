// Invoicing pages: the register of documents, the approval queue and the
// owner's settings (who has access, who approves, letterhead and stamp).
import { h, clear, field, options, formValues } from '../dom';
import { formatDate, roleLabel } from '../domain';
import { CURRENCIES, KIND_LABEL, STATUS_LABEL, byNewest, emptyInvoiceFilter, filterDocuments, money, waitingFor, type InvoiceFilter } from '../invoicing';
import type { Ctx } from '../app';
import type { InvoiceDocument, InvoiceLevel, InvoicePerson, InvoiceSettings } from '../types';
import { invoiceStatus, openInvoiceDocument, openInvoiceEditor } from './invoice-doc';

const filter: InvoiceFilter = emptyInvoiceFilter();
const PAGE = 100;

function documentTable(ctx: Ctx, rows: InvoiceDocument[], empty: string) {
  if (!rows.length) return h('p', { class: 'empty' }, empty);
  return h('div', { class: 'table-wrap' }, h('table', { class: 'tickets docs' },
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Document'), h('th', { scope: 'col' }, 'Date'),
      h('th', { scope: 'col', class: 'n' }, 'Total'), h('th', { scope: 'col' }, 'Status'))),
    h('tbody', null, rows.map((d) => h('tr', { class: `ticket-row i-${d.status}` },
      h('td', null,
        h('button', { class: 'ticket-link', type: 'button', on: { click: () => openInvoiceDocument(ctx, d.id) } },
          h('span', { class: 'num' }, d.number), h('span', { class: 'title' }, d.customer.name)),
        h('span', { class: 'sub' }, `${KIND_LABEL[d.kind]}${d.title ? ': ' + d.title : ''}`)),
      h('td', null, formatDate(d.issue_date)),
      h('td', { class: 'n' }, money(d.total, d.currency)),
      h('td', null, invoiceStatus(d), d.legacy ? h('span', { class: 'sub' }, 'Workbook') : null))))));
}

export function newDocumentButtons(ctx: Ctx) {
  const data = ctx.snap.invoicing;
  if (!data || data.rights.level !== 'write') return null;
  return [
    h('button', { class: 'primary', type: 'button', on: { click: () => openInvoiceEditor(ctx, { kind: 'proforma' }) } }, 'New proforma invoice'),
    h('button', { class: 'ghost', type: 'button', on: { click: () => openInvoiceEditor(ctx, { kind: 'invoice' }) } }, 'New invoice'),
  ];
}

export function invoicesPage(ctx: Ctx) {
  const data = ctx.snap.invoicing!;
  const me = ctx.snap.me.id;
  const wait = waitingFor(data, me);
  const results = h('div', { class: 'results' });
  let shown = PAGE;
  const draw = () => {
    const rows = filterDocuments(data.documents, filter).sort(byNewest);
    clear(results,
      h('p', { class: 'count-line', role: 'status' }, `${rows.length} of ${data.documents.length} documents`),
      documentTable(ctx, rows.slice(0, shown), 'No documents match. Clear a filter or start a new one.'),
      rows.length > shown ? h('button', { class: 'ghost more', type: 'button', on: { click: () => { shown += PAGE; draw(); } } }, `Show ${Math.min(PAGE, rows.length - shown)} more`) : null);
  };
  const set = (k: keyof InvoiceFilter) => (e: Event) => { filter[k] = (e.target as HTMLInputElement).value; shown = PAGE; draw(); };
  const bar = h('form', { class: 'filters', role: 'search', on: { submit: (e: Event) => e.preventDefault() } },
    field('Search', h('input', { type: 'search', value: filter.search, placeholder: 'Number, customer or job', on: { input: set('search') } })),
    field('Type', h('select', { on: { change: set('kind') } }, options(Object.keys(KIND_LABEL), filter.kind, 'Any type', KIND_LABEL))),
    field('Status', h('select', { on: { change: set('status') } }, options(Object.keys(STATUS_LABEL), filter.status, 'Any status', STATUS_LABEL as Record<string, string>))),
    field('Currency', h('select', { on: { change: set('currency') } }, options(CURRENCIES, filter.currency, 'Any currency'))),
    h('button', { type: 'button', class: 'ghost', on: { click: () => { Object.assign(filter, emptyInvoiceFilter()); ctx.render(); } } }, 'Clear filters'));

  const mine = (label: string, rows: InvoiceDocument[], hint: string) => rows.length
    ? h('section', { class: 'panel attention' }, h('h2', null, `${label} (${rows.length})`), h('p', { class: 'small' }, hint),
        documentTable(ctx, rows.sort(byNewest), ''))
    : null;
  draw();
  return h('div', null,
    h('div', { class: 'page-actions' }, newDocumentButtons(ctx)),
    mine('Returned to you', wait.returned, 'An approver asked for changes. Open each one to see the reason.'),
    wait.approvals.length ? h('p', { class: 'banner info' }, `${wait.approvals.length} waiting for your approval. `, h('a', { href: '#approvals' }, 'Open approvals')) : null,
    mine('Your drafts', wait.drafts, 'Not yet submitted for approval.'),
    bar, results);
}

export function approvalsPage(ctx: Ctx) {
  const data = ctx.snap.invoicing!;
  const wait = waitingFor(data, ctx.snap.me.id);
  const own = data.documents.filter((d) => d.status === 'submitted' && d.prepared_by === ctx.snap.me.id);
  return h('div', null,
    h('section', { class: 'panel' }, h('h2', null, 'Waiting for your approval'),
      h('p', { class: 'small' }, 'Open a document, check it, then approve and stamp it or return it with a reason. Documents you prepared go to another approver.'),
      documentTable(ctx, wait.approvals.sort(byNewest), 'Nothing is waiting for you.')),
    own.length ? h('section', { class: 'panel' }, h('h2', null, 'You submitted'), h('p', { class: 'small' }, 'Another approver needs to stamp these.'),
      documentTable(ctx, own.sort(byNewest), '')) : null);
}

export function invoiceSettingsPage(ctx: Ctx) {
  const data = ctx.snap.invoicing!;
  const people = h('div', { class: 'results' }, h('p', { class: 'muted' }, 'Loading staff...'));
  const loadPeople = async () => {
    try {
      const list = await ctx.backend.invoicing.people();
      people.replaceChildren(accessTable(ctx, list, loadPeople));
    } catch (e) { people.replaceChildren(h('p', { class: 'form-error' }, (e as Error).message)); }
  };
  void loadPeople();
  return h('div', null,
    h('section', { class: 'panel' }, h('h2', null, 'Who can use invoicing'),
      h('p', { class: 'small' }, 'Read lets someone see and print documents. Write also lets them prepare, submit, convert and record payments. Approvers stamp documents; nobody approves their own. Technicians cannot be given access.'),
      people),
    settingsForm(ctx, data.settings),
    stampPanel(ctx, data.stamp));
}

function accessTable(ctx: Ctx, list: InvoicePerson[], reload: () => Promise<void>) {
  const levels: Record<InvoiceLevel, string> = { none: 'No access', read: 'Read', write: 'Read and write' };
  return h('div', { class: 'table-wrap' }, h('table', { class: 'tickets access' },
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Staff member'), h('th', { scope: 'col' }, 'Invoicing'), h('th', { scope: 'col' }, 'Approver'), h('th', { scope: 'col' }, h('span', { class: 'sr' }, 'Save')))),
    h('tbody', null, list.map((p) => {
      if (p.owner) return h('tr', null, h('td', null, h('strong', null, p.name), h('span', { class: 'sub' }, roleLabel(p.role))),
        h('td', null, 'Owner, full access'), h('td', null, 'Yes'), h('td', null));
      const level = h('select', { 'aria-label': `Invoicing access for ${p.name}`, disabled: !p.eligible }, options(Object.keys(levels), p.level, undefined, levels));
      const approver = h('input', { type: 'checkbox', 'aria-label': `${p.name} approves documents`, checked: p.approver, disabled: !p.eligible });
      const row = h('tr', null,
        h('td', null, h('strong', null, p.name), h('span', { class: 'sub' }, roleLabel(p.role) + (p.eligible ? '' : ': role not eligible'))),
        h('td', null, level), h('td', null, approver),
        h('td', null, p.eligible ? h('button', { class: 'ghost', type: 'button', on: { click: () => void ctx.run(row, async () => {
          await ctx.backend.invoicing.setAccess(p.id, level.value as InvoiceLevel, approver.checked);
          ctx.toast(`Invoicing access for ${p.name} saved.`);
          await reload();
        }) } }, 'Save') : null));
      return row;
    }))));
}

function settingsForm(ctx: Ctx, s: InvoiceSettings) {
  const form: HTMLFormElement = h('form', { class: 'grid-form panel', on: { submit: (e: Event) => {
    e.preventDefault();
    const f = formValues(form);
    void ctx.run(form, async () => {
      await ctx.backend.invoicing.updateSettings({
        company: { name: f.name, address: f.address, phone: f.phone }, default_vat: Number(f.default_vat), footer: f.footer,
        bank_details: Object.fromEntries(CURRENCIES.map((c) => [c, f['bank_' + c].trim()]).filter(([, v]) => v)),
      });
      ctx.toast('Letterhead and bank details saved.');
      await ctx.refresh();
    });
  } } },
    h('h2', { class: 'wide' }, 'Letterhead and bank details'),
    field('Company name', h('input', { name: 'name', required: true, maxlength: 200, value: s.company.name })),
    field('Telephone', h('input', { name: 'phone', maxlength: 80, value: s.company.phone })),
    field('Address', h('textarea', { name: 'address', rows: 3 }, s.company.address), undefined, true),
    field('Default VAT %', h('input', { name: 'default_vat', type: 'number', min: '0', max: '100', step: 'any', value: String(s.default_vat) })),
    field('Footer line', h('input', { name: 'footer', maxlength: 200, value: s.footer })),
    CURRENCIES.map((c) => field(`Bank details for ${c}`, h('textarea', { name: 'bank_' + c, rows: 3 }, s.bank_details[c] ?? ''),
      'Printed when a document in this currency asks for them')),
    h('div', { class: 'row wide' }, h('button', { class: 'primary', type: 'submit' }, 'Save letterhead')));
  return form;
}

function stampPanel(ctx: Ctx, stamp: string | null) {
  const input = h('input', { type: 'file', accept: 'image/png,image/jpeg' });
  const panel: HTMLElement = h('section', { class: 'panel stamp-panel' },
    h('h2', null, 'Company stamp'),
    h('p', { class: 'small' }, 'Printed on documents once an approver approves them. Kept in the database, visible only to people with invoicing access. PNG or JPEG under 500 KB.'),
    stamp ? h('img', { src: stamp, alt: 'Current stamp', width: 132, height: 132, class: 'stamp-preview' }) : h('p', { class: 'muted' }, 'No stamp uploaded yet.'),
    field('Upload a new stamp', input),
    h('div', { class: 'row' },
      h('button', { class: 'primary', type: 'button', on: { click: () => void ctx.run(panel, async () => {
        const file = input.files?.[0];
        if (!file) throw new Error('Choose an image first.');
        if (!/^image\/(png|jpeg)$/.test(file.type)) throw new Error('Use a PNG or JPEG image.');
        if (file.size > 500_000) throw new Error('The image is over 500 KB. Use a smaller one.');
        const url = await new Promise<string>((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => bad(r.error); r.readAsDataURL(file); });
        await ctx.backend.invoicing.setStamp(url);
        ctx.toast('Stamp saved.');
        await ctx.refresh();
      }) } }, 'Save stamp'),
      stamp ? h('button', { class: 'ghost danger', type: 'button', on: { click: () => void ctx.run(panel, async () => {
        await ctx.backend.invoicing.setStamp(null);
        ctx.toast('Stamp removed.');
        await ctx.refresh();
      }) } }, 'Remove stamp') : null));
  return panel;
}
