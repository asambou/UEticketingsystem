-- Migration 019: details on each store - who is in charge, how to reach
-- them, where it is, and when it is open. All optional, plain text: the
-- person in charge need not have an account. Set with
-- save_stock_store_details by anyone with stock write access.
-- Safe to run again.
begin;

alter table public.stock_stores
  add column if not exists location text not null default '' check (length(location) <= 200),
  add column if not exists keeper_name text not null default '' check (length(keeper_name) <= 120),
  add column if not exists keeper_email text not null default '' check (keeper_email = '' or keeper_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  add column if not exists phone text not null default '' check (length(phone) <= 40),
  add column if not exists hours text not null default '' check (length(hours) <= 120);

create or replace function public.save_stock_store_details(p_id uuid, p_location text, p_keeper_name text, p_keeper_email text, p_phone text, p_hours text)
returns public.stock_stores language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._stock_writer(); s public.stock_stores; email text := lower(btrim(coalesce(p_keeper_email, '')));
begin
  if email <> '' and email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'That email address does not look right'; end if;
  if length(btrim(coalesce(p_location, ''))) > 200 or length(btrim(coalesce(p_keeper_name, ''))) > 120
     or length(btrim(coalesce(p_phone, ''))) > 40 or length(btrim(coalesce(p_hours, ''))) > 120 then
    raise exception 'One of the details is too long'; end if;
  update public.stock_stores set location = btrim(coalesce(p_location, '')), keeper_name = btrim(coalesce(p_keeper_name, '')), keeper_email = email,
    phone = btrim(coalesce(p_phone, '')), hours = btrim(coalesce(p_hours, ''))
  where id = p_id returning * into s;
  if not found then raise exception 'Store not found'; end if;
  return s;
end $$;
revoke all on function public.save_stock_store_details(uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.save_stock_store_details(uuid, text, text, text, text, text) to authenticated;

commit;
select 'migration 019 applied' as result;
