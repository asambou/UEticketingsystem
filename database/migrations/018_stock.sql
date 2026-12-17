-- Migration 018: stock, held in several stores, with an ID on every unit.
--
-- Products: what is stocked (energy materials and commodities). Products
-- counted "by unit" (panels, inverters, batteries) get one stock ID per unit,
-- like a serial; bulk products (cable, lugs, rice) get one stock ID per batch
-- received. Every item on the materials list becomes a product, and new
-- materials do too.
-- Stores: where stock is kept. "Main store" is created here.
-- Moves: every change to stock is a move of a quantity of one stock ID from
-- a store, into a store, or both (a transfer). What is in each store is the
-- sum of the moves. Nothing is deleted; a mistake is corrected by a count
-- adjustment or a return.
--
-- What takes stock out, once per ID:
--   * the store admin: issue to a ticket, other issue, transfer, count;
--   * a ticket: stock IDs marked as used on it (by whoever can update it);
--   * an approved invoice: lines whose ID column holds stock IDs. If a unit
--     already went out on a ticket it is not taken again, only marked billed.
--   * a cash sale recorded with stock IDs.
-- Cancelling the invoice or the sale puts the stock back. An approved
-- invoice is never blocked by stock: a stock ID with nothing left is written
-- to stock_warnings for the store admin instead.
-- Automatic moves take stock from the main store first, then wherever the
-- ID is.
-- Access: a new "stock" area in the groups. The new group "Stores and
-- logistics" has write access; Management and Operations write; Finance,
-- Sales and Technical read. Owners change this on the Groups page.
-- One transaction.
begin;

-- Access ------------------------------------------------------------------------------
alter table public.group_rights drop constraint group_rights_area_check;
alter table public.group_rights add constraint group_rights_area_check check (area in ('invoicing', 'sales_calculator', 'sales_report', 'stock'));
insert into public.access_groups(key, label, sort)
values ('stores', 'Stores and logistics', coalesce((select max(sort) from public.access_groups), 0) + 1)
on conflict (key) do nothing;
insert into public.group_rights(group_key, area, level)
select g.key, a.area, 'none' from public.access_groups g cross join (values ('invoicing'), ('sales_calculator'), ('sales_report')) a(area)
where g.key = 'stores' on conflict do nothing;
insert into public.group_rights(group_key, area, level)
select g.key, 'stock', case g.key when 'management' then 'write' when 'operations' then 'write' when 'stores' then 'write'
                                  when 'finance' then 'read' when 'sales' then 'read' when 'technical' then 'read' else 'none' end
from public.access_groups g on conflict (group_key, area) do nothing;

create or replace function public.my_rights() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'invoicing', public.area_level(auth.uid(), 'invoicing'),
    'sales_calculator', public.area_level(auth.uid(), 'sales_calculator'),
    'sales_report', public.area_level(auth.uid(), 'sales_report'),
    'stock', public.area_level(auth.uid(), 'stock'),
    'owner', public.invoice_is_owner(auth.uid()),
    'groups', coalesce((select jsonb_agg(g.label order by g.sort) from public.group_members m join public.access_groups g on g.key = m.group_key
                        where m.profile_id = auth.uid()), '[]'::jsonb))
$$;

create or replace function public.create_access_group(p_label text) returns text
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
  select k, a, 'none' from unnest(array['invoicing', 'sales_calculator', 'sales_report', 'stock']) a;
  insert into public.energy_access_audit(actor, action, detail) values (auth.uid(), 'group_created', jsonb_build_object('group', k, 'label', btrim(p_label)));
  return k;
end $$;

