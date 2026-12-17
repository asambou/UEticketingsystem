-- Alex Sambou's account, as on the live database, before migration 009.
begin;
insert into auth.users(id, email) values ('00000000-0000-4000-8000-000000000a10', 'asambou@unique.gm') on conflict (id) do nothing;
insert into public.profiles(id, name, role) values ('00000000-0000-4000-8000-000000000a10', 'Alex Sambou', 'admin') on conflict (id) do nothing;
commit;
select 'FIXTURE: Alex Sambou';
