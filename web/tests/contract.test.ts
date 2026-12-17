// @vitest-environment node
// Checks the front end against the real database code in ../database, so a
// renamed parameter, a missing table or a drifted list fails here instead of
// in front of staff.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEMO_CATALOGUE, DEMO_LISTS_RAW, DEMO_ROLES, NOT_SELECTABLE } from '../src/backend/reference';

const repo = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const sqlFiles = ['database/schema.sql', ...readdirSync(repo('database/migrations')).sort().map((f) => `database/migrations/${f}`)];
const sql = sqlFiles.map((f) => readFileSync(repo(f), 'utf8')).join('\n');
const client = readFileSync(fileURLToPath(new URL('../src/backend/supabase.ts', import.meta.url)), 'utf8');
const edge = readFileSync(repo('supabase/functions/energy-members/index.ts'), 'utf8');

/** Latest definition wins: later migrations replace earlier functions. */
function functions() {
  const out = new Map<string, { name: string; required: boolean }[]>();
  for (const m of sql.matchAll(/create (?:or replace )?function public\.(\w+)\(([^)]*)\)/gi)) {
    const params = m[2].split(',').map((p) => p.trim()).filter(Boolean)
      .map((p) => ({ name: p.split(/\s+/)[0], required: !/\bdefault\b/i.test(p) }));
    out.set(m[1], params);
  }
  return out;
}

describe('front end matches the database', () => {
  const fns = functions();
  const calls = [...client.matchAll(/\b(?:rpc|doc|dealRpc|entryRpc|accountRpc|sb\.rpc)(?:<[^>]+>)?\('(\w+)',\s*\{([^}]*)\}/g)].map((m) => ({
    fn: m[1], keys: [...m[2].matchAll(/(\w+)\s*:/g)].map((k) => k[1]),
  }));

  it('finds the calls it is meant to check', () => {
    expect(calls.map((c) => c.fn).sort()).toEqual([
      'access_overview', 'add_catalogue_item', 'add_sales_entry', 'cancel_sales_entry', 'save_sales_account', 'cancel_sales_account', 'save_stock_store', 'save_stock_store_details', 'save_stock_product', 'receive_stock', 'transfer_stock', 'issue_stock', 'count_stock', 'return_stock', 'resolve_stock_warning', 'use_stock_on_ticket', 'add_stock_sale', 'ask_deal_ok', 'convert_deal_to_proforma', 'mark_deal_lost', 'my_deal_rights', 'review_deal', 'save_deal', 'add_ticket_material', 'add_ticket_note', 'admin_update_member', 'cancel_invoice_document',
      'convert_proforma_to_invoice', 'create_access_group', 'create_ticket', 'energy_mark_invitation_sent', 'energy_set_invitation_release',
      'energy_stage_invitation', 'list_energy_members', 'my_invoice_rights', 'my_rights', 'record_customer_update', 'record_invoice_payment',
      'record_technical_activity', 'review_invoice_document', 'save_invoice_document', 'set_group_member', 'set_group_right',
      'set_invoice_approver', 'set_invoice_stamp', 'submit_invoice_document', 'update_invoice_settings', 'update_ticket',
    ].sort());
  });

  for (const { fn, keys } of calls) {
    it(`calls ${fn} with exactly its parameters`, () => {
      const params = fns.get(fn);
      expect(params, `${fn} is not defined in database/`).toBeDefined();
      expect(sql, `${fn} is dropped by a later migration`).not.toMatch(new RegExp(`drop function public\\.${fn}\\(`, 'i'));
      expect(keys.filter((k) => !params!.some((p) => p.name === k)), 'unknown parameters').toEqual([]);
      expect(params!.filter((p) => p.required && !keys.includes(p.name)).map((p) => p.name), 'missing parameters').toEqual([]);
    });
  }

  it('reads only tables and columns that exist', () => {
    const tables = new Set([...sql.matchAll(/create table public\.(\w+)/gi)].map((m) => m[1]));
    const reads = [...client.matchAll(/from\('(\w+)'\)\.select\('([^']*)'\)/g), ...client.matchAll(/all<[^(]+>\('(\w+)', '([^']*)'/g)];
    expect(reads.map((m) => m[1])).toContain('invoice_lines');
    for (const m of reads) {
      expect(tables.has(m[1]), `table ${m[1]}`).toBe(true);
      if (m[2] === '*') continue;
      const created = sql.slice(sql.search(new RegExp(`create table public\\.${m[1]}\\b`, 'i'))).split(/\);/)[0];
      // Columns added later by alter table count too.
      const added = [...sql.matchAll(new RegExp(`alter table public\\.${m[1]}\\b[^;]*;`, 'gi'))].map((x) => x[0]).join('\n');
      const body = created + '\n' + added;
      for (const col of m[2].split(',')) expect(body, `${m[1]}.${col}`).toMatch(new RegExp(`\\b${col}\\b`));
    }
  });

  it('sends the edge function the fields it reads', () => {
    for (const s of ["'recovery_link'", "'set_member_password'", 'body.member_id', 'body.password', 'const {email,name,role}=body']) expect(edge).toContain(s);
    expect(client).toContain("invoke('energy-members'");
  });

  it('demo lists equal the lists migration 005 seeds', () => {
    const block = sql.slice(sql.indexOf('insert into public.ref_values'), sql.indexOf('insert into public.material_catalogue'));
    const seeded = Object.fromEntries([...block.matchAll(/\('(\w+)', array\[([^\]]*)\]\)/g)].map((m) => [m[1], [...m[2].matchAll(/'([^']*)'/g)].map((v) => v[1])]));
    expect(seeded).toEqual(DEMO_LISTS_RAW);
    expect(block).toContain("not (k = 'channel' and v = 'Not recorded')");
    expect(NOT_SELECTABLE).toEqual({ channel: ['Not recorded'] });
  });

  it('demo roles equal staff_roles after the migrations', () => {
    const block = sql.slice(sql.indexOf('insert into public.staff_roles'), sql.indexOf('alter table public.staff_roles'));
    const seeded = [...block.matchAll(/\('(\w+)', '([^']+)', (\d+), (true|false), (true|false)\)/g)]
      .map((m) => ({ key: m[1], label: m[2], sort: Number(m[3]), runs_tickets: m[4] === 'true', invoice_eligible: m[5] === 'true' }));
    expect(seeded.length).toBe(7);
    // Later migrations may flip a flag (007: finance runs tickets).
    for (const m of sql.matchAll(/update public\.staff_roles set runs_tickets = (true|false) where key = '(\w+)'/g)) {
      seeded.find((r) => r.key === m[2])!.runs_tickets = m[1] === 'true';
    }
    expect(seeded).toEqual(DEMO_ROLES);
  });

  it('demo catalogue equals the catalogue migration 005 seeds', () => {
    const block = sql.slice(sql.indexOf('insert into public.material_catalogue'), sql.indexOf('-- Retire the v1 table'));
    const seeded = [...block.matchAll(/\{"name":"([^"]+)","unit":"([^"]+)"\}/g)].map((m) => ({ name: m[1], unit: m[2] }));
    expect(seeded).toEqual(DEMO_CATALOGUE);
  });
});
