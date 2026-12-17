-- Migration 012: access groups replace per-person invoice access.
create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', p::text, false); end $$;
create or replace function pg_temp.refused(p_sql text, p_like text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'FAIL: expected refusal: %', p_sql;
exception when others then
  if sqlerrm like 'FAIL:%' then raise; end if;
  if sqlerrm not like p_like then raise exception 'FAIL: wrong refusal for %: %', p_sql, sqlerrm; end if;
end $$;

-- Starting members follow the roles.
do $$ begin
  if (select string_agg(m.group_key, ',' order by m.group_key) from public.group_members m where m.profile_id in
      ('00000000-0000-4000-8000-000000000a02', '00000000-0000-4000-8000-000000000a03', '00000000-0000-4000-8000-000000000a04', '00000000-0000-4000-8000-000000000a05'))
     <> 'finance,management,sales,technical' then raise exception 'FAIL: starting members'; end if;
  if to_regclass('public.invoice_access') is not null or to_regclass('public.invoice_access_retired') is null then raise exception 'FAIL: per-person grants not retired'; end if;
end $$;

set role authenticated;
-- Levels come from groups: finance now writes, technicians see nothing, owners write.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a03');
do $$ begin
  if public.my_rights() - 'groups' <> '{"invoicing": "write", "sales_calculator": "write", "sales_report": "write", "owner": false}'::jsonb then raise exception 'FAIL: finance rights %', public.my_rights(); end if;
  if public.my_rights()->'groups' <> '["Finance"]'::jsonb then raise exception 'FAIL: finance groups'; end if;
end $$;
select pg_temp.refused($q$select public.access_overview()$q$, 'Only the owners manage groups');
select pg_temp.refused($q$select public.set_group_right('finance', 'invoicing', 'none')$q$, 'Only the owners manage groups');
select pg_temp.as_user('00000000-0000-4000-8000-000000000a04');
do $$ begin
  if public.my_invoice_rights()->>'level' <> 'none' then raise exception 'FAIL: technician has invoicing'; end if;
  if exists (select 1 from public.invoice_documents) then raise exception 'FAIL: technician reads invoices'; end if;
end $$;

-- Owners manage groups, rights, members and approvers.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a01');
do $$ declare k text; o jsonb; begin
  o := public.access_overview();
  if jsonb_array_length(o->'groups') <> 5 then raise exception 'FAIL: five groups'; end if;
  perform public.set_invoice_approver('00000000-0000-4000-8000-000000000a03', true);
  -- Taking finance's invoice access away also removes its approver tick.
  perform public.set_group_right('finance', 'invoicing', 'none');
  if (select (x->>'approver')::boolean from jsonb_array_elements(public.access_overview()->'people') x where x->>'id' = '00000000-0000-4000-8000-000000000a03') then raise exception 'FAIL: approver kept without access'; end if;
  perform public.set_group_right('finance', 'invoicing', 'write');
  k := public.create_access_group('Field supervisors');
  if k <> 'field_supervisors' then raise exception 'FAIL: group key %', k; end if;
  perform public.set_group_right(k, 'invoicing', 'read');
  perform public.set_group_member(k, '00000000-0000-4000-8000-000000000a04', true);
end $$;
select pg_temp.refused($q$select public.create_access_group('field SUPERVISORS')$q$, 'A group with that name already exists');
select pg_temp.refused($q$select public.set_group_right('finance', 'payroll', 'write')$q$, 'Unknown area');
select pg_temp.refused($q$select public.set_invoice_approver('00000000-0000-4000-8000-000000000a10', false)$q$, 'Owners always approve');
-- The technician now reads invoices through the new group; removing them takes it away.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a04');
do $$ begin if public.my_invoice_rights()->>'level' <> 'read' then raise exception 'FAIL: group read not applied'; end if; end $$;
select pg_temp.as_user('00000000-0000-4000-8000-000000000a01');
select public.set_group_member('field_supervisors', '00000000-0000-4000-8000-000000000a04', false);
select pg_temp.refused($q$select public.set_invoice_approver('00000000-0000-4000-8000-000000000a04', true)$q$, 'An approver needs invoice access%');
reset role;
do $$ begin
  if (select count(*) from public.energy_access_audit where action in ('group_right', 'group_member', 'group_created', 'invoice_approver')) < 6 then raise exception 'FAIL: audit'; end if;
end $$;
select 'PASS: groups give access per area; owners manage groups, members and approvers.';