create or replace function public.set_group_right(p_group text, p_area text, p_level text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public._require_owner();
  if not exists (select 1 from public.access_groups where key = p_group) then raise exception 'Group not found'; end if;
  if p_area not in ('invoicing', 'sales_calculator', 'sales_report', 'stock') then raise exception 'Unknown area'; end if;
  if p_level not in ('none', 'read', 'write') then raise exception 'Access must be none, read or write'; end if;
  insert into public.group_rights(group_key, area, level) values (p_group, p_area, p_level)
  on conflict (group_key, area) do update set level = excluded.level;
  -- An approver who no longer has invoice access stops being an approver.
  delete from public.invoice_approvers v where public.area_level(v.profile_id, 'invoicing') = 'none';
  insert into public.energy_access_audit(actor, action, detail) values (auth.uid(), 'group_right', jsonb_build_object('group', p_group, 'area', p_area, 'level', p_level));
end $$;

create function public.my_stock_level() returns text
language sql stable security definer set search_path = '' as $$ select public.area_level(auth.uid(), 'stock') $$;

-- Tables -------------------------------------------------------------------------------
create table public.stock_stores(
  id uuid primary key,
  name text not null check (length(btrim(name)) between 2 and 80),
  is_main boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index stock_stores_name_idx on public.stock_stores(lower(name));
create unique index stock_stores_main_idx on public.stock_stores(is_main) where is_main;
insert into public.stock_stores(id, name, is_main) values ('5a0c0000-0000-4000-8000-000000000001', 'Main store', true);

create table public.stock_products(
  id uuid primary key,
  name text not null check (length(btrim(name)) between 2 and 120),
  unit text not null check (length(btrim(unit)) between 1 and 30),
  category text not null check (category in ('energy', 'commodities')),
  tracking text not null check (tracking in ('unit', 'batch')),
  catalogue_name text unique references public.material_catalogue(name) on update cascade,
  reorder_level numeric not null default 0 check (reorder_level >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index stock_products_name_idx on public.stock_products(lower(name));

create sequence public.stock_code_seq;
create table public.stock_lots(
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^UG[0-9]{6,}$'),
  product_id uuid not null references public.stock_products(id) on delete restrict,
  qty_received numeric not null check (qty_received > 0),
  unit_cost numeric check (unit_cost is null or unit_cost >= 0),
  serial text not null default '' check (length(serial) <= 100),
  supplier text not null default '' check (length(supplier) <= 200),
  received_at timestamptz not null default now(),
  received_by_name text not null
);
create index stock_lots_product_idx on public.stock_lots(product_id);

create table public.stock_moves(
  id bigint generated always as identity primary key,
  lot_id uuid not null references public.stock_lots(id) on delete restrict,
  kind text not null check (kind in ('receive', 'transfer', 'ticket', 'issue', 'invoice', 'cash_sale', 'count', 'return')),
  qty numeric not null check (qty > 0),
  from_store uuid references public.stock_stores(id),
  to_store uuid references public.stock_stores(id),
  ticket_id uuid references public.tickets(id) on delete restrict,
  document_id uuid references public.invoice_documents(id) on delete restrict,
  sales_entry_id uuid references public.sales_entries(id) on delete restrict,
  billed_document_id uuid references public.invoice_documents(id) on delete restrict,
  returned_by_move bigint references public.stock_moves(id),
  note text not null default '' check (length(note) <= 500),
  by_id uuid references public.profiles(id) on delete restrict,
  by_name text not null,
  at timestamptz not null default now(),
  check (from_store is not null or to_store is not null),
  check (from_store is distinct from to_store)
);
create index stock_moves_lot_idx on public.stock_moves(lot_id);

create table public.stock_warnings(
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  code text not null,
  document_id uuid references public.invoice_documents(id) on delete restrict,
  message text not null,
  resolved boolean not null default false,
  resolved_by_name text
);

alter table public.ticket_materials add column lot_id uuid references public.stock_lots(id) on delete restrict;

-- Every material becomes a product; units counted one by one get an ID each.
insert into public.stock_products(id, name, unit, category, tracking, catalogue_name)
select gen_random_uuid(), c.name, c.unit, 'energy', case when c.unit = 'Unit' then 'unit' else 'batch' end, c.name
from public.material_catalogue c where not exists (select 1 from public.stock_products p where lower(p.name) = lower(c.name));

create function public._catalogue_to_stock() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.stock_products where lower(name) = lower(new.name)) then
    insert into public.stock_products(id, name, unit, category, tracking, catalogue_name)
    values (gen_random_uuid(), new.name, new.unit, 'energy', case when new.unit = 'Unit' then 'unit' else 'batch' end, new.name);
  end if;
  return new;
end $$;
create trigger material_catalogue_to_stock after insert on public.material_catalogue for each row execute function public._catalogue_to_stock();

-- Read access --------------------------------------------------------------------------
alter table public.stock_stores enable row level security;
alter table public.stock_products enable row level security;
alter table public.stock_lots enable row level security;
alter table public.stock_moves enable row level security;
alter table public.stock_warnings enable row level security;
revoke all on public.stock_stores, public.stock_products, public.stock_lots, public.stock_moves, public.stock_warnings from anon, authenticated;
revoke all on sequence public.stock_code_seq from anon, authenticated;
grant select on public.stock_stores, public.stock_products, public.stock_lots, public.stock_moves, public.stock_warnings to authenticated;
create policy stock_read on public.stock_stores for select to authenticated using (public.my_stock_level() <> 'none');
create policy stock_read on public.stock_products for select to authenticated using (public.my_stock_level() <> 'none');
create policy stock_read on public.stock_lots for select to authenticated using (public.my_stock_level() <> 'none');
create policy stock_read on public.stock_moves for select to authenticated using (public.my_stock_level() <> 'none');
create policy stock_read on public.stock_warnings for select to authenticated using (public.my_stock_level() <> 'none');

-- Helpers ------------------------------------------------------------------------------
create function public._stock_writer() returns public.profiles
language plpgsql stable security definer set search_path = '' as $$
declare a public.profiles;
begin
  select * into a from public.profiles where id = auth.uid() and active;
  if not found then raise exception 'Active staff membership required' using errcode = '42501'; end if;
  if public.area_level(a.id, 'stock') <> 'write' then raise exception 'You do not have write access to stock' using errcode = '42501'; end if;
  return a;
end $$;

-- What one stock ID holds in one store (null store: in all stores).
create function public._lot_left(p_lot uuid, p_store uuid default null) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(case when to_store is not null and (p_store is null or to_store = p_store) then qty else 0 end), 0)
       - coalesce(sum(case when from_store is not null and (p_store is null or from_store = p_store) then qty else 0 end), 0)
  from public.stock_moves where lot_id = p_lot
$$;

-- "UG000012, UG000014-UG000016" -> {UG000012, UG000014, UG000015, UG000016}
create function public._stock_codes(p_text text) returns text[]
language plpgsql immutable set search_path = '' as $$
declare part text; m text[]; out text[] := '{}'; i bigint; w int;
begin
  foreach part in array regexp_split_to_array(upper(btrim(coalesce(p_text, ''))), '[\s,;/]+') loop
    continue when part = '';
    m := regexp_match(part, '^UG([0-9]{6,})(?:-(?:UG)?([0-9]{6,}))?$');
    if m is null then raise exception '% is not a stock ID (stock IDs look like UG000123)', part; end if;
    if m[2] is null then out := out || part; continue; end if;
    if m[2]::bigint < m[1]::bigint or m[2]::bigint - m[1]::bigint > 199 then raise exception 'The range % is not valid (at most 200 IDs)', part; end if;
    w := length(m[1]);
    for i in m[1]::bigint .. m[2]::bigint loop out := out || ('UG' || lpad(i::text, w, '0')); end loop;
  end loop;
  if array_length(out, 1) > 200 then raise exception 'At most 200 stock IDs at a time'; end if;
  return out;
end $$;

-- Takes p_qty of one stock ID out, main store first, then other stores.
-- Returns what could not be taken (0 when all of it was there).
create function public._take_lot(l public.stock_lots, p_qty numeric, p_kind text, a public.profiles, p_note text,
  p_ticket uuid default null, p_doc uuid default null, p_sale uuid default null) returns numeric
language plpgsql security definer set search_path = '' as $$
declare s record; left_here numeric; take numeric; need numeric := p_qty;
begin
  for s in select st.id from public.stock_stores st order by st.is_main desc, st.name loop
    exit when need <= 0;
    left_here := public._lot_left(l.id, s.id);
    continue when left_here <= 0;
    take := least(left_here, need);
    insert into public.stock_moves(lot_id, kind, qty, from_store, ticket_id, document_id, sales_entry_id, note, by_id, by_name)
    values (l.id, p_kind, take, s.id, p_ticket, p_doc, p_sale, coalesce(p_note, ''), a.id, a.name);
    need := need - take;
  end loop;
  return need;
end $$;

-- Checks a list of stock IDs before a manual use: all exist, units have
-- one each, a batch has enough. p_qty applies to a single batch ID.
create function public._lots_for_use(p_codes text, p_qty numeric) returns table(lot public.stock_lots, qty numeric)
language plpgsql stable security definer set search_path = '' as $$
declare c text; l public.stock_lots; p public.stock_products; codes text[] := public._stock_codes(p_codes); left_all numeric;
begin
  if coalesce(array_length(codes, 1), 0) = 0 then raise exception 'Enter at least one stock ID'; end if;
  foreach c in array codes loop
    select * into l from public.stock_lots where code = c;
    if not found then raise exception 'Stock ID % does not exist', c; end if;
    select * into p from public.stock_products where id = l.product_id;
    left_all := public._lot_left(l.id);
    if p.tracking = 'unit' then
      if left_all < 1 then raise exception '% (%) is already out of stock', c, p.name; end if;
      lot := l; qty := 1; return next;
    else
      if array_length(codes, 1) > 1 then raise exception 'Give one batch ID at a time, with its quantity'; end if;
      if p_qty is null or p_qty <= 0 then raise exception 'Enter the quantity taken from batch %', c; end if;
      if p_qty > left_all then raise exception 'Batch % (%) has only % % left', c, p.name, left_all, p.unit; end if;
      lot := l; qty := p_qty; return next;
    end if;
  end loop;
end $$;

-- Store admin: stores and products ------------------------------------------------------
create function public.save_stock_store(p_id uuid, p_name text, p_active boolean default true) returns public.stock_stores
language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._stock_writer(); s public.stock_stores;
begin
  if length(btrim(coalesce(p_name, ''))) not between 2 and 80 then raise exception 'Give the store a name (2 to 80 characters)'; end if;
  if exists (select 1 from public.stock_stores where lower(name) = lower(btrim(p_name)) and id <> p_id) then raise exception 'A store with that name already exists'; end if;
  insert into public.stock_stores(id, name, active) values (p_id, btrim(p_name), coalesce(p_active, true))
  on conflict (id) do update set name = excluded.name, active = excluded.active returning * into s;
  if not s.active and s.is_main then raise exception 'The main store cannot be closed'; end if;
  if not s.active and exists (select 1 from public.stock_lots l where public._lot_left(l.id, s.id) > 0) then
    raise exception 'Move the stock out of % before closing it', s.name; end if;
  return s;
end $$;

create function public.save_stock_product(p_id uuid, p_name text, p_unit text, p_category text, p_tracking text, p_reorder_level numeric default 0, p_active boolean default true)
returns public.stock_products language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._stock_writer(); old public.stock_products; p public.stock_products;
begin
  if length(btrim(coalesce(p_name, ''))) not between 2 and 120 then raise exception 'Give the product a name (2 to 120 characters)'; end if;
  if length(btrim(coalesce(p_unit, ''))) = 0 then raise exception 'Choose a unit'; end if;
  if p_category not in ('energy', 'commodities') then raise exception 'Choose energy or commodities'; end if;
  if p_tracking not in ('unit', 'batch') then raise exception 'Choose one ID per unit or one per batch'; end if;
  if coalesce(p_reorder_level, 0) < 0 then raise exception 'The reorder level cannot be negative'; end if;
  if exists (select 1 from public.stock_products where lower(name) = lower(btrim(p_name)) and id <> p_id) then raise exception 'A product with that name already exists'; end if;
  select * into old from public.stock_products where id = p_id;
  if found and old.tracking <> p_tracking and exists (select 1 from public.stock_lots where product_id = p_id) then
    raise exception 'This product already has stock IDs, so how it is counted cannot change'; end if;
  if found and old.catalogue_name is not null and lower(old.name) <> lower(btrim(p_name)) then
    raise exception 'This product comes from the materials list; its name stays the same'; end if;
  insert into public.stock_products(id, name, unit, category, tracking, reorder_level, active)
  values (p_id, btrim(p_name), btrim(p_unit), p_category, p_tracking, coalesce(p_reorder_level, 0), coalesce(p_active, true))
  on conflict (id) do update set name = excluded.name, unit = excluded.unit, category = excluded.category, tracking = excluded.tracking,
    reorder_level = excluded.reorder_level, active = excluded.active
  returning * into p;
  return p;
end $$;

-- Store admin: moving stock ---------------------------------------------------------------
-- Receiving: one new ID per unit (p_qty whole units) or one ID for the batch.
-- p_serials: maker's serial numbers for units, in order, optional.
create function public.receive_stock(p_product uuid, p_store uuid, p_qty numeric, p_unit_cost numeric default null,
  p_serials text[] default '{}', p_supplier text default '', p_note text default '') returns setof public.stock_lots
language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._stock_writer(); p public.stock_products; l public.stock_lots; i int; n int;
begin
  select * into p from public.stock_products where id = p_product and active;
  if not found then raise exception 'Choose a product'; end if;
  if not exists (select 1 from public.stock_stores where id = p_store and active) then raise exception 'Choose a store'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'Enter the quantity received'; end if;
  if p_unit_cost is not null and p_unit_cost < 0 then raise exception 'The unit cost cannot be negative'; end if;
  if p.tracking = 'unit' then
    if p_qty <> trunc(p_qty) or p_qty > 500 then raise exception 'Units are received as a whole number, at most 500 at a time'; end if;
    if coalesce(array_length(p_serials, 1), 0) > p_qty then raise exception 'More serial numbers than units'; end if;
    n := p_qty::int;
  else
    n := 1;
  end if;
  for i in 1 .. n loop
    insert into public.stock_lots(code, product_id, qty_received, unit_cost, serial, supplier, received_by_name)
    values ('UG' || lpad(nextval('public.stock_code_seq')::text, 6, '0'), p.id, case when p.tracking = 'unit' then 1 else p_qty end, p_unit_cost,
            btrim(coalesce(p_serials[i], '')), btrim(coalesce(p_supplier, '')), a.name)
    returning * into l;
    insert into public.stock_moves(lot_id, kind, qty, to_store, note, by_id, by_name) values (l.id, 'receive', l.qty_received, p_store, coalesce(p_note, ''), a.id, a.name);
    return next l;
  end loop;
end $$;

create function public.transfer_stock(p_codes text, p_qty numeric, p_from uuid, p_to uuid, p_note text default '') returns integer
language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._stock_writer(); c text; l public.stock_lots; p public.stock_products; codes text[] := public._stock_codes(p_codes); q numeric; n int := 0;
begin
  if p_from = p_to then raise exception 'Choose two different stores'; end if;
  if not exists (select 1 from public.stock_stores where id = p_to and active) or not exists (select 1 from public.stock_stores where id = p_from) then raise exception 'Choose the stores'; end if;
  if coalesce(array_length(codes, 1), 0) = 0 then raise exception 'Enter at least one stock ID'; end if;
  foreach c in array codes loop
    select * into l from public.stock_lots where code = c;
    if not found then raise exception 'Stock ID % does not exist', c; end if;
    select * into p from public.stock_products where id = l.product_id;
    q := case when p.tracking = 'unit' then 1 else p_qty end;
    if p.tracking = 'batch' and array_length(codes, 1) > 1 then raise exception 'Give one batch ID at a time, with its quantity'; end if;
    if q is null or q <= 0 then raise exception 'Enter the quantity to move'; end if;
    if public._lot_left(l.id, p_from) < q then raise exception '% (%) is not in that store in that quantity', c, p.name; end if;
    insert into public.stock_moves(lot_id, kind, qty, from_store, to_store, note, by_id, by_name) values (l.id, 'transfer', q, p_from, p_to, coalesce(p_note, ''), a.id, a.name);
    n := n + 1;
  end loop;
  return n;
end $$;

-- Other issue (own use, damaged, sample...). A reason is required.
create function public.issue_stock(p_codes text, p_qty numeric, p_note text) returns integer
language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._stock_writer(); x record; n int := 0;
begin
  if length(btrim(coalesce(p_note, ''))) = 0 then raise exception 'Say what the stock was issued for'; end if;
  for x in select * from public._lots_for_use(p_codes, p_qty) loop
    perform public._take_lot(x.lot, x.qty, 'issue', a, btrim(p_note));
    n := n + 1;
  end loop;
  return n;
end $$;

-- Counting: sets what one stock ID holds in one store; the difference is a move.
create function public.count_stock(p_code text, p_store uuid, p_counted numeric, p_note text) returns numeric
language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._stock_writer(); l public.stock_lots; p public.stock_products; now_left numeric; diff numeric;
begin
  select * into l from public.stock_lots where code = upper(btrim(coalesce(p_code, '')));
  if not found then raise exception 'Stock ID % does not exist', p_code; end if;
  select * into p from public.stock_products where id = l.product_id;
  if not exists (select 1 from public.stock_stores where id = p_store) then raise exception 'Choose a store'; end if;
  if p_counted is null or p_counted < 0 then raise exception 'Enter what was counted (zero or more)'; end if;
  if p.tracking = 'unit' and p_counted not in (0, 1) then raise exception 'A unit is either there (1) or not (0)'; end if;
  if length(btrim(coalesce(p_note, ''))) = 0 then raise exception 'Say why the count differs'; end if;
  now_left := public._lot_left(l.id, p_store);
  diff := p_counted - now_left;
  if diff > 0 then
    insert into public.stock_moves(lot_id, kind, qty, to_store, note, by_id, by_name) values (l.id, 'count', diff, p_store, btrim(p_note), a.id, a.name);
  elsif diff < 0 then
    insert into public.stock_moves(lot_id, kind, qty, from_store, note, by_id, by_name) values (l.id, 'count', -diff, p_store, btrim(p_note), a.id, a.name);
  end if;
  return diff;
end $$;

-- Puts back what a ticket or other issue took out (not invoices and sales:
-- cancelling those puts their stock back).
create function public.return_stock(p_move bigint, p_store uuid, p_note text default '') returns public.stock_moves
language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._stock_writer(); m public.stock_moves; r public.stock_moves;
begin
  select * into m from public.stock_moves where id = p_move for update;
  if not found or m.kind not in ('ticket', 'issue') or m.to_store is not null then raise exception 'Only stock used on a ticket or issued can be returned here'; end if;
  if m.returned_by_move is not null then raise exception 'This stock has already been returned'; end if;
  if m.billed_document_id is not null then raise exception 'This stock is on an approved invoice; cancel the invoice instead'; end if;
  if not exists (select 1 from public.stock_stores where id = p_store and active) then raise exception 'Choose a store'; end if;
  insert into public.stock_moves(lot_id, kind, qty, to_store, ticket_id, note, by_id, by_name)
  values (m.lot_id, 'return', m.qty, p_store, m.ticket_id, coalesce(p_note, ''), a.id, a.name) returning * into r;
  update public.stock_moves set returned_by_move = r.id where id = m.id;
  return r;
end $$;

create function public.resolve_stock_warning(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._stock_writer();
begin
  update public.stock_warnings set resolved = true, resolved_by_name = a.name where id = p_id and not resolved;
  if not found then raise exception 'Warning not found or already resolved'; end if;
end $$;

-- Tickets -----------------------------------------------------------------------------
-- Marks stock IDs as used on a ticket: records the material on the ticket and
-- takes the stock out. Allowed to whoever may update the ticket, and to the
-- store admin.
create function public.use_stock_on_ticket(p_ticket uuid, p_codes text, p_qty numeric default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._actor(); t public.tickets; x record; p public.stock_products; e public.ticket_events; n int := 0;
begin
  select * into t from public.tickets where id = p_ticket;
  if not found then raise exception 'Ticket not found' using errcode = 'P0002'; end if;
  if not public.role_runs_tickets(a.role) and t.assignee_id is distinct from a.id and public.area_level(a.id, 'stock') <> 'write' then
    raise exception 'Only the assigned technician or the store admin may mark stock on this ticket' using errcode = '42501'; end if;
  for x in select * from public._lots_for_use(p_codes, p_qty) loop
    select * into p from public.stock_products where id = (x.lot).product_id;
    insert into public.ticket_events(ticket_id, actor_id, actor_name, kind, update_type, note, detail)
    values (p_ticket, a.id, a.name, 'material', 'Internal Follow-up', 'Material used: ' || p.name || ' × ' || x.qty || ' ' || p.unit || ' (' || (x.lot).code || ')',
      jsonb_build_object('material', p.name, 'qty', x.qty, 'unit', p.unit, 'stock_id', (x.lot).code))
    returning * into e;
    insert into public.ticket_materials(ticket_id, event_id, material, unit, qty, recorded_at, recorded_by, lot_id)
    values (p_ticket, e.id, p.name, p.unit, x.qty, e.at, a.id, (x.lot).id);
    perform public._take_lot(x.lot, x.qty, 'ticket', a, 'Ticket ' || t.number, p_ticket);
    n := n + 1;
  end loop;
  return n;
end $$;

-- Cash sales -------------------------------------------------------------------------
-- A cash sale of stock: the sale is recorded as usual (item = the product) and
-- the stock comes out in the same step. Units: one ID each, quantity = number
-- of IDs. Batch: one ID with the quantity sold.
create function public.add_stock_sale(p_id uuid, p_line text, p_date date, p_customer text, p_codes text, p_qty numeric, p_unit_price numeric,
  p_currency text default 'GMD', p_note text default '') returns public.sales_entries
language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._report_writer(); x record; first public.stock_products; total numeric := 0; codes text := ''; e public.sales_entries; c int := 0;
begin
  for x in select * from public._lots_for_use(p_codes, p_qty) loop
    if first.id is null then select * into first from public.stock_products where id = (x.lot).product_id;
    elsif (x.lot).product_id <> first.id then raise exception 'One sale is for one product; record other products as separate sales'; end if;
    total := total + x.qty; codes := codes || case when c > 0 then ', ' else '' end || (x.lot).code; c := c + 1;
  end loop;
  e := public.add_sales_entry(p_id, p_line, p_date, p_customer, first.name, total, p_unit_price, p_currency,
    btrim(coalesce(p_note, '') || ' Stock: ' || codes));
  for x in select * from public._lots_for_use(p_codes, p_qty) loop
    perform public._take_lot(x.lot, x.qty, 'cash_sale', a, 'Cash sale', null, null, p_id);
  end loop;
  return e;
end $$;

create function public._sale_cancelled_stock() returns trigger
language plpgsql security definer set search_path = '' as $$
declare m record; a public.profiles;
begin
  if new.cancelled and not old.cancelled then
    select * into a from public.profiles where id = auth.uid();
    for m in select * from public.stock_moves where sales_entry_id = new.id and kind = 'cash_sale' and returned_by_move is null loop
      with r as (insert into public.stock_moves(lot_id, kind, qty, to_store, sales_entry_id, note, by_id, by_name)
                 values (m.lot_id, 'return', m.qty, m.from_store, new.id, 'Sale cancelled', a.id, coalesce(a.name, new.cancelled_by_name, 'System')) returning id)
      update public.stock_moves set returned_by_move = (select id from r) where id = m.id;
    end loop;
  end if;
  return new;
end $$;
create trigger sales_entries_stock after update of cancelled on public.sales_entries for each row execute function public._sale_cancelled_stock();

-- Invoices -------------------------------------------------------------------------------
-- When an invoice is approved, each line whose ID column holds stock IDs takes
-- that stock out: units one per ID, a single batch ID the line quantity.
-- Stock already used on a ticket and not yet billed is marked billed instead
-- of being taken again. Anything missing becomes a warning; approval goes on.
create function public._invoice_stock() returns trigger
language plpgsql security definer set search_path = '' as $$
declare a public.profiles; ln record; codes text[]; c text; l public.stock_lots; p public.stock_products; need numeric; tm record; short numeric;
begin
  select * into a from public.profiles where id = auth.uid();
  if a.id is null then a.name := 'System'; end if;
  if new.kind = 'invoice' and not new.legacy and new.status = 'approved' and old.status is distinct from 'approved' then
    for ln in select * from public.invoice_lines where document_id = new.id and item_code ~* 'UG[0-9]{6}' order by position loop
      begin
        codes := public._stock_codes(ln.item_code);
      exception when others then
        insert into public.stock_warnings(code, document_id, message) values (ln.item_code, new.id, new.number || ' line ' || ln.position || ': ' || sqlerrm);
        continue;
      end;
      foreach c in array codes loop
        select * into l from public.stock_lots where code = c;
        if not found then
          insert into public.stock_warnings(code, document_id, message) values (c, new.id, new.number || ': stock ID ' || c || ' does not exist');
          continue;
        end if;
        select * into p from public.stock_products where id = l.product_id;
        need := case when p.tracking = 'unit' then 1 when array_length(codes, 1) = 1 then ln.quantity else null end;
        if need is null then
          insert into public.stock_warnings(code, document_id, message) values (c, new.id, new.number || ': batch ' || c || ' shares a line with other IDs; quantity not known, nothing taken');
          continue;
        end if;
        -- Already used on a ticket: mark it billed, do not take it again.
        for tm in select * from public.stock_moves where lot_id = l.id and kind = 'ticket' and billed_document_id is null and returned_by_move is null order by id loop
          exit when need <= 0;
          update public.stock_moves set billed_document_id = new.id where id = tm.id;
          need := need - tm.qty;
        end loop;
        if need > 0 then
          short := public._take_lot(l, need, 'invoice', a, 'Invoice ' || new.number, null, new.id);
          if short > 0 then
            insert into public.stock_warnings(code, document_id, message)
            values (c, new.id, new.number || ': ' || short || ' ' || p.unit || ' of ' || p.name || ' (' || c || ') was not in stock');
          end if;
        end if;
      end loop;
    end loop;
  elsif new.status = 'cancelled' and old.status = 'approved' and new.kind = 'invoice' then
    for tm in select * from public.stock_moves where document_id = new.id and kind = 'invoice' and returned_by_move is null loop
      with r as (insert into public.stock_moves(lot_id, kind, qty, to_store, document_id, note, by_id, by_name)
                 values (tm.lot_id, 'return', tm.qty, tm.from_store, new.id, 'Invoice ' || new.number || ' cancelled', a.id, a.name) returning id)
      update public.stock_moves set returned_by_move = (select id from r) where id = tm.id;
    end loop;
    update public.stock_moves set billed_document_id = null where billed_document_id = new.id;
  end if;
  return new;
end $$;
create trigger invoice_documents_stock after update of status on public.invoice_documents for each row execute function public._invoice_stock();

-- Grants -----------------------------------------------------------------------------------
revoke all on function public.my_stock_level(), public._stock_writer(), public._lot_left(uuid, uuid), public._stock_codes(text),
  public._take_lot(public.stock_lots, numeric, text, public.profiles, text, uuid, uuid, uuid), public._lots_for_use(text, numeric),
  public.save_stock_store(uuid, text, boolean), public.save_stock_product(uuid, text, text, text, text, numeric, boolean),
  public.receive_stock(uuid, uuid, numeric, numeric, text[], text, text), public.transfer_stock(text, numeric, uuid, uuid, text),
  public.issue_stock(text, numeric, text), public.count_stock(text, uuid, numeric, text), public.return_stock(bigint, uuid, text),
  public.resolve_stock_warning(bigint), public.use_stock_on_ticket(uuid, text, numeric),
  public.add_stock_sale(uuid, text, date, text, text, numeric, numeric, text, text),
  public._catalogue_to_stock(), public._sale_cancelled_stock(), public._invoice_stock()
  from public, anon, authenticated;
grant execute on function public.my_stock_level(), public.save_stock_store(uuid, text, boolean),
  public.save_stock_product(uuid, text, text, text, text, numeric, boolean), public.receive_stock(uuid, uuid, numeric, numeric, text[], text, text),
  public.transfer_stock(text, numeric, uuid, uuid, text), public.issue_stock(text, numeric, text), public.count_stock(text, uuid, numeric, text),
  public.return_stock(bigint, uuid, text), public.resolve_stock_warning(bigint), public.use_stock_on_ticket(uuid, text, numeric),
  public.add_stock_sale(uuid, text, date, text, text, numeric, numeric, text, text)
  to authenticated;

alter publication supabase_realtime add table public.stock_moves, public.stock_lots, public.stock_products, public.stock_stores, public.stock_warnings;

commit;
select 'migration 018 applied' as result, (select count(*) from public.stock_products) as products, (select count(*) from public.stock_stores) as stores;
