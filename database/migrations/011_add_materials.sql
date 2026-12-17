-- Migration 011: staff who run tickets can add items to the materials list
-- (Materials page, "Add material"). Name must be new; unit must be one of
-- the Units list. Nothing is removed.
begin;

create function public.add_catalogue_item(p_name text, p_unit text)
returns void language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._actor();
begin
  if not public.role_runs_tickets(a.role) then raise exception 'Your role cannot add materials' using errcode = '42501'; end if;
  if length(btrim(coalesce(p_name, ''))) not between 2 and 120 then raise exception 'Give the material a name (2 to 120 characters)'; end if;
  if not exists (select 1 from public.ref_values where list_key = 'unit' and value = p_unit and selectable) then raise exception 'Choose a unit from the list'; end if;
  if exists (select 1 from public.material_catalogue where lower(name) = lower(btrim(p_name))) then raise exception 'That material is already in the list'; end if;
  insert into public.material_catalogue(name, unit, sort)
  values (btrim(p_name), p_unit, coalesce((select max(sort) from public.material_catalogue), 0) + 1);
  insert into public.energy_access_audit(actor, action, detail) values (a.id, 'material_added', jsonb_build_object('name', btrim(p_name), 'unit', p_unit));
end $$;
revoke all on function public.add_catalogue_item(text, text) from public, anon, authenticated;
grant execute on function public.add_catalogue_item(text, text) to authenticated;

commit;
