-- Migration 013: a new profile joins its role's starting group; a role change does not move it.
begin;
insert into auth.users(id, email) values ('00000000-0000-4000-8000-000000000a20', 'new-sales@example.test');
insert into public.profiles(id, name, role) values ('00000000-0000-4000-8000-000000000a20', 'New Sales', 'sales_executive');
do $$ begin
  if (select string_agg(group_key, ',') from public.group_members where profile_id = '00000000-0000-4000-8000-000000000a20') <> 'sales' then
    raise exception 'FAIL: new sales executive not in Sales'; end if;
  if public.area_level('00000000-0000-4000-8000-000000000a20', 'invoicing') <> 'write' then raise exception 'FAIL: no invoicing through the group'; end if;
end $$;
update public.profiles set role = 'technician' where id = '00000000-0000-4000-8000-000000000a20';
do $$ begin
  if (select string_agg(group_key, ',') from public.group_members where profile_id = '00000000-0000-4000-8000-000000000a20') <> 'sales' then
    raise exception 'FAIL: role change moved groups'; end if;
end $$;
rollback;
select 'PASS: new staff join their role''s starting group; role changes leave groups to the owners.';
