-- Invitation entries as the live database holds them before 006: two
-- dispatchers (the owner decided they become sales executives) and others.
begin;
insert into public.energy_invitation_queue(email, name, role, notes, included) values
  ('ayaim@unique.gm', 'Amina Yatim', 'dispatcher', 'Sales', true),
  ('msavage@unique.gm', 'Madina Savage', 'dispatcher', 'Sales', true),
  ('sbadgie@unique.gm', 'Sheikh Omar Badgie', 'manager', 'Operations', true)
on conflict (email) do nothing;
commit;
select 'FIXTURE: invitation list with two dispatchers';
