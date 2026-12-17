-- Migration 012: access groups.
--
-- Owner decision: groups replace the per-person invoice access. Each group
-- gives none, read or write per area; a person can be in several groups and
-- the highest level wins. Invoicing owners (Abdoulie Sallah, Alex Sambou)
-- always have write everywhere and are the only ones who manage groups,
-- members and approvers. Approving stays a per-person tick.
--
-- Areas: invoicing, sales_calculator, sales_report. Tickets keep their
-- role rules (office roles run tickets; technicians update their own).
--
-- Starting groups follow the roles: admin and manager -> Management;
-- sales and sales executive -> Sales and business development; finance ->
-- Finance; operations officer -> Operations; technician -> Technical.
-- The migration stops, changing nothing, if anyone who has invoice access
-- today would have less after the move.
--
-- Old per-person grants are kept, unused, as invoice_access_retired.
-- One transaction.
begin;

create table public.access_groups(
  key text primary key check (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  label text not null unique check (length(btrim(label)) between 2 and 60),
  sort integer not null,
  created_at timestamptz not null default now()
);
create table public.group_rights(
  group_key text not null references public.access_groups(key) on delete cascade,
  area text not null check (area in ('invoicing', 'sales_calculator', 'sales_report')),
  level text not null check (level in ('none', 'read', 'write')),
  primary key (group_key, area)
);
create table public.group_members(
  group_key text not null references public.access_groups(key) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  added_by uuid references public.profiles(id) on delete set null,
  added_at timestamptz not null default now(),
  primary key (group_key, profile_id)
);
alter table public.access_groups enable row level security;
alter table public.group_rights enable row level security;
alter table public.group_members enable row level security;
revoke all on public.access_groups, public.group_rights, public.group_members from anon, authenticated;

insert into public.access_groups(key, label, sort) values
  ('management', 'Management', 1),
  ('sales', 'Sales and business development', 2),
  ('finance', 'Finance', 3),
  ('operations', 'Operations', 4),
  ('technical', 'Technical', 5);
insert into public.group_rights(group_key, area, level)
select g, a, l from (values
  ('management', 'invoicing', 'write'), ('management', 'sales_calculator', 'write'), ('management', 'sales_report', 'write'),
  ('sales', 'invoicing', 'write'), ('sales', 'sales_calculator', 'write'), ('sales', 'sales_report', 'write'),
  ('finance', 'invoicing', 'write'), ('finance', 'sales_calculator', 'write'), ('finance', 'sales_report', 'write'),
  ('operations', 'invoicing', 'read'), ('operations', 'sales_calculator', 'write'), ('operations', 'sales_report', 'read'),
  ('technical', 'invoicing', 'none'), ('technical', 'sales_calculator', 'none'), ('technical', 'sales_report', 'none')
) v(g, a, l);
insert into public.group_members(group_key, profile_id)
select case p.role when 'admin' then 'management' when 'manager' then 'management' when 'sales' then 'sales'
                   when 'sales_executive' then 'sales' when 'finance' then 'finance' when 'operations_officer' then 'operations'
                   else 'technical' end, p.id
from public.profiles p;

-- Rights ------------------------------------------------------------------------
create function public.area_level(p_uid uuid, p_area text) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when not exists (select 1 from public.profiles where id = p_uid and active) then 'none'
    when public.invoice_is_owner(p_uid) then 'write'
    else coalesce((
      select case max(case r.level when 'write' then 2 when 'read' then 1 else 0 end) when 2 then 'write' when 1 then 'read' else 'none' end
      from public.group_members m join public.group_rights r on r.group_key = m.group_key and r.area = p_area
      where m.profile_id = p_uid), 'none')
  end
$$;

-- Nobody with invoice access today may have less after the move.
do $$
declare lost text;
begin
  select string_agg(p.name || ' (' || a.level || ')', ', ') into lost
  from public.invoice_access a join public.profiles p on p.id = a.profile_id
  where (case public.area_level(p.id, 'invoicing') when 'write' then 2 when 'read' then 1 else 0 end)
      < (case a.level when 'write' then 2 when 'read' then 1 else 0 end);
  if lost is not null then
    raise exception 'These people would lose invoice access with the starting groups: %. Nothing changed.', lost;
  end if;
end $$;

-- Invoicing now reads its level from the groups.
create or replace function public.invoice_level(p_uid uuid default auth.uid()) returns text
language sql stable security definer set search_path = '' as $$
  select public.area_level(p_uid, 'invoicing')
$$;

create function public.my_rights() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'invoicing', public.area_level(auth.uid(), 'invoicing'),
    'sales_calculator', public.area_level(auth.uid(), 'sales_calculator'),
    'sales_report', public.area_level(auth.uid(), 'sales_report'),
    'owner', public.invoice_is_owner(auth.uid()),
    'groups', coalesce((select jsonb_agg(g.label order by g.sort) from public.group_members m join public.access_groups g on g.key = m.group_key
                        where m.profile_id = auth.uid()), '[]'::jsonb))
$$;

-- Owner tools -------------------------------------------------------------------------
create function public._require_owner() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.invoice_is_owner(auth.uid()) then raise exception 'Only the owners manage groups' using errcode = '42501'; end if;
end $$;

