import type { Ctx } from '../app';
import { isManaging, isManager } from '../domain';
import type { Profile, Snapshot } from '../types';
import { overviewPage } from './overview';
import { ticketsPage } from './tickets';
import { techPage, managerPage } from './work';
import { reportPage } from './report';
import { workloadPage, cataloguePage, listsPage, exportsPage } from './reference-pages';
import { accessPage } from './access';
import { approvalsPage, invoicesPage, invoiceSettingsPage } from './invoices';
import { groupsPage } from './groups';
import { dealsPage } from './deals';
import { weeklyPage } from './weekly';
import { registersPage } from './registers';
import { stockIdsPage, stockPage, stockSetupPage } from './stock';

export type PageKey = 'overview' | 'tickets' | 'tech' | 'manager' | 'report' | 'workload' | 'catalogue' | 'lists' | 'exports' | 'access'
  | 'invoices' | 'approvals' | 'invoice-settings' | 'groups' | 'deals' | 'weekly' | 'registers' | 'stock' | 'stock-ids' | 'stock-setup';

export const PAGES: Record<PageKey, { title: string; lede?: string; render(ctx: Ctx): HTMLElement; allowed?(me: Profile, snap: Snapshot): boolean }> = {
  overview: { title: 'Overview', render: overviewPage },
  tickets: { title: 'Tickets', lede: 'Every request, most urgent first.', render: ticketsPage },
  tech: { title: 'Site work', lede: 'Record what was done on site, the time spent and the outcome.', render: techPage },
  manager: { title: 'Customer updates', lede: 'Record each contact with the customer and decide the next step.', render: managerPage, allowed: (me) => isManaging(me.role) },
  report: { title: 'Ticket report', lede: 'The full record of one request, ready to print or save as PDF.', render: reportPage },
  workload: { title: 'Team workload', lede: 'Open tickets per person, so work can be shared fairly.', render: workloadPage },
  catalogue: { title: 'Materials', lede: 'The standard parts and units used on tickets.', render: cataloguePage },
  lists: { title: 'Lists', lede: 'The choices offered in forms.', render: listsPage },
  exports: { title: 'Reports and export', render: exportsPage, allowed: (me) => isManager(me.role) },
  access: { title: 'Team access', lede: 'Who can sign in, and what they can do.', render: accessPage, allowed: (me) => me.role === 'admin' },
  invoices: { title: 'Invoices', lede: 'Proforma invoices, invoices and receipts, newest first.', render: invoicesPage, allowed: (_me, s) => !!s.invoicing },
  approvals: { title: 'Approvals', lede: 'Documents waiting to be checked and stamped.', render: approvalsPage, allowed: (_me, s) => !!s.invoicing?.rights.approver },
  'invoice-settings': { title: 'Invoice settings', lede: 'Letterhead, bank details and stamp.', render: invoiceSettingsPage, allowed: (_me, s) => !!s.invoicing?.rights.owner },
  deals: { title: 'Deal calculator', lede: 'Cost a deal, check its margin, and turn it into a proforma.', render: dealsPage, allowed: (_me, s) => !!s.deals },
  weekly: { title: 'Weekly sales report', lede: 'Cash sales by week, the invoice tracker, and what customers owe.', render: weeklyPage, allowed: (_me, s) => !!s.sales },
  registers: { title: 'Contracts and debts', lede: 'NAWEC O&M spare parts, monthly O&M, tenders and old debts: what is owed, what is paid, and what is left.', render: registersPage, allowed: (_me, s) => !!s.sales },
  stock: { title: 'Stock levels', lede: 'What is in each store. Tickets, approved invoices and cash sales with stock IDs take stock out on their own.', render: stockPage, allowed: (_me, s) => !!s.stock },
  'stock-ids': { title: 'Stock IDs', lede: 'Every unit and batch received, where it is now, and what happened to it.', render: stockIdsPage, allowed: (_me, s) => !!s.stock },
  'stock-setup': { title: 'Stores and products', lede: 'Where stock is kept, and what is stocked.', render: stockSetupPage, allowed: (_me, s) => !!s.stock },
  groups: { title: 'Groups', lede: 'What each group can use, who is in it, and who approves invoices.', render: groupsPage, allowed: (_me, s) => s.rights.owner },
};
