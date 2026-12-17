-- Migration 017: weekly report part 2 - NAWEC O&M spare parts, monthly O&M,
-- tenders and old debts.
--
-- Each is a register of rows: what is owed (amount and currency), what has
-- been paid so far (one running total, as in the workbook), and the balance.
-- NAWEC spare parts carry a delivery status note; monthly O&M carries the
-- euro amount next to the GMD amount it is paid in; old debts carry
-- quantity, unit price and a category (Commodities or Oil).
-- Every change is kept in sales_account_events with the old and new figures,
-- because the paid total is overwritten. A wrong row is cancelled with a
-- reason, never deleted.
-- Access: the sales_report area of the groups, like the rest of the report.
-- One transaction.
begin;

create table public.sales_accounts(
  id uuid primary key,
  register text not null check (register in ('nawec_spares', 'monthly_om', 'tenders', 'old_debts')),
  entry_date date,
  reference text not null default '' check (length(reference) <= 100),
  customer text not null default '' check (length(customer) <= 200),
  description text not null check (length(btrim(description)) between 1 and 500),
  category text not null default '' check (length(category) <= 60),
  qty numeric check (qty is null or qty > 0),
  unit_price numeric check (unit_price is null or unit_price >= 0),
  amount numeric not null check (amount >= 0),
  currency text not null default 'GMD' check (currency in ('GMD', 'USD', 'EUR')),
  fx_amount numeric check (fx_amount is null or fx_amount >= 0),
  fx_currency text check (fx_currency is null or fx_currency in ('GMD', 'USD', 'EUR')),
  paid numeric not null default 0 check (paid >= 0),
  status text not null default '' check (length(status) <= 300),
  note text not null default '' check (length(note) <= 1000),
  version integer not null default 1,
  recorded_by uuid references public.profiles(id) on delete restrict,
  recorded_by_name text not null,
  created_at timestamptz not null default now(),
  updated_by_name text,
  updated_at timestamptz,
  cancelled boolean not null default false,
  cancelled_reason text not null default ''
);
create index sales_accounts_register_idx on public.sales_accounts(register);

create table public.sales_account_events(
  id bigint generated always as identity primary key,
  account_id uuid not null references public.sales_accounts(id) on delete restrict,
  at timestamptz not null default now(),
  by_name text not null,
  action text not null check (action in ('added', 'changed', 'cancelled')),
  before jsonb,
  after jsonb
);
create index sales_account_events_account_idx on public.sales_account_events(account_id);

alter table public.sales_accounts enable row level security;
alter table public.sales_account_events enable row level security;
revoke all on public.sales_accounts, public.sales_account_events from anon, authenticated;
grant select on public.sales_accounts, public.sales_account_events to authenticated;
create policy report_read on public.sales_accounts for select to authenticated using (public.my_report_level() <> 'none');
create policy report_read on public.sales_account_events for select to authenticated using (public.my_report_level() <> 'none');

-- The figures an event records: what someone would want to see changed.
create function public._account_figures(r public.sales_accounts) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('entry_date', r.entry_date, 'reference', r.reference, 'customer', r.customer, 'description', r.description,
    'amount', r.amount, 'currency', r.currency, 'paid', r.paid, 'status', r.status)
$$;

-- p_row: register, entry_date, reference, customer, description, category,
-- qty, unit_price, amount, currency, fx_amount, fx_currency, paid, status, note.
-- p_version null adds a new row; otherwise it must match the stored version.
-- When qty and unit_price are both given, amount = qty x unit price.
create function public.save_sales_account(p_id uuid, p_version integer, p_row jsonb) returns public.sales_accounts
language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._report_writer(); old public.sales_accounts; r public.sales_accounts;
  reg text := p_row->>'register'; v_qty numeric := nullif(p_row->>'qty', '')::numeric; v_price numeric := nullif(p_row->>'unit_price', '')::numeric;
  amt numeric := nullif(p_row->>'amount', '')::numeric; cur text := coalesce(nullif(p_row->>'currency', ''), 'GMD');
  fxa numeric := nullif(p_row->>'fx_amount', '')::numeric; fxc text := nullif(p_row->>'fx_currency', '');
  pd numeric := coalesce(nullif(p_row->>'paid', '')::numeric, 0); d date := nullif(p_row->>'entry_date', '')::date;
