-- Migration 013: new staff join their role's starting group.
-- Each role names a starting group (the same mapping migration 012 used).
-- When a staff profile is created, the person is added to that group.
-- Later role changes do not move anyone between groups: owners decide that
-- on the Groups page.
begin;

alter table public.staff_roles add column default_group text references public.access_groups(key) on delete set null;
update public.staff_roles set default_group = case key
  when 'admin' then 'management' when 'manager' then 'management'
  when 'sales' then 'sales' when 'sales_executive' then 'sales'
  when 'finance' then 'finance' when 'operations_officer' then 'operations'
  when 'technician' then 'technical' end
where key in ('admin', 'manager', 'sales', 'sales_executive', 'finance', 'operations_officer', 'technician');
do $$ begin
  if exists (select 1 from public.staff_roles where default_group is null) then
    raise exception 'A role has no starting group. Nothing changed.';
  end if;
end $$;

create function public._join_default_group() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.group_members(group_key, profile_id)
  select r.default_group, new.id from public.staff_roles r
  where r.key = new.role and r.default_group is not null
  on conflict do nothing;
  return new;
end $$;
revoke all on function public._join_default_group() from public, anon, authenticated;
create trigger profiles_join_default_group after insert on public.profiles
for each row execute function public._join_default_group();

commit;
