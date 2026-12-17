-- Migration 014: sales deals (the Sales Deal & Profitability Calculator).
--
-- A deal holds item lines (quantity, unit cost, optional preferred unit
-- price, optional bundle name) and extra deal costs. The database works out
-- every figure, the same way as web/src/deals.ts and the workbook:
--   line: cost = qty x unit cost; unit price = preferred price, else unit
--   cost x (1 + minimum markup); discount = qty x unit price x discount %;
--   net = qty x unit price - discount; profit = net - cost; markup =
--   profit / cost; check BELOW FLOOR / BELOW TARGET / OK (no-cost lines
--   are not checked).
--   deal: margin after deal costs = (net sales - deal cost - profit on
--   no-cost lines) / deal cost; decision as in the workbook.
-- Costs and margins stay in the deal; the proforma made from it shows only
-- prices. Lines sharing a bundle name become one proforma line.
--
-- Access: the sales_calculator area of the groups (read or write).
-- A deal that is loss-making, below the minimum, or has a line below the
-- floor needs a Management OK (owners or members of the Management group,
-- not the person who prepared it) before it can become a proforma.
-- Making the proforma also needs invoicing write access.
-- Any edit clears an OK. Nothing is deleted; a deal can be marked lost.
-- One transaction.
begin;

create table public.sales_deals(
  id uuid primary key,
  number text not null unique,
  title text not null default '' check (length(title) <= 300),
  customer_id uuid references public.invoice_customers(id) on delete restrict,
  customer_name text not null check (length(btrim(customer_name)) between 1 and 200),
  customer_phone text not null default '' check (length(customer_phone) <= 80),
  customer_address text not null default '' check (length(customer_address) <= 500),
  quote_date date not null default current_date,
  currency text not null check (currency in ('GMD', 'USD', 'EUR')),
  target_markup numeric not null default 15 check (target_markup between 0 and 1000),
  min_markup numeric not null default 10 check (min_markup between 0 and 1000),
  discount_pct numeric not null default 0 check (discount_pct between 0 and 100),
  vat_rate numeric not null default 15 check (vat_rate between 0 and 100),
  tax_mode text not null default 'added' check (tax_mode in ('added', 'none')),
  notes text not null default '' check (length(notes) <= 4000),
  status text not null default 'draft' check (status in ('draft', 'waiting_ok', 'approved', 'converted', 'lost')),
  item_cost numeric not null default 0,
  extra_cost numeric not null default 0,
  discount numeric not null default 0,
  net_sales numeric not null default 0,
  profit numeric not null default 0,
  tax numeric not null default 0,
  customer_total numeric not null default 0,
  margin_after_costs numeric not null default 0,
  required_sales numeric not null default 0,
  decision text not null default 'ENTER SELLING PRICES',
  needs_ok boolean not null default false,
  prepared_by uuid references public.profiles(id) on delete restrict,
  prepared_by_name text not null,
  approved_by uuid references public.profiles(id) on delete restrict,
  approved_by_name text,
  approved_at timestamptz,
  review_note text not null default '' check (length(review_note) <= 2000),
  proforma_id uuid references public.invoice_documents(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1
);
create table public.sales_deal_lines(
  id bigint generated always as identity primary key,
  deal_id uuid not null references public.sales_deals(id) on delete cascade,
  position integer not null,
  description text not null check (length(btrim(description)) between 1 and 500),
  qty numeric not null check (qty >= 0),
  unit_cost numeric not null check (unit_cost >= 0),
  price numeric check (price >= 0),
  bundle text not null default '' check (length(bundle) <= 100),
  cost numeric not null default 0,
  unit_price numeric not null default 0,
  discount numeric not null default 0,
  net numeric not null default 0,
  profit numeric not null default 0,
  markup numeric not null default 0,
  line_check text not null default 'OK',
  unique (deal_id, position)
);
create table public.sales_deal_costs(
  id bigint generated always as identity primary key,
  deal_id uuid not null references public.sales_deals(id) on delete cascade,
  position integer not null,
  description text not null check (length(btrim(description)) between 1 and 300),
  qty numeric not null check (qty >= 0),
  unit_cost numeric not null check (unit_cost >= 0),
  unique (deal_id, position)
);
create table public.sales_deal_events(
  id bigint generated always as identity primary key,
  deal_id uuid not null references public.sales_deals(id) on delete restrict,
  at timestamptz not null default now(),
  actor_id uuid references public.profiles(id) on delete restrict,
  actor_name text not null,
  action text not null,
  note text not null default ''
);
create index sales_deal_events_deal_idx on public.sales_deal_events(deal_id, id);

-- Reading: anyone whose groups give the calculator area.
create function public.my_calculator_level() returns text
language sql stable security definer set search_path = '' as $$ select public.area_level(auth.uid(), 'sales_calculator') $$;
create function public.deal_can_approve(p_uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.area_level(p_uid, 'sales_calculator') <> 'none' and (public.invoice_is_owner(p_uid)
    or exists (select 1 from public.group_members where group_key = 'management' and profile_id = p_uid))
$$;
alter table public.sales_deals enable row level security;
alter table public.sales_deal_lines enable row level security;
alter table public.sales_deal_costs enable row level security;
alter table public.sales_deal_events enable row level security;
revoke all on public.sales_deals, public.sales_deal_lines, public.sales_deal_costs, public.sales_deal_events from anon, authenticated;
grant select on public.sales_deals, public.sales_deal_lines, public.sales_deal_costs, public.sales_deal_events to authenticated;
create policy deal_read on public.sales_deals for select to authenticated using (public.my_calculator_level() <> 'none');
create policy deal_read on public.sales_deal_lines for select to authenticated using (public.my_calculator_level() <> 'none');
create policy deal_read on public.sales_deal_costs for select to authenticated using (public.my_calculator_level() <> 'none');
create policy deal_read on public.sales_deal_events for select to authenticated using (public.my_calculator_level() <> 'none');

-- Helpers ------------------------------------------------------------------------------
create function public._deal_actor(p_need text) returns public.profiles
language plpgsql stable security definer set search_path = '' as $$
declare a public.profiles; lvl text;
begin
  select * into a from public.profiles where id = auth.uid() and active;
  if not found then raise exception 'Active staff membership required' using errcode = '42501'; end if;
  lvl := public.area_level(a.id, 'sales_calculator');
  if lvl = 'none' or (p_need = 'write' and lvl <> 'write') then
    raise exception 'You do not have % access to the sales calculator', p_need using errcode = '42501';
  end if;
  return a;
end $$;

create function public._deal_event(p_deal uuid, p_actor public.profiles, p_action text, p_note text default '')
returns void language sql security definer set search_path = '' as $$
  insert into public.sales_deal_events(deal_id, actor_id, actor_name, action, note) values (p_deal, p_actor.id, p_actor.name, p_action, coalesce(p_note, ''));
$$;

create function public._deal_locked(p_id uuid, p_version integer) returns public.sales_deals
language plpgsql security definer set search_path = '' as $$
declare d public.sales_deals;
begin
  select * into d from public.sales_deals where id = p_id for update;
  if not found then raise exception 'Deal not found' using errcode = 'P0002'; end if;
  if p_version is null or d.version <> p_version then raise exception 'This deal changed. Reload it and try again.' using errcode = '40001'; end if;
  return d;
end $$;

-- Works out every line and the deal summary; see the header for the rules.
create function public._deal_recalculate(p_id uuid) returns public.sales_deals
language plpgsql security definer set search_path = '' as $$
declare d public.sales_deals; extra numeric; net numeric; cost numeric; no_cost_profit numeric; after numeric; dec text; floor_lines boolean;
begin
  select * into d from public.sales_deals where id = p_id;
  update public.sales_deal_lines l set
    cost = round(l.qty * l.unit_cost, 2),
    unit_price = coalesce(l.price, round(l.unit_cost * (1 + d.min_markup / 100), 2))
  where l.deal_id = p_id;
  update public.sales_deal_lines l set
    discount = round(round(l.qty * l.unit_price, 2) * d.discount_pct / 100, 2)
  where l.deal_id = p_id;
  update public.sales_deal_lines l set
    net = round(l.qty * l.unit_price, 2) - l.discount
  where l.deal_id = p_id;
  update public.sales_deal_lines l set
    profit = l.net - l.cost,
    markup = case when l.cost > 0 then (l.net - l.cost) / l.cost else 0 end,
    line_check = case when l.cost <= 0 then 'NO COST'
                      when (l.net - l.cost) / l.cost < d.min_markup / 100 then 'BELOW FLOOR'
                      when (l.net - l.cost) / l.cost < d.target_markup / 100 then 'BELOW TARGET' else 'OK' end
  where l.deal_id = p_id;
  select coalesce(sum(round(c.qty * c.unit_cost, 2)), 0) into extra from public.sales_deal_costs c where c.deal_id = p_id;
  select coalesce(sum(l.net), 0), coalesce(sum(l.cost), 0), coalesce(sum(case when l.cost <= 0 then l.profit else 0 end), 0),
         coalesce(bool_or(l.line_check = 'BELOW FLOOR'), false)
    into net, cost, no_cost_profit, floor_lines from public.sales_deal_lines l where l.deal_id = p_id;
  after := case when cost + extra > 0 then (net - (cost + extra) - no_cost_profit) / (cost + extra) else 0 end;
  dec := case when net = 0 then 'ENTER SELLING PRICES'
              when net - (cost + extra) < 0 then 'LOSS-MAKING'
              when after < d.min_markup / 100 then 'BELOW MINIMUM - ESCALATE'
              when after < d.target_markup / 100 then 'REVIEW / NEGOTIATE'
              else 'PROFITABLE - WITHIN TARGET' end;
  update public.sales_deals set
    item_cost = cost, extra_cost = extra, discount = (select coalesce(sum(discount), 0) from public.sales_deal_lines where deal_id = p_id),
    net_sales = net, profit = net - (cost + extra),
    tax = case when tax_mode = 'added' then round(net * vat_rate / 100, 2) else 0 end,
    customer_total = net + case when tax_mode = 'added' then round(net * vat_rate / 100, 2) else 0 end,
    margin_after_costs = after, required_sales = round((cost + extra) * (1 + target_markup / 100), 2),
    decision = dec, needs_ok = dec in ('LOSS-MAKING', 'BELOW MINIMUM - ESCALATE') or floor_lines
  where id = p_id returning * into d;
  return d;
end $$;

-- Writing -------------------------------------------------------------------------------
-- p_deal: title, customer_id or customer_name/phone/address, quote_date, currency,
-- target_markup, min_markup, discount_pct, vat_rate, tax_mode, notes.
-- p_lines: [{description, qty, unit_cost, price (null = from markup), bundle}]
-- p_costs: [{description, qty, unit_cost}]. Lines and costs are replaced.
create function public.save_deal(p_id uuid, p_version integer, p_deal jsonb, p_lines jsonb, p_costs jsonb)
returns public.sales_deals language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._deal_actor('write'); d public.sales_deals; cust public.invoice_customers; is_new boolean; l jsonb; pos integer := 0;
begin
  if p_id is null or jsonb_typeof(p_deal) <> 'object' or jsonb_typeof(coalesce(p_lines, '[]')) <> 'array' or jsonb_typeof(coalesce(p_costs, '[]')) <> 'array' then
    raise exception 'Invalid deal'; end if;
  if jsonb_array_length(coalesce(p_lines, '[]')) > 300 or jsonb_array_length(coalesce(p_costs, '[]')) > 50 then raise exception 'Too many lines'; end if;
  if coalesce(p_deal->>'currency', '') not in ('GMD', 'USD', 'EUR') then raise exception 'Choose GMD, USD or EUR'; end if;
  if coalesce(p_deal->>'tax_mode', 'added') not in ('added', 'none') then raise exception 'Invalid tax option'; end if;
  is_new := not exists (select 1 from public.sales_deals where id = p_id);
  if not is_new then
    d := public._deal_locked(p_id, p_version);
    if d.status in ('converted', 'lost') then raise exception 'This deal is closed'; end if;
  end if;
  if nullif(p_deal->>'customer_id', '') is not null then
    select * into cust from public.invoice_customers where id = (p_deal->>'customer_id')::uuid;
    if not found then raise exception 'Customer not found'; end if;
  elsif length(btrim(coalesce(p_deal->>'customer_name', ''))) not between 1 and 200 then
    raise exception 'Customer or project name is required';
  end if;

  if is_new then
    insert into public.sales_deals(id, number, customer_name, currency, prepared_by, prepared_by_name)
    values (p_id, public._inv_next_number('DEAL', coalesce(nullif(p_deal->>'quote_date', '')::date, current_date)),
            coalesce(cust.name, btrim(p_deal->>'customer_name')), p_deal->>'currency', a.id, a.name);
  end if;
  update public.sales_deals set
    title = btrim(coalesce(p_deal->>'title', '')),
    customer_id = cust.id,
    customer_name = coalesce(cust.name, btrim(p_deal->>'customer_name')),
    customer_phone = coalesce(cust.phone, btrim(coalesce(p_deal->>'customer_phone', ''))),
    customer_address = coalesce(cust.address, coalesce(p_deal->>'customer_address', '')),
    quote_date = coalesce(nullif(p_deal->>'quote_date', '')::date, current_date),
    currency = p_deal->>'currency',
    target_markup = coalesce(nullif(p_deal->>'target_markup', '')::numeric, 15),
    min_markup = coalesce(nullif(p_deal->>'min_markup', '')::numeric, 10),
    discount_pct = coalesce(nullif(p_deal->>'discount_pct', '')::numeric, 0),
    vat_rate = coalesce(nullif(p_deal->>'vat_rate', '')::numeric, 15),
    tax_mode = coalesce(p_deal->>'tax_mode', 'added'),
    notes = coalesce(p_deal->>'notes', ''),
    -- Any change clears an earlier OK.
    status = 'draft', approved_by = null, approved_by_name = null, approved_at = null,
    updated_at = now(), version = version + case when is_new then 0 else 1 end
  where id = p_id;

  delete from public.sales_deal_lines where deal_id = p_id;
  for l in select * from jsonb_array_elements(coalesce(p_lines, '[]')) loop
    pos := pos + 1;
    if length(btrim(coalesce(l->>'description', ''))) = 0 then raise exception 'Line % needs a description', pos; end if;
    insert into public.sales_deal_lines(deal_id, position, description, qty, unit_cost, price, bundle)
    values (p_id, pos, btrim(l->>'description'), coalesce(nullif(l->>'qty', '')::numeric, 0), coalesce(nullif(l->>'unit_cost', '')::numeric, 0),
            nullif(l->>'price', '')::numeric, btrim(coalesce(l->>'bundle', '')));
  end loop;
  pos := 0;
  delete from public.sales_deal_costs where deal_id = p_id;
  for l in select * from jsonb_array_elements(coalesce(p_costs, '[]')) loop
    pos := pos + 1;
    if length(btrim(coalesce(l->>'description', ''))) = 0 then raise exception 'Extra cost % needs a description', pos; end if;
    insert into public.sales_deal_costs(deal_id, position, description, qty, unit_cost)
    values (p_id, pos, btrim(l->>'description'), coalesce(nullif(l->>'qty', '')::numeric, 0), coalesce(nullif(l->>'unit_cost', '')::numeric, 0));
  end loop;

  d := public._deal_recalculate(p_id);
  perform public._deal_event(p_id, a, case when is_new then 'created' else 'edited' end, d.decision);
  return d;
end $$;

create function public.ask_deal_ok(p_id uuid, p_version integer) returns public.sales_deals
language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._deal_actor('write'); d public.sales_deals;
begin
  d := public._deal_locked(p_id, p_version);
  if d.status <> 'draft' then raise exception 'Only a draft deal can be sent for an OK'; end if;
  if not d.needs_ok then raise exception 'This deal does not need a Management OK'; end if;
  update public.sales_deals set status = 'waiting_ok', review_note = '', version = version + 1, updated_at = now() where id = p_id returning * into d;
  perform public._deal_event(p_id, a, 'asked_ok');
  return d;
end $$;

create function public.review_deal(p_id uuid, p_version integer, p_approve boolean, p_note text default '') returns public.sales_deals
language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._deal_actor('read'); d public.sales_deals;
begin
  if not public.deal_can_approve(a.id) then raise exception 'Only Management can OK a deal' using errcode = '42501'; end if;
  d := public._deal_locked(p_id, p_version);
  if d.status <> 'waiting_ok' then raise exception 'This deal is not waiting for an OK'; end if;
  if d.prepared_by = a.id then raise exception 'You cannot OK a deal you prepared' using errcode = '42501'; end if;
  if not p_approve and length(btrim(coalesce(p_note, ''))) = 0 then raise exception 'Say why the deal is sent back'; end if;
  if p_approve then
    update public.sales_deals set status = 'approved', approved_by = a.id, approved_by_name = a.name, approved_at = now(),
      review_note = btrim(coalesce(p_note, '')), version = version + 1, updated_at = now() where id = p_id returning * into d;
  else
    update public.sales_deals set status = 'draft', review_note = btrim(p_note), version = version + 1, updated_at = now() where id = p_id returning * into d;
  end if;
  perform public._deal_event(p_id, a, case when p_approve then 'approved' else 'sent_back' end, btrim(coalesce(p_note, '')));
  return d;
end $$;

-- Makes a draft proforma invoice from the deal: prices only, bundles as one line,
-- the deal's discount as the document discount, VAT when tax is added.
create function public.convert_deal_to_proforma(p_id uuid, p_version integer, p_doc_id uuid) returns public.invoice_documents
language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._deal_actor('write'); d public.sales_deals; doc public.invoice_documents; lines jsonb;
begin
  d := public._deal_locked(p_id, p_version);
  if d.status in ('converted', 'lost', 'waiting_ok') then raise exception 'This deal cannot become a proforma now'; end if;
  if d.needs_ok and d.status <> 'approved' then raise exception 'This deal needs a Management OK first'; end if;
  if d.net_sales <= 0 then raise exception 'Enter selling prices first'; end if;
  with l as (
    select position, description, qty, unit_price, bundle,
           min(position) over (partition by nullif(bundle, '')) as first_pos
    from public.sales_deal_lines where deal_id = p_id
  ), rows as (
    select position as pos, description, qty as quantity, unit_price from l where bundle = ''
    union all
    select min(first_pos), bundle, 1, round(sum(round(qty * unit_price, 2)), 2) from l where bundle <> '' group by bundle
  )
  select coalesce(jsonb_agg(jsonb_build_object('item_code', '', 'description', description, 'quantity', quantity, 'unit_price', unit_price) order by pos), '[]')
  into lines from rows;
  doc := public.save_invoice_document(p_doc_id, null, jsonb_build_object(
      'kind', 'proforma',
      'customer_id', d.customer_id,
      'customer', jsonb_build_object('name', d.customer_name, 'code', '', 'address', d.customer_address, 'phone', d.customer_phone, 'email', '', 'vat_no', ''),
      'title', d.title, 'issue_date', current_date, 'valid_until', 'Two weeks', 'currency', d.currency,
      'vat_rate', case when d.tax_mode = 'added' then d.vat_rate else 0 end,
      'discount_kind', case when d.discount > 0 then 'amount' else 'none' end, 'discount_value', d.discount,
      'terms', d.notes, 'show_bank_details', false),
    lines);
  update public.sales_deals set status = 'converted', proforma_id = doc.id, version = version + 1, updated_at = now() where id = p_id;
  perform public._deal_event(p_id, a, 'converted', doc.number);
  return doc;
end $$;

create function public.mark_deal_lost(p_id uuid, p_version integer, p_note text) returns public.sales_deals
language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._deal_actor('write'); d public.sales_deals;
begin
  d := public._deal_locked(p_id, p_version);
  if d.status in ('converted', 'lost') then raise exception 'This deal is closed'; end if;
  if length(btrim(coalesce(p_note, ''))) = 0 then raise exception 'Say why the deal was lost'; end if;
  update public.sales_deals set status = 'lost', review_note = btrim(p_note), version = version + 1, updated_at = now() where id = p_id returning * into d;
  perform public._deal_event(p_id, a, 'lost', btrim(p_note));
  return d;
end $$;

create function public.my_deal_rights() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('level', public.area_level(auth.uid(), 'sales_calculator'), 'approver', public.deal_can_approve(auth.uid()))
$$;

revoke all on function public.my_calculator_level(), public.deal_can_approve(uuid), public._deal_actor(text),
  public._deal_event(uuid, public.profiles, text, text), public._deal_locked(uuid, integer), public._deal_recalculate(uuid),
  public.save_deal(uuid, integer, jsonb, jsonb, jsonb), public.ask_deal_ok(uuid, integer), public.review_deal(uuid, integer, boolean, text),
  public.convert_deal_to_proforma(uuid, integer, uuid), public.mark_deal_lost(uuid, integer, text), public.my_deal_rights()
  from public, anon, authenticated;
grant execute on function public.my_calculator_level(), public.save_deal(uuid, integer, jsonb, jsonb, jsonb), public.ask_deal_ok(uuid, integer),
  public.review_deal(uuid, integer, boolean, text), public.convert_deal_to_proforma(uuid, integer, uuid), public.mark_deal_lost(uuid, integer, text),
  public.my_deal_rights() to authenticated;

alter publication supabase_realtime add table public.sales_deals;

commit;
