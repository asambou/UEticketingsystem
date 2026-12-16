-- Migration 006: staff roles in one table.
--
-- Roles were spelled out in eight database functions, the invitation edge
-- function and the front end. They now live in public.staff_roles, and every
-- check reads that table, so a future role change is one row.
--
-- Roles after this migration: admin, manager, technician, sales,
-- sales_executive, finance, operations_officer. The dispatcher role is
-- removed. Who runs tickets (creates, assigns, closes): admin, manager, sales,
-- operations_officer. Sales executive and finance can view tickets only;
-- technicians update their own. invoice_eligible marks who may later be
-- granted invoice access.
--
-- One transaction. It stops, changing nothing, if any profile or invitation
-- still holds a role it does not know how to map.
begin;

create table public.staff_roles(
  key text primary key check (key ~ '^[a-z_]{3,40}$'),
  label text not null,
  sort integer not null,
  runs_tickets boolean not null,
  invoice_eligible boolean not null
);
insert into public.staff_roles(key, label, sort, runs_tickets, invoice_eligible) values
  ('admin', 'Administrator', 1, true, true),
  ('manager', 'Manager', 2, true, true),
  ('operations_officer', 'Operations officer', 3, true, true),
  ('sales', 'Sales', 4, true, true),
  ('sales_executive', 'Sales executive', 5, false, true),
  ('finance', 'Finance', 6, false, true),
  ('technician', 'Technician', 7, false, false);
alter table public.staff_roles enable row level security;
revoke all on public.staff_roles from anon, authenticated;
grant select on public.staff_roles to authenticated;
create policy staff_read on public.staff_roles for select to authenticated using (public.is_active_staff());

-- Old fixed-list checks go first, so entries can be mapped to new roles.
alter table public.profiles drop constraint profiles_role_check;
alter table public.energy_invitation_queue drop constraint energy_invitation_queue_role_check;

-- Existing dispatcher entries. Decided by the owner: Amina Yatim and Madina
-- Savage become sales executives. Anything else stops the migration.
update public.energy_invitation_queue set role = 'sales_executive', updated_at = now()
where role = 'dispatcher' and email in ('ayaim@unique.gm', 'msavage@unique.gm');
do $$ begin
  if exists (select 1 from public.profiles where role not in (select key from public.staff_roles)) then
    raise exception 'A profile has a role with no mapping: %. Nothing changed.',
      (select string_agg(name || ' (' || role || ')', ', ') from public.profiles where role not in (select key from public.staff_roles));
  end if;
  if exists (select 1 from public.energy_invitation_queue where role not in (select key from public.staff_roles)) then
    raise exception 'An invitation has a role with no mapping: %. Nothing changed.',
      (select string_agg(name || ' (' || role || ')', ', ') from public.energy_invitation_queue where role not in (select key from public.staff_roles));
  end if;
end $$;

-- The tables now check roles against staff_roles.
alter table public.profiles add constraint profiles_role_fkey foreign key (role) references public.staff_roles(key);
alter table public.energy_invitation_queue add constraint energy_invitation_queue_role_fkey foreign key (role) references public.staff_roles(key);

create function public.role_runs_tickets(p_role text) returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select runs_tickets from public.staff_roles where key = p_role), false)
$$;
create function public.role_exists(p_role text) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff_roles where key = p_role)
$$;
revoke all on function public.role_runs_tickets(text), public.role_exists(text) from public, anon, authenticated;

-- Rewrite the role checks inside the existing functions to read the table.
-- Each function is regenerated from its live definition with only the role
-- list replaced, so nothing else in it can drift. Every expected function must
-- change, and none may mention dispatcher afterwards.
do $$
declare
  f text; src text; out text;
  funcs text[] := array[
    'public.energy_stage_invitation(text,text,text,text,boolean)',
    'public.admin_approve_member(text,text,text)',
    'public.admin_update_member(uuid,text,boolean)',
    'public._change_ticket(uuid,integer,jsonb,text,text,text,jsonb)',
    'public.create_ticket(uuid,jsonb)',
    'public.add_ticket_note(uuid,text,text,text,text)',
    'public.record_customer_update(uuid,integer,jsonb)',
    'public.add_ticket_material(uuid,text,numeric)'];
begin
  foreach f in array funcs loop
    src := pg_get_functiondef(f::regprocedure);
    out := replace(src, $q$p_role not in('admin','manager','dispatcher','technician')$q$, 'not public.role_exists(p_role)');
    out := replace(out, $q$a.role not in ('admin','manager','dispatcher')$q$, 'not public.role_runs_tickets(a.role)');
    out := replace(out, $q$a.role in ('admin','manager','dispatcher')$q$, 'public.role_runs_tickets(a.role)');
    out := replace(out, 'Only managers and dispatchers can create tickets', 'Your role cannot create tickets');
    out := replace(out, 'Only dispatchers, managers and administrators record customer updates', 'Your role cannot record customer updates');
    if out = src then raise exception 'Role check not found in %. Nothing changed.', f; end if;
    if out ilike '%dispatcher%' then raise exception 'Role list left in %. Nothing changed.', f; end if;
    execute out;
  end loop;
end $$;

-- No function may still carry the old list.
do $$ begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.prokind = 'f' and pg_get_functiondef(p.oid) ilike '%''dispatcher''%') then
    raise exception 'A function still names the dispatcher role: %. Nothing changed.',
      (select string_agg(p.proname, ', ') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.prokind = 'f' and pg_get_functiondef(p.oid) ilike '%''dispatcher''%');
  end if;
end $$;

commit;
