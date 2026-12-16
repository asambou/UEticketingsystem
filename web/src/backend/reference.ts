// Lists and catalogue for the browser-only demo. They must equal what
// migration 005 seeds into ref_values and material_catalogue; a test parses
// the migration and fails if the two drift apart.
import type { CatalogueItem, Lists, StaffRole } from '../types';

/** Must equal the staff_roles seed in migration 006 (checked by tests/contract.test.ts). */
export const DEMO_ROLES: StaffRole[] = [
  ['admin', 'Administrator', true, true], ['manager', 'Manager', true, true], ['operations_officer', 'Operations officer', true, true],
  ['sales', 'Sales', true, true], ['sales_executive', 'Sales executive', false, true], ['finance', 'Finance', false, true],
  ['technician', 'Technician', false, false],
].map(([key, label, runs, invoice], i) => ({ key: key as string, label: label as string, sort: i + 1, runs_tickets: runs as boolean, invoice_eligible: invoice as boolean }));

export const DEMO_LISTS_RAW: Record<string, string[]> = {
  status: ['Open', 'Assigned', 'In Progress', 'Pending Customer', 'Pending Parts', 'Escalated', 'Resolved - Pending Confirmation', 'Resolved', 'Closed', 'Cancelled'],
  priority: ['Critical', 'High', 'Medium', 'Low'],
  satisfaction: ['Satisfied', 'Partly Satisfied', 'Not Satisfied', 'No Response', 'Not Yet Confirmed'],
  team: ['Technical', 'Projects', 'Customer Service', 'Sales / Admin', 'Operations'],
  channel: ['Call', 'WhatsApp', 'Email', 'Site Visit', 'Internal Follow-up', 'Escalation', 'Not recorded'],
  update_type: ['Call', 'WhatsApp', 'Email', 'Site Visit', 'Internal Follow-up', 'Escalation'],
  category: ['Solar System', 'Inverter', 'Battery Bank', 'Generator', 'Electrical Wiring', 'Changeover / ATS', 'DB / Breaker', 'Power Backup', 'Streetlight', 'Pump / Power Supply', 'Site Survey', 'Commissioning', 'Preventive Maintenance', 'Corrective Maintenance', 'Load Assessment', 'Other Energy Service'],
  activity: ['Inspection', 'Assessment', 'Installation', 'Maintenance', 'Repair', 'Troubleshooting', 'Commissioning', 'Site Survey', 'Customer Visit', 'Other'],
  completion: ['In Progress', 'Completed', 'Pending Parts', 'Pending Customer'],
  unit: ['Unit', 'Piece', 'Meter', 'Roll', 'Set', 'Pair', 'Box', 'Pack', 'Litre', 'Kg'],
  yes_no: ['Yes', 'No'],
};
/** Values kept for imported tickets but never offered for new entries. */
export const NOT_SELECTABLE: Record<string, string[]> = { channel: ['Not recorded'] };

export const DEMO_LISTS: Lists = Object.fromEntries(Object.entries(DEMO_LISTS_RAW).map(([k, vs]) =>
  [k, vs.map((value) => ({ value, selectable: !(NOT_SELECTABLE[k] ?? []).includes(value) }))]));

export const DEMO_CATALOGUE: CatalogueItem[] = [
  ['Solar PV panel 100W', 'Unit'], ['Solar PV panel 200W', 'Unit'], ['Solar PV panel 300W', 'Unit'], ['Solar PV panel 450W', 'Unit'],
  ['Solar PV panel 550W', 'Unit'], ['Solar mounting rail', 'Meter'], ['Solar mounting clamp - mid', 'Piece'], ['Solar mounting clamp - end', 'Piece'],
  ['Roof mounting bracket', 'Piece'], ['Ground mounting frame', 'Set'], ['Panel earthing lug', 'Piece'], ['Panel cleaning kit', 'Set'],
  ['Solar inverter 1kVA', 'Unit'], ['Solar inverter 3kVA', 'Unit'], ['Solar inverter 5kVA', 'Unit'], ['Solar inverter 10kVA', 'Unit'],
  ['Lithium battery 5kWh', 'Unit'], ['Lithium battery 10kWh', 'Unit'], ['Lithium battery 14.3kWh', 'Unit'], ['200Ah battery', 'Unit'],
  ['DC cable 4mm²', 'Meter'], ['DC cable 6mm²', 'Meter'], ['AC cable 4mm²', 'Meter'], ['AC cable 6mm²', 'Meter'],
  ['MC4 connector pair', 'Pair'], ['DC breaker', 'Unit'], ['AC breaker', 'Unit'], ['Surge protection device', 'Unit'],
  ['Changeover switch', 'Unit'], ['ATS', 'Unit'], ['Distribution board', 'Unit'], ['Cable trunking', 'Meter'],
  ['Earthing rod', 'Unit'], ['Cable ties', 'Pack'], ['PVC conduit', 'Meter'], ['Fuse', 'Unit'], ['Lug / Terminal', 'Piece'],
].map(([name, unit]) => ({ name, unit }));
