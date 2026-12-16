-- Migration 009: more than one invoicing owner.
-- Owner decision: Alex Sambou (developer, asambou@unique.gm) has the same
-- full invoicing rights as Abdoulie Sallah: read and write, approve, give
-- access, choose approvers, letterhead and stamp. Nobody, owners included,
-- approves a document they prepared.
-- Owners are rows in invoice_owners; invoice_settings.owner_id stays as the
-- original owner for reference. Every function that checked owner_id is
-- rewritten to call invoice_is_owner(); the migration stops if any is missed.
-- One transaction.
begin;

create table public.invoice_owners(
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.invoice_owners enable row level security;
revoke all on public.invoice_owners from anon, authenticated;

insert into public.invoice_owners(profile_id)
select owner_id from public.invoice_settings where owner_id is not null;
insert into public.invoice_owners(profile_id)
select p.id from public.profiles p join auth.users u on u.id = p.id where lower(u.email) = 'asambou@unique.gm'
on conflict do nothing;
do $$ begin
  if (select count(*) from public.invoice_owners) <> 2 then
    raise exception 'Expected two invoicing owners (Abdoulie Sallah and Alex Sambou). Nothing changed.';
  end if;
end $$;

create function public.invoice_is_owner(p_uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_uid is not null and exists (select 1 from public.invoice_owners where profile_id = p_uid)
$$;
revoke all on function public.invoice_is_owner(uuid) from public, anon, authenticated;
grant execute on function public.invoice_is_owner(uuid) to authenticated;

-- Rewrite each owner check. Every pattern must be found, and afterwards no
-- function may still read owner_id.
do $$
declare
  r record; src text; out text;
  rules text[][] := array[
    ['p.id = (select owner_id from public.invoice_settings)', 'public.invoice_is_owner(p.id)'],
    ['p_uid = (select owner_id from public.invoice_settings)', 'public.invoice_is_owner(p_uid)'],
    ['auth.uid() is not null and auth.uid() = (select owner_id from public.invoice_settings)', 'public.invoice_is_owner(auth.uid())'],
    ['auth.uid() is distinct from (select owner_id from public.invoice_settings)', 'not public.invoice_is_owner(auth.uid())'],
    ['declare owner uuid := (select owner_id from public.invoice_settings); ', 'declare '],
    ['auth.uid() is distinct from owner then', 'not public.invoice_is_owner(auth.uid()) then'],
    ['if p_profile = owner then raise exception ''The owner always has full access''', 'if public.invoice_is_owner(p_profile) then raise exception ''Owners always have full access''']
  ];
  hits int[] := array[0, 0, 0, 0, 0, 0, 0];
  i int;
begin
  for r in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.prokind = 'f' and p.proname <> 'invoice_is_owner'
             and pg_get_functiondef(p.oid) like '%owner_id from public.invoice_settings%' loop
    src := pg_get_functiondef(r.oid);
    out := src;
    for i in 1 .. array_length(rules, 1) loop
      if position(rules[i][1] in out) > 0 then
        hits[i] := hits[i] + 1;
        out := replace(out, rules[i][1], rules[i][2]);
      end if;
    end loop;
    execute out;
  end loop;
  for i in 1 .. array_length(rules, 1) loop
    if hits[i] = 0 then raise exception 'Owner check not found: %. Nothing changed.', rules[i][1]; end if;
  end loop;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.prokind = 'f' and pg_get_functiondef(p.oid) like '%owner_id from public.invoice_settings%') then
    raise exception 'A function still checks a single owner. Nothing changed.';
  end if;
end $$;

commit;