-- Everything the Groups page shows, in one call.
create function public.access_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public._require_owner();
  return jsonb_build_object(
    'groups', (select coalesce(jsonb_agg(jsonb_build_object('key', g.key, 'label', g.label,
        'rights', (select coalesce(jsonb_object_agg(r.area, r.level), '{}'::jsonb) from public.group_rights r where r.group_key = g.key))
        order by g.sort), '[]'::jsonb) from public.access_groups g),
    'people', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'role', p.role,
        'groups', (select coalesce(jsonb_agg(m.group_key), '[]'::jsonb) from public.group_members m where m.profile_id = p.id),
        'approver', exists (select 1 from public.invoice_approvers v where v.profile_id = p.id),
        'owner', public.invoice_is_owner(p.id),
        'invoicing', public.area_level(p.id, 'invoicing')) order by p.name), '[]'::jsonb)
      from public.profiles p where p.active));
end $$;

create function public.create_access_group(p_label text) returns text
language plpgsql security definer set search_path = '' as $$
declare k text;
begin
  perform public._require_owner();
  if length(btrim(coalesce(p_label, ''))) not between 2 and 60 then raise exception 'Give the group a name (2 to 60 characters)'; end if;
  if exists (select 1 from public.access_groups where lower(label) = lower(btrim(p_label))) then raise exception 'A group with that name already exists'; end if;
  k := left(trim(both '_' from regexp_replace(lower(btrim(p_label)), '[^a-z0-9]+', '_', 'g')), 30);
  if k !~ '^[a-z]' then k := 'g_' || k; end if;
  while exists (select 1 from public.access_groups where key = k) loop k := k || '_2'; end loop;
  insert into public.access_groups(key, label, sort) values (k, btrim(p_label), coalesce((select max(sort) from public.access_groups), 0) + 1);
  insert into public.group_rights(group_key, area, level)
  select k, a, 'none' from unnest(array['invoicing', 'sales_calculator', 'sales_report']) a;
  insert into public.energy_access_audit(actor, action, detail) values (auth.uid(), 'group_created', jsonb_build_object('group', k, 'label', btrim(p_label)));
  return k;
end $$;

create function public.set_group_right(p_group text, p_area text, p_level text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public._require_owner();
  if not exists (select 1 from public.access_groups where key = p_group) then raise exception 'Group not found'; end if;
  if p_area not in ('invoicing', 'sales_calculator', 'sales_report') then raise exception 'Unknown area'; end if;
  if p_level not in ('none', 'read', 'write') then raise exception 'Access must be none, read or write'; end if;
  insert into public.group_rights(group_key, area, level) values (p_group, p_area, p_level)
  on conflict (group_key, area) do update set level = excluded.level;
  -- An approver who no longer has invoice access stops being an approver.
  delete from public.invoice_approvers v where public.area_level(v.profile_id, 'invoicing') = 'none';
  insert into public.energy_access_audit(actor, action, detail) values (auth.uid(), 'group_right', jsonb_build_object('group', p_group, 'area', p_area, 'level', p_level));
end $$;

create function public.set_group_member(p_group text, p_profile uuid, p_member boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public._require_owner();
  if not exists (select 1 from public.access_groups where key = p_group) then raise exception 'Group not found'; end if;
  if not exists (select 1 from public.profiles where id = p_profile and active) then raise exception 'Choose an active staff member'; end if;
  if p_member then
    insert into public.group_members(group_key, profile_id, added_by) values (p_group, p_profile, auth.uid()) on conflict do nothing;
  else
    delete from public.group_members where group_key = p_group and profile_id = p_profile;
    delete from public.invoice_approvers v where v.profile_id = p_profile and public.area_level(p_profile, 'invoicing') = 'none';
  end if;
  insert into public.energy_access_audit(actor, subject, action, detail) values (auth.uid(), p_profile, 'group_member', jsonb_build_object('group', p_group, 'member', p_member));
end $$;

create function public.set_invoice_approver(p_profile uuid, p_approver boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public._require_owner();
  if public.invoice_is_owner(p_profile) then raise exception 'Owners always approve'; end if;
  if not exists (select 1 from public.profiles where id = p_profile and active) then raise exception 'Choose an active staff member'; end if;
  if p_approver then
    if public.area_level(p_profile, 'invoicing') = 'none' then raise exception 'An approver needs invoice access through a group first'; end if;
    insert into public.invoice_approvers(profile_id, added_by) values (p_profile, auth.uid()) on conflict do nothing;
  else
    delete from public.invoice_approvers where profile_id = p_profile;
  end if;
  insert into public.energy_access_audit(actor, subject, action, detail) values (auth.uid(), p_profile, 'invoice_approver', jsonb_build_object('approver', p_approver));
end $$;

-- Retire the per-person grants.
drop function public.set_invoice_access(uuid, text, boolean);
drop function public.list_invoice_people();
alter table public.invoice_access rename to invoice_access_retired;

revoke all on function public.area_level(uuid, text), public.my_rights(), public._require_owner(), public.access_overview(),
  public.create_access_group(text), public.set_group_right(text, text, text), public.set_group_member(text, uuid, boolean),
  public.set_invoice_approver(uuid, boolean) from public, anon, authenticated;
grant execute on function public.my_rights(), public.access_overview(), public.create_access_group(text),
  public.set_group_right(text, text, text), public.set_group_member(text, uuid, boolean), public.set_invoice_approver(uuid, boolean)
  to authenticated;

commit;