begin
  if reg is null or reg not in ('nawec_spares', 'monthly_om', 'tenders', 'old_debts') then raise exception 'Choose a register'; end if;
  if length(btrim(coalesce(p_row->>'description', ''))) = 0 then raise exception 'Describe what this row is for'; end if;
  if v_qty is not null and v_price is not null then amt := round(v_qty * v_price, 2); end if;
  if amt is null or amt < 0 then raise exception 'Enter the amount (zero or more)'; end if;
  if pd < 0 then raise exception 'The amount paid cannot be negative'; end if;
  if cur not in ('GMD', 'USD', 'EUR') or (fxc is not null and fxc not in ('GMD', 'USD', 'EUR')) then raise exception 'Choose GMD, USD or EUR'; end if;
  if (fxa is null) <> (fxc is null) then raise exception 'Give both the other amount and its currency, or neither'; end if;
  if d is not null and d > current_date + 31 then raise exception 'The date is too far in the future'; end if;
  if p_version is null then
    insert into public.sales_accounts(id, register, entry_date, reference, customer, description, category, qty, unit_price, amount, currency,
      fx_amount, fx_currency, paid, status, note, recorded_by, recorded_by_name)
    values (p_id, reg, d, btrim(coalesce(p_row->>'reference', '')), btrim(coalesce(p_row->>'customer', '')), btrim(p_row->>'description'),
      btrim(coalesce(p_row->>'category', '')), v_qty, v_price, amt, cur, fxa, fxc, pd, btrim(coalesce(p_row->>'status', '')),
      coalesce(p_row->>'note', ''), a.id, a.name)
    returning * into r;
    insert into public.sales_account_events(account_id, by_name, action, after) values (r.id, a.name, 'added', public._account_figures(r));
    return r;
  end if;
  select * into old from public.sales_accounts where id = p_id for update;
  if not found then raise exception 'Row not found' using errcode = 'P0002'; end if;
  if old.version <> p_version then raise exception 'This row changed. Reload it and try again.' using errcode = '40001'; end if;
  if old.cancelled then raise exception 'This row is cancelled'; end if;
  if old.register <> reg then raise exception 'A row cannot move to another register'; end if;
  update public.sales_accounts set entry_date = d, reference = btrim(coalesce(p_row->>'reference', '')), customer = btrim(coalesce(p_row->>'customer', '')),
    description = btrim(p_row->>'description'), category = btrim(coalesce(p_row->>'category', '')), qty = v_qty, unit_price = v_price,
    amount = amt, currency = cur, fx_amount = fxa, fx_currency = fxc, paid = pd, status = btrim(coalesce(p_row->>'status', '')),
    note = coalesce(p_row->>'note', ''), version = version + 1, updated_by_name = a.name, updated_at = now()
  where id = p_id returning * into r;
  insert into public.sales_account_events(account_id, by_name, action, before, after)
  values (r.id, a.name, 'changed', public._account_figures(old), public._account_figures(r));
  return r;
end $$;

create function public.cancel_sales_account(p_id uuid, p_version integer, p_reason text) returns public.sales_accounts
language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._report_writer(); r public.sales_accounts;
begin
  if length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'Say why the row is cancelled'; end if;
  select * into r from public.sales_accounts where id = p_id for update;
  if not found or r.cancelled then raise exception 'Row not found or already cancelled'; end if;
  if r.version <> p_version then raise exception 'This row changed. Reload it and try again.' using errcode = '40001'; end if;
  update public.sales_accounts set cancelled = true, cancelled_reason = btrim(p_reason), version = version + 1, updated_by_name = a.name, updated_at = now()
  where id = p_id returning * into r;
  insert into public.sales_account_events(account_id, by_name, action, before) values (r.id, a.name, 'cancelled', jsonb_build_object('reason', r.cancelled_reason));
  return r;
end $$;

revoke all on function public._account_figures(public.sales_accounts), public.save_sales_account(uuid, integer, jsonb),
  public.cancel_sales_account(uuid, integer, text) from public, anon, authenticated;
grant execute on function public.save_sales_account(uuid, integer, jsonb), public.cancel_sales_account(uuid, integer, text) to authenticated;

alter publication supabase_realtime add table public.sales_accounts;

commit;
select 'migration 017 applied' as result;
