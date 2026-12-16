-- Migration 006: roles come from staff_roles and every check reads it.
do $$ begin
  if (select string_agg(key, ',' order by sort) from public.staff_roles) <> 'admin,manager,operations_officer,sales,sales_executive,finance,technician' then raise exception 'FAIL: role list'; end if;
  if (select string_agg(role, ',' order by email) from public.energy_invitation_queue where email in ('ayaim@unique.gm','msavage@unique.gm')) <> 'sales,sales' then raise exception 'FAIL: dispatcher invitations not mapped'; end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' and pg_get_functiondef(p.oid) ilike '%''dispatcher''%') then raise exception 'FAIL: a function still names dispatcher'; end if;
  if has_function_privilege('authenticated', 'public.role_runs_tickets(text)', 'execute') then raise exception 'FAIL: role helper callable through the API'; end if;
end $$;

begin;
insert into auth.users(id, email) values
  ('00000000-0000-4000-8000-0000000000f1', 'r-sales@example.test'), ('00000000-0000-4000-8000-0000000000f2', 'r-ops@example.test'),
  ('00000000-0000-4000-8000-0000000000f3', 'r-exec@example.test'), ('00000000-0000-4000-8000-0000000000f4', 'r-fin@example.test');
insert into public.profiles(id, name, role) values
  ('00000000-0000-4000-8000-0000000000f1', 'Role Sales', 'sales'), ('00000000-0000-4000-8000-0000000000f2', 'Role Ops', 'operations_officer'),
  ('00000000-0000-4000-8000-0000000000f3', 'Role Exec', 'sales_executive'), ('00000000-0000-4000-8000-0000000000f4', 'Role Finance', 'finance');
create function pg_temp.expect_fail(p_sql text, p_state text, p_label text) returns void language plpgsql as $f$
begin
  execute p_sql;
  raise exception 'FAIL: % was allowed', p_label;
exception when others then
  if sqlerrm like 'FAIL:%' then raise; end if;
  if p_state is not null and sqlstate <> p_state then raise exception 'FAIL: % raised % (%) instead of %', p_label, sqlstate, sqlerrm, p_state; end if;
end $f$;
grant execute on function pg_temp.expect_fail(text, text, text) to authenticated;
set local role authenticated;
-- Sales and operations officers run tickets.
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000f1', true);
select public.create_ticket('00000000-0000-4000-8000-0000000000f9', '{"title":"Sales ticket","customer":"Role Co","location":"Banjul","category":"Inverter","priority":"Low","team":"Technical","channel":"Call","description":"x","due":"2027-02-01"}');
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000f2', true);
select public.update_ticket('00000000-0000-4000-8000-0000000000f9', 1, '{"priority":"High","assignee_id":"00000000-0000-4000-8000-0000000000a2"}');
select public.record_customer_update('00000000-0000-4000-8000-0000000000f9', 2, '{"type":"Call","contact":"","followup":"No","due":"","escalation":"No","satisfaction":"Not Yet Confirmed","status":"Assigned","resolution":"","notes":"Called","next_action":"Visit","manager_notes":""}');
-- Sales executives run tickets too.
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000f3', true);
select public.update_ticket('00000000-0000-4000-8000-0000000000f9', 3, '{"priority":"Low"}');
select public.create_ticket('00000000-0000-4000-8000-0000000000fa', '{"title":"Exec ticket","customer":"Role Co","location":"Banjul","category":"Inverter","priority":"Low","team":"Technical","channel":"Call","description":"x","due":"2027-02-01"}');
-- Finance can read but not run tickets.
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000f4', true);
do $$ begin if not exists (select 1 from public.tickets where id = '00000000-0000-4000-8000-0000000000f9') then raise exception 'FAIL: finance cannot read tickets'; end if; end $$;
select pg_temp.expect_fail($$select public.create_ticket(gen_random_uuid(), '{"title":"x","customer":"x","location":"x","category":"Inverter","priority":"Low","team":"Technical","channel":"Call","description":"x","due":"2027-02-01"}')$$, '42501', 'finance creating');
select pg_temp.expect_fail($$select public.update_ticket('00000000-0000-4000-8000-0000000000f9', 4, '{"priority":"High"}')$$, '42501', 'finance updating');
select pg_temp.expect_fail($$select public.add_ticket_note('00000000-0000-4000-8000-0000000000f9', 'Call', 'Other', 'Completed', 'x')$$, '42501', 'finance adding a note');
select pg_temp.expect_fail($$select public.record_customer_update('00000000-0000-4000-8000-0000000000f9', 4, '{}')$$, '42501', 'finance customer update');
-- Admin member and invitation functions accept the new roles and refuse the old one.
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a9', true);
reset role;
insert into auth.users(id, email) values ('00000000-0000-4000-8000-0000000000aa', 'r-admin@example.test');
insert into public.profiles(id, name, role) values ('00000000-0000-4000-8000-0000000000aa', 'Role Admin', 'admin');
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000aa', true);
select public.energy_stage_invitation('new.finance@example.test', 'New Finance', 'finance', '', true);
select public.admin_update_member('00000000-0000-4000-8000-0000000000f4', 'operations_officer', true);
select pg_temp.expect_fail($$select public.energy_stage_invitation('old@example.test', 'Old Role', 'dispatcher', '', true)$$, null, 'staging the dispatcher role');
select pg_temp.expect_fail($$select public.admin_update_member('00000000-0000-4000-8000-0000000000f4', 'dispatcher', true)$$, null, 'giving the dispatcher role');
reset role;
do $$ begin
  if (select role from public.profiles where id = '00000000-0000-4000-8000-0000000000f4') <> 'operations_officer' then raise exception 'FAIL: role change'; end if;
  if (select role from public.energy_invitation_queue where email = 'new.finance@example.test') <> 'finance' then raise exception 'FAIL: staging finance'; end if;
end $$;
rollback;
select 'PASS: roles come from staff_roles; dispatchers mapped to sales as decided; sales, sales executives and operations officers run tickets; finance reads only; member and invitation functions accept the new roles and refuse dispatcher.';
