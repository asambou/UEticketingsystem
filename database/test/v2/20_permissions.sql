-- v2 write rules. Every fixture rolls back.
-- Helper: expect(sql, errcode-or-null) runs sql and fails unless it raises.
begin;
create function pg_temp.expect_fail(p_sql text, p_state text, p_label text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'FAIL: % was allowed', p_label;
exception when others then
  if sqlerrm like 'FAIL:%' then raise; end if;
  if p_state is not null and sqlstate <> p_state then
    raise exception 'FAIL: % raised % (%) instead of %', p_label, sqlstate, sqlerrm, p_state;
  end if;
end $$;
grant execute on function pg_temp.expect_fail(text, text, text) to authenticated, anon;

insert into auth.users(id, email) values ('00000000-0000-4000-8000-0000000000a9', 'other-old-name@example.test');
-- A new account that happens to carry the historical name of L1's assignee.
insert into public.profiles(id, name, role) values ('00000000-0000-4000-8000-0000000000a9', 'Old Workbook Tech', 'technician');

set local role authenticated;
-- Manager ----------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a1', true);
do $$
declare t public.tickets;
begin
  t := public.create_ticket('00000000-0000-4000-8000-0000000000d1', '{"title":" New job ","customer":"Test Co","phone":"","location":"Brikama","category":"Inverter","priority":"High","team":"Technical","channel":"Call","description":"Test","assignee_id":"00000000-0000-4000-8000-0000000000a2","due":"2026-12-30"}');
  if t.number !~ '^UE-TKT-\d{6}-\d{6}$' or t.status <> 'Assigned' or t.title <> 'New job' or t.version <> 1 then raise exception 'FAIL: create %', row_to_json(t); end if;
  if (select kind from public.ticket_events where ticket_id = t.id) <> 'created' then raise exception 'FAIL: creation event'; end if;
end $$;
select pg_temp.expect_fail($$select public.create_ticket('00000000-0000-4000-8000-0000000000d1', '{"title":"x","customer":"x","location":"x","category":"Inverter","priority":"High","team":"Technical","channel":"Call","description":"x","due":"2026-12-30"}')$$, null, 'duplicate create');
select pg_temp.expect_fail($$select public.create_ticket(gen_random_uuid(), '{"title":"x","customer":"x","location":"x","category":"Made Up","priority":"High","team":"Technical","channel":"Call","description":"x","due":"2026-12-30"}')$$, null, 'off-list category on create');
select pg_temp.expect_fail($$select public.create_ticket(gen_random_uuid(), '{"title":"x","customer":"x","location":"x","category":"Inverter","priority":"High","team":"Technical","channel":"Not recorded","description":"x","due":"2026-12-30"}')$$, null, 'non-selectable channel on create');
select pg_temp.expect_fail($$select public.create_ticket(gen_random_uuid(), '{"title":"x","customer":"x","location":"x","category":"Inverter","priority":"High","team":"Technical","channel":"Call","description":"x","due":""}')$$, null, 'create without due date');
select pg_temp.expect_fail($$select public.create_ticket(gen_random_uuid(), '{"title":"x","customer":"x","location":"x","category":"Inverter","priority":"High","team":"Technical","channel":"Call","description":"x","due":"2026-12-30","status":"Closed"}')$$, null, 'create with extra field');
select pg_temp.expect_fail($$select public._change_ticket('00000000-0000-4000-8000-0000000000d1', 1, '{}', 'update', 'Call', 'x', '{}')$$, '42501', 'calling internal helper');

-- Legacy L1: off-list category, no due date, historical assignee. Still editable.
do $$
declare t public.tickets;
begin
  select * into t from public.tickets where number = 'WB-0001';
  t := public.update_ticket(t.id, t.version, '{"priority":"Critical"}');
  if t.legacy_assignee <> 'Old Workbook Tech' or t.due is not null or t.category <> 'Old Workbook Category' then raise exception 'FAIL: legacy edit lost data'; end if;
  if (select changes from public.ticket_events where ticket_id = t.id order by id desc limit 1) <> '{"priority":["High","Critical"]}' then raise exception 'FAIL: legacy diff'; end if;
  -- Reassigning from the historical name to a real account replaces the name.
  t := public.update_ticket(t.id, t.version, '{"assignee_id":"00000000-0000-4000-8000-0000000000a3"}');
  if t.legacy_assignee is not null or t.assignee_id <> '00000000-0000-4000-8000-0000000000a3' then raise exception 'FAIL: legacy reassignment'; end if;
  if (select changes from public.ticket_events where ticket_id = t.id order by id desc limit 1) <> '{"assignee":["Old Workbook Tech","Fixture Tech Two"]}' then raise exception 'FAIL: reassignment diff'; end if;
end $$;
select pg_temp.expect_fail($$select public.update_ticket((select id from public.tickets where number='WB-0002'), (select version from public.tickets where number='WB-0002'), '{"due":""}')$$, null, 'clearing an existing due date');
select pg_temp.expect_fail($$select public.update_ticket((select id from public.tickets where number='WB-0002'), (select version from public.tickets where number='WB-0002'), '{}')$$, null, 'empty update');
select pg_temp.expect_fail($$select public.update_ticket((select id from public.tickets where number='WB-0002'), (select version from public.tickets where number='WB-0002'), '{"assignee_id":"00000000-0000-4000-8000-0000000000ff"}')$$, null, 'assigning a non-member');
select pg_temp.expect_fail($$select public.update_ticket((select id from public.tickets where number='WB-0002'), (select version from public.tickets where number='WB-0002'), '{"status":"Resolved"}')$$, null, 'resolving without resolution');
select pg_temp.expect_fail($$select public.update_ticket((select id from public.tickets where number='WB-0002'), (select version from public.tickets where number='WB-0002'), '{"status":"Closed","resolution":"Done"}')$$, null, 'closing without feedback');
select pg_temp.expect_fail($$select public.update_ticket((select id from public.tickets where number='WB-0002'), (select version from public.tickets where number='WB-0002'), '{"version":"99"}')$$, '42501', 'changing version field');
select pg_temp.expect_fail($$select public.update_ticket((select id from public.tickets where number='WB-0002'), (select version from public.tickets where number='WB-0002'), '{"legacy_source":"{}"}')$$, '42501', 'changing provenance');
select pg_temp.expect_fail($$select public.record_customer_update((select id from public.tickets where number='WB-0002'), (select version from public.tickets where number='WB-0002'), '{"type":"Call","followup":"Yes","due":"","escalation":"No","satisfaction":"Not Yet Confirmed","status":"Open","resolution":"","notes":"x","next_action":"y"}')$$, null, 'follow-up without date');
do $$
declare t public.tickets;
begin
  select * into t from public.tickets where number = 'WB-0002';
  t := public.record_customer_update(t.id, t.version, '{"type":"WhatsApp","contact":"220","followup":"Yes","due":"2027-01-05","escalation":"Yes","satisfaction":"Not Yet Confirmed","status":"Open","resolution":"","notes":"Customer chased","next_action":"Send technician","manager_notes":""}');
  if t.status <> 'Escalated' or t.due <> '2027-01-05' then raise exception 'FAIL: customer update result'; end if;
  if (select detail->>'next_action' from public.ticket_events where ticket_id = t.id and kind = 'customer') <> 'Send technician' then raise exception 'FAIL: customer detail'; end if;
end $$;

-- Assigned technician ---------------------------------------------------------
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a2', true);
do $$
declare t public.tickets; v int;
begin
  select * into t from public.tickets where id = '00000000-0000-4000-8000-0000000000d1';
  v := t.version;
  t := public.update_ticket(t.id, v, '{"status":"In Progress"}');
  if t.version <> v + 1 then raise exception 'FAIL: version increment'; end if;
  if (select actor_name || '|' || changes::text from public.ticket_events where ticket_id = t.id order by id desc limit 1) <> 'Fixture Tech|{"status": ["Assigned", "In Progress"]}' then raise exception 'FAIL: tech event'; end if;
  perform public.add_ticket_note(t.id, 'Site Visit', 'Inspection', 'In Progress', 'Looked at it');
  perform public.add_ticket_material(t.id, 'Fuse', 3);
  if (select count(*) from public.ticket_materials where ticket_id = t.id) <> 1 then raise exception 'FAIL: material'; end if;
  t := public.record_technical_activity(t.id, t.version, '{"activity":"Repair","completion":"Completed","started":"2026-12-10T08:00","completed":"2026-12-10T09:00","vehicle":"V1","action":"Fixed it","notes":"","status":"Resolved - Pending Confirmation"}');
  if t.resolution <> 'Fixed it' or t.status <> 'Resolved - Pending Confirmation' then raise exception 'FAIL: technical resolve'; end if;
end $$;
select pg_temp.expect_fail($$select public.update_ticket('00000000-0000-4000-8000-0000000000d1', 1, '{"status":"In Progress"}')$$, '40001', 'stale write');
select pg_temp.expect_fail($$select public.update_ticket('00000000-0000-4000-8000-0000000000d1', (select version from public.tickets where id='00000000-0000-4000-8000-0000000000d1'), '{"assignee_id":"00000000-0000-4000-8000-0000000000a3"}')$$, '42501', 'technician reassigning');
select pg_temp.expect_fail($$select public.update_ticket('00000000-0000-4000-8000-0000000000d1', (select version from public.tickets where id='00000000-0000-4000-8000-0000000000d1'), '{"priority":"Low"}')$$, '42501', 'technician changing priority');
select pg_temp.expect_fail($$select public.update_ticket('00000000-0000-4000-8000-0000000000d1', (select version from public.tickets where id='00000000-0000-4000-8000-0000000000d1'), '{"status":"Closed","satisfaction":"Satisfied"}')$$, '42501', 'technician closing');
select pg_temp.expect_fail($$select public.record_technical_activity('00000000-0000-4000-8000-0000000000d1', (select version from public.tickets where id='00000000-0000-4000-8000-0000000000d1'), '{"activity":"Repair","completion":"Completed","started":"2026-12-10T10:00","completed":"2026-12-10T09:00","action":"x","status":"In Progress"}')$$, null, 'completion before start');
select pg_temp.expect_fail($$select public.add_ticket_material('00000000-0000-4000-8000-0000000000d1', 'Not a real item', 1)$$, null, 'material outside catalogue');
select pg_temp.expect_fail($$select public.add_ticket_material('00000000-0000-4000-8000-0000000000d1', 'Fuse', 0)$$, null, 'zero quantity');
select pg_temp.expect_fail($$select public.record_customer_update('00000000-0000-4000-8000-0000000000d1', 1, '{}')$$, '42501', 'technician customer update');
select pg_temp.expect_fail($$select public.create_ticket(gen_random_uuid(), '{}')$$, '42501', 'technician creating');
select pg_temp.expect_fail($$update public.tickets set version = 99$$, '42501', 'direct update');
select pg_temp.expect_fail($$insert into public.ticket_events(ticket_id, actor_name, kind, update_type, note) values ('00000000-0000-4000-8000-0000000000d1', 'x', 'update', 'Call', 'forged')$$, '42501', 'direct event insert');
select pg_temp.expect_fail($$delete from public.ticket_events$$, '42501', 'deleting history');

-- Renaming the technician does not break the link (it was by name in v1).
reset role;
update public.profiles set name = 'Fixture Tech Renamed' where id = '00000000-0000-4000-8000-0000000000a2';
set local role authenticated;
do $$ declare t public.tickets; begin
  select * into t from public.tickets where id = '00000000-0000-4000-8000-0000000000d1';
  perform public.add_ticket_note(t.id, 'Call', 'Other', 'Completed', 'Still mine after rename');
end $$;

-- Another technician, and the new account with the old historical name -------
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a3', true);
select pg_temp.expect_fail($$select public.update_ticket('00000000-0000-4000-8000-0000000000d1', (select version from public.tickets where id='00000000-0000-4000-8000-0000000000d1'), '{"status":"In Progress"}')$$, '42501', 'unassigned technician update');
select pg_temp.expect_fail($$select public.add_ticket_note('00000000-0000-4000-8000-0000000000d1', 'Call', 'Other', 'Completed', 'x')$$, '42501', 'unassigned technician note');
select pg_temp.expect_fail($$select public.add_ticket_material('00000000-0000-4000-8000-0000000000d1', 'Fuse', 1)$$, '42501', 'unassigned technician material');
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a9', true);
select pg_temp.expect_fail($$select public.update_ticket((select id from public.tickets where number='WB-0001'), (select version from public.tickets where number='WB-0001'), '{"status":"In Progress"}')$$, '42501', 'matching historical name gaining access');

-- Inactive member and anonymous -------------------------------------------------
reset role;
update public.profiles set active = false where id = '00000000-0000-4000-8000-0000000000a3';
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a3', true);
do $$ begin
  if exists (select 1 from public.tickets) or exists (select 1 from public.ticket_events) or exists (select 1 from public.ticket_materials)
     or exists (select 1 from public.ref_values) or exists (select 1 from public.material_catalogue) then
    raise exception 'FAIL: inactive member can read'; end if;
end $$;
reset role;
set local role anon;
select pg_temp.expect_fail($$select 1 from public.tickets$$, '42501', 'anonymous ticket read');
select pg_temp.expect_fail($$select 1 from public.ticket_events$$, '42501', 'anonymous event read');
select pg_temp.expect_fail($$select public.update_ticket('00000000-0000-4000-8000-0000000000d1', 1, '{}')$$, '42501', 'anonymous write');
reset role;
rollback;
select 'PASS: v2 create/update/note/material/technical/customer rules, stale writes, role limits, id-based assignment survives rename, historical names grant nothing, no direct writes, inactive and anonymous denied.';
