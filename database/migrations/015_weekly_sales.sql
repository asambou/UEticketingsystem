-- Migration 015: weekly sales report.
--
-- Cash sales book: one row per cash sale (date, business line, customer,
-- item, quantity, unit price). It replaces the Commodities, Nyamannari and
-- Energy cash sales sheets; the report groups rows into the workbook's
-- weeks (days 1-7, 8-14, 15-21, 22-31) and the month. Nothing is deleted:
-- a wrong row is cancelled with a reason.
-- Imported workbook invoices get the status the "Invoice Tracker" sheet gave
-- them (and the amount paid), so the tracker and the ageing of unpaid
-- invoices are right from the start. New invoices take their status from
-- invoicing itself.
-- Access: the sales_report area of the groups. The invoice tracker and the
-- ageing also need invoice access, as they show invoices.
-- One transaction.
begin;

create table public.sales_business_lines(
  key text primary key check (key ~ '^[a-z][a-z0-9_]{1,30}$'),
  label text not null unique,
  sort integer not null
);
insert into public.sales_business_lines(key, label, sort) values
  ('commodities', 'Commodities', 1), ('nyamannari', 'Nyamannari', 2), ('energy', 'Energy', 3);

create table public.sales_entries(
  id uuid primary key,
  line_key text not null references public.sales_business_lines(key),
  sale_date date not null,
  customer text not null default '' check (length(customer) <= 200),
  item text not null check (length(btrim(item)) between 1 and 300),
  qty numeric not null check (qty > 0),
  unit_price numeric not null check (unit_price >= 0),
  amount numeric not null,
  currency text not null default 'GMD' check (currency in ('GMD', 'USD', 'EUR')),
  note text not null default '' check (length(note) <= 1000),
  recorded_by uuid references public.profiles(id) on delete restrict,
  recorded_by_name text not null,
  created_at timestamptz not null default now(),
  cancelled boolean not null default false,
  cancelled_reason text not null default '',
  cancelled_by_name text
);
create index sales_entries_date_idx on public.sales_entries(sale_date);

alter table public.invoice_documents
  add column workbook_status text check (workbook_status in ('not_sent', 'awaiting_confirmation', 'not_interested', 'paid', 'awaiting_payment', 'part_paid', 'pro_bono')),
  add constraint workbook_status_legacy check (workbook_status is null or legacy);

create function public.my_report_level() returns text
language sql stable security definer set search_path = '' as $$ select public.area_level(auth.uid(), 'sales_report') $$;
alter table public.sales_business_lines enable row level security;
alter table public.sales_entries enable row level security;
revoke all on public.sales_business_lines, public.sales_entries from anon, authenticated;
grant select on public.sales_business_lines, public.sales_entries to authenticated;
create policy report_read on public.sales_business_lines for select to authenticated using (public.my_report_level() <> 'none');
create policy report_read on public.sales_entries for select to authenticated using (public.my_report_level() <> 'none');

create function public._report_writer() returns public.profiles
language plpgsql stable security definer set search_path = '' as $$
declare a public.profiles;
begin
  select * into a from public.profiles where id = auth.uid() and active;
  if not found then raise exception 'Active staff membership required' using errcode = '42501'; end if;
  if public.area_level(a.id, 'sales_report') <> 'write' then raise exception 'You do not have write access to the sales report' using errcode = '42501'; end if;
  return a;
end $$;

create function public.add_sales_entry(p_id uuid, p_line text, p_date date, p_customer text, p_item text, p_qty numeric, p_unit_price numeric,
  p_currency text default 'GMD', p_note text default '') returns public.sales_entries
language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._report_writer(); e public.sales_entries;
begin
  if not exists (select 1 from public.sales_business_lines where key = p_line) then raise exception 'Choose a business line'; end if;
  if p_date is null or p_date > current_date + 1 then raise exception 'Enter the sale date (not in the future)'; end if;
  if length(btrim(coalesce(p_item, ''))) = 0 then raise exception 'Say what was sold'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'Quantity must be more than zero'; end if;
  if p_unit_price is null or p_unit_price < 0 then raise exception 'Enter a unit price of zero or more'; end if;
  if coalesce(p_currency, 'GMD') not in ('GMD', 'USD', 'EUR') then raise exception 'Choose GMD, USD or EUR'; end if;
  insert into public.sales_entries(id, line_key, sale_date, customer, item, qty, unit_price, amount, currency, note, recorded_by, recorded_by_name)
  values (p_id, p_line, p_date, btrim(coalesce(p_customer, '')), btrim(p_item), p_qty, p_unit_price, round(p_qty * p_unit_price, 2),
          coalesce(p_currency, 'GMD'), coalesce(p_note, ''), a.id, a.name)
  returning * into e;
  return e;
end $$;

create function public.cancel_sales_entry(p_id uuid, p_reason text) returns public.sales_entries
language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._report_writer(); e public.sales_entries;
begin
  if length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'Say why the sale is cancelled'; end if;
  update public.sales_entries set cancelled = true, cancelled_reason = btrim(p_reason), cancelled_by_name = a.name
  where id = p_id and not cancelled returning * into e;
  if not found then raise exception 'Sale not found or already cancelled'; end if;
  return e;
end $$;

revoke all on function public.my_report_level(), public._report_writer(),
  public.add_sales_entry(uuid, text, date, text, text, numeric, numeric, text, text), public.cancel_sales_entry(uuid, text)
  from public, anon, authenticated;
grant execute on function public.my_report_level(), public.add_sales_entry(uuid, text, date, text, text, numeric, numeric, text, text),
  public.cancel_sales_entry(uuid, text) to authenticated;

alter publication supabase_realtime add table public.sales_entries;

commit;
