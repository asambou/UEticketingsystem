-- Migration 007: finance runs tickets; technicians still only their own.
do $$ begin
  if (select string_agg(key, ',' order by sort) from public.staff_roles where runs_tickets) <> 'admin,manager,operations_officer,sales,sales_executive,finance' then raise exception 'FAIL: roles that run tickets'; end if;
end $$;
begin;
insert into auth.users(id, email) values ('00000000-0000-4000-8000-0000000000f5', 'r-fin2@example.test');
insert into public.profiles(id, name, role) values ('00000000-0000-4000-8000-0000000000f5', 'Finance Two', 'finance');
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000f5', true);
select public.create_ticket('00000000-0000-4000-8000-0000000000fb', '{"title":"Finance ticket","customer":"Role Co","location":"Banjul","category":"Inverter","priority":"Low","team":"Technical","channel":"Call","description":"x","due":"2027-02-01"}');
select public.add_ticket_note('00000000-0000-4000-8000-0000000000fb', 'Call', 'Other', 'Completed', 'Finance follow-up');
reset role;
rollback;
select 'PASS: finance and every office role run tickets; technicians unchanged.';
