-- People for the invoicing tests. Abdoulie must exist before 008 so the
-- migration can make him the invoicing owner.
begin;
insert into auth.users(id, email) values
  ('00000000-0000-4000-8000-000000000a01', 'asallah@uniquegroupe.com'),
  ('00000000-0000-4000-8000-000000000a02', 'inv-sales@example.test'),
  ('00000000-0000-4000-8000-000000000a03', 'inv-finance@example.test'),
  ('00000000-0000-4000-8000-000000000a04', 'inv-tech@example.test'),
  ('00000000-0000-4000-8000-000000000a05', 'inv-manager@example.test'),
  ('00000000-0000-4000-8000-000000000a06', 'inv-sales2@example.test')
on conflict (id) do nothing;
insert into public.profiles(id, name, role) values
  ('00000000-0000-4000-8000-000000000a01', 'Abdoulie Sallah', 'admin'),
  ('00000000-0000-4000-8000-000000000a02', 'Aminata Yatim', 'sales'),
  ('00000000-0000-4000-8000-000000000a03', 'Finance One', 'finance'),
  ('00000000-0000-4000-8000-000000000a04', 'Tech One', 'technician'),
  ('00000000-0000-4000-8000-000000000a05', 'Manager One', 'manager'),
  ('00000000-0000-4000-8000-000000000a06', 'Sales Two', 'sales')
on conflict (id) do nothing;
commit;
select 'FIXTURE: invoicing people';
