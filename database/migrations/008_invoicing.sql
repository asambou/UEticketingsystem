-- Migration 008: invoicing (proforma invoices, invoices, receipts) with
-- approval and stamping.
--
-- Access
--   * One invoicing owner (Abdoulie Sallah, set by email below) holds full
--     rights and is the only person who can give others access.
--   * The owner gives eligible staff (staff_roles.invoice_eligible) either
--     read or write access, and chooses who else may approve documents.
--   * Nobody approves a document they prepared.
-- Documents
--   * Proforma invoice -> (approved) -> converted to Invoice -> (approved)
--     -> payments recorded as Receipts -> (approved) -> invoice marked paid.
--   * Every document is draft -> submitted -> approved (stamped) or returned.
--   * Totals are calculated here, never typed: line = quantity x price,
--     discount (amount or percent), VAT on the discounted amount.
--   * Imported workbook documents are kept as issued (status 'issued',
--     legacy = true) with their Excel totals; they cannot be edited.
--   * Nothing is deleted. Cancelling keeps the document and its number.
-- One transaction.
begin;

-- Settings, owner and stamp -----------------------------------------------
create table public.invoice_settings(
  id boolean primary key default true check (id),
  owner_id uuid references public.profiles(id) on delete restrict,
  company jsonb not null,
  default_vat numeric not null default 15 check (default_vat between 0 and 100),
  bank_details jsonb not null default '{}' check (jsonb_typeof(bank_details) = 'object'),
  footer text not null default ''
);
insert into public.invoice_settings(owner_id, company, footer)
select (select p.id from public.profiles p join auth.users u on u.id = p.id where lower(u.email) = 'asallah@uniquegroupe.com'),
  jsonb_build_object('name', 'Unique Energy Company Ltd', 'address', E'130 Kairaba Avenue\nFajara, KM\nThe Gambia', 'phone', '4498224 / 2247777'),
  'POWERING THE ENERGY OF THE FUTURE';
do $$ begin
  if (select owner_id from public.invoice_settings) is null then
    raise exception 'Abdoulie Sallah (asallah@uniquegroupe.com) has no staff profile. Nothing changed.';
  end if;
end $$;

-- The stamp image is loaded privately (never committed to the repository)
-- and is readable only by people with invoicing access.
create table public.invoice_stamp(
  id boolean primary key default true check (id),
  image text not null check (image like 'data:image/%')
);

create table public.invoice_access(
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  level text not null check (level in ('read', 'write')),
  granted_by uuid references public.profiles(id) on delete set null,
  granted_at timestamptz not null default now()
);
create table public.invoice_approvers(
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  added_by uuid references public.profiles(id) on delete set null,
  added_at timestamptz not null default now()
);

-- Customers, documents, lines, history --------------------------------------
create table public.invoice_customers(
  id uuid primary key default gen_random_uuid(),
  code text not null default '' check (length(code) <= 40),
  name text not null check (length(btrim(name)) between 1 and 200),
  address text not null default '' check (length(address) <= 500),
  phone text not null default '' check (length(phone) <= 80),
  email text not null default '' check (length(email) <= 200),
  vat_no text not null default '' check (length(vat_no) <= 60),
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles(id) on delete set null
);
create index invoice_customers_name_idx on public.invoice_customers(lower(name));

create table public.invoice_documents(
  id uuid primary key,
  kind text not null check (kind in ('proforma', 'invoice', 'receipt')),
  number text not null check (length(number) between 1 and 40),
  legacy boolean not null default false,
  status text not null check (status in ('draft', 'submitted', 'returned', 'approved', 'converted', 'paid', 'cancelled', 'issued')),
  customer_id uuid references public.invoice_customers(id) on delete restrict,
  customer jsonb not null check (jsonb_typeof(customer) = 'object'),
  title text not null default '' check (length(title) <= 300),
  issue_date date,
  valid_until text not null default '' check (length(valid_until) <= 60),
  currency text not null check (currency in ('GMD', 'USD', 'EUR')),
  vat_rate numeric not null default 15 check (vat_rate between 0 and 100),
  discount_kind text not null default 'none' check (discount_kind in ('none', 'amount', 'percent')),
  discount_value numeric not null default 0 check (discount_value >= 0),
  terms text not null default '' check (length(terms) <= 4000),
  show_bank_details boolean not null default false,
  subtotal numeric not null default 0,
  discount_amount numeric not null default 0,
  vat_amount numeric not null default 0,
  total numeric not null default 0,
  paid_amount numeric not null default 0,
  payment_method text not null default '' check (length(payment_method) <= 60),
  payment_reference text not null default '' check (length(payment_reference) <= 120),
  payment_date date,
  source_id uuid references public.invoice_documents(id) on delete restrict,
  prepared_by uuid references public.profiles(id) on delete restrict,
  prepared_by_name text not null,
  submitted_at timestamptz,
  approved_by uuid references public.profiles(id) on delete restrict,
  approved_by_name text,
  approved_at timestamptz,
  review_note text not null default '' check (length(review_note) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1,
  legacy_source jsonb,
  constraint legacy_is_issued check (legacy = (status = 'issued')),
  constraint discount_percent_range check (discount_kind <> 'percent' or discount_value <= 100),
  constraint approved_has_approver check (status not in ('approved', 'converted', 'paid') or legacy or approved_by is not null)
);
-- New documents have unique numbers. Imported ones keep the workbook's
-- numbers, where some were reused for options and copies.
create unique index invoice_documents_number_key on public.invoice_documents(number) where not legacy;
create index invoice_documents_status_idx on public.invoice_documents(kind, status);
create index invoice_documents_customer_idx on public.invoice_documents(customer_id);

create table public.invoice_lines(
  id bigint generated always as identity primary key,
  document_id uuid not null references public.invoice_documents(id) on delete cascade,
  position integer not null,
  item_code text not null default '' check (length(item_code) <= 60),
  description text not null default '' check (length(description) <= 1000),
  quantity numeric not null check (quantity >= 0),
  unit_price numeric not null check (unit_price >= 0),
  line_total numeric not null,
  unique (document_id, position)
);

create table public.invoice_events(
  id bigint generated always as identity primary key,
  document_id uuid not null references public.invoice_documents(id) on delete restrict,
  at timestamptz not null default now(),
  actor_id uuid references public.profiles(id) on delete restrict,
  actor_name text not null,
  action text not null,
  note text not null default '',
  detail jsonb not null default '{}'
);
create index invoice_events_document_idx on public.invoice_events(document_id, id);

-- Numbering: SLI<year><nnn> for proformas and invoices, RCT<year><nnn> for receipts.
create table public.invoice_counters(
  series text not null,
  year integer not null,
  last integer not null default 0,
  primary key (series, year)
);

-- Rights ---------------------------------------------------------------------
create function public.invoice_level(p_uid uuid default auth.uid()) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when p.id is null or not p.active then 'none'
    when p.id = (select owner_id from public.invoice_settings) then 'write'
    when not r.invoice_eligible then 'none'
    else coalesce((select a.level from public.invoice_access a where a.profile_id = p.id), 'none')
  end
  from (select p_uid as uid) x
  left join public.profiles p on p.id = x.uid
  left join public.staff_roles r on r.key = p.role
$$;
create function public.invoice_can_approve(p_uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.invoice_level(p_uid) <> 'none' and (
    p_uid = (select owner_id from public.invoice_settings)
    or exists (select 1 from public.invoice_approvers where profile_id = p_uid))
$$;
create function public.my_invoice_rights() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'level', public.invoice_level(auth.uid()),
    'approver', public.invoice_can_approve(auth.uid()),
    'owner', auth.uid() is not null and auth.uid() = (select owner_id from public.invoice_settings))
$$;

-- Read access: anyone with invoicing access. No direct writes.
alter table public.invoice_settings enable row level security;
alter table public.invoice_stamp enable row level security;
alter table public.invoice_access enable row level security;
alter table public.invoice_approvers enable row level security;
alter table public.invoice_customers enable row level security;
alter table public.invoice_documents enable row level security;
alter table public.invoice_lines enable row level security;
alter table public.invoice_events enable row level security;
alter table public.invoice_counters enable row level security;
revoke all on public.invoice_settings, public.invoice_stamp, public.invoice_access, public.invoice_approvers, public.invoice_customers,
  public.invoice_documents, public.invoice_lines, public.invoice_events, public.invoice_counters from anon, authenticated;
grant select on public.invoice_settings, public.invoice_stamp, public.invoice_customers, public.invoice_documents,
  public.invoice_lines, public.invoice_events to authenticated;
create policy invoice_read on public.invoice_settings for select to authenticated using (public.invoice_level() <> 'none');
create policy invoice_read on public.invoice_stamp for select to authenticated using (public.invoice_level() <> 'none');
create policy invoice_read on public.invoice_customers for select to authenticated using (public.invoice_level() <> 'none');
create policy invoice_read on public.invoice_documents for select to authenticated using (public.invoice_level() <> 'none');
create policy invoice_read on public.invoice_lines for select to authenticated using (public.invoice_level() <> 'none');
create policy invoice_read on public.invoice_events for select to authenticated using (public.invoice_level() <> 'none');

-- Internal helpers -------------------------------------------------------------
create function public._inv_actor(p_need text) returns public.profiles
language plpgsql stable security definer set search_path = '' as $$
declare a public.profiles; lvl text;
begin
  select * into a from public.profiles where id = auth.uid() and active;
  if not found then raise exception 'Active staff membership required' using errcode = '42501'; end if;
  lvl := public.invoice_level(a.id);
  if lvl = 'none' or (p_need = 'write' and lvl <> 'write') then
    raise exception 'You do not have % access to invoicing', p_need using errcode = '42501';
  end if;
  return a;
end $$;

create function public._inv_event(p_doc uuid, p_actor public.profiles, p_action text, p_note text default '', p_detail jsonb default '{}')
returns void language sql security definer set search_path = '' as $$
  insert into public.invoice_events(document_id, actor_id, actor_name, action, note, detail)
  values (p_doc, p_actor.id, p_actor.name, p_action, coalesce(p_note, ''), coalesce(p_detail, '{}'));
$$;

create function public._inv_next_number(p_series text, p_date date) returns text
language plpgsql security definer set search_path = '' as $$
declare y integer := extract(year from coalesce(p_date, current_date))::integer; n integer;
begin
  -- Skips any number already used, including imported workbook numbers.
  loop
    insert into public.invoice_counters(series, year, last) values (p_series, y, 1)
    on conflict (series, year) do update set last = public.invoice_counters.last + 1
    returning last into n;
    exit when not exists (select 1 from public.invoice_documents where number = p_series || y || lpad(n::text, 3, '0'));
  end loop;
  return p_series || y || lpad(n::text, 3, '0');
end $$;

-- Recalculates and stores a document's totals from its lines.
create function public._inv_recalculate(p_id uuid) returns public.invoice_documents
language plpgsql security definer set search_path = '' as $$
declare d public.invoice_documents; sub numeric; disc numeric; vat numeric;
begin
  select * into d from public.invoice_documents where id = p_id;
  if d.kind = 'receipt' then
    update public.invoice_documents set subtotal = paid_amount, discount_amount = 0, vat_amount = 0, total = paid_amount where id = p_id returning * into d;
    return d;
  end if;
  update public.invoice_lines set line_total = round(quantity * unit_price, 2) where document_id = p_id;
  select coalesce(sum(line_total), 0) into sub from public.invoice_lines where document_id = p_id;
  disc := case d.discount_kind when 'amount' then least(d.discount_value, sub)
                               when 'percent' then round(sub * d.discount_value / 100, 2) else 0 end;
  vat := round((sub - disc) * d.vat_rate / 100, 2);
  update public.invoice_documents set subtotal = sub, discount_amount = disc, vat_amount = vat, total = sub - disc + vat
  where id = p_id returning * into d;
  return d;
end $$;

create function public._inv_locked(p_id uuid, p_version integer) returns public.invoice_documents
language plpgsql security definer set search_path = '' as $$
declare d public.invoice_documents;
begin
  select * into d from public.invoice_documents where id = p_id for update;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if d.legacy then raise exception 'Imported workbook documents are kept as issued and cannot be changed'; end if;
  if p_version is null or d.version <> p_version then raise exception 'This document changed. Reload it and try again.' using errcode = '40001'; end if;
  return d;
end $$;

-- Writing documents -----------------------------------------------------------
-- p_doc: kind (proforma|invoice, new documents only), customer_id or customer
-- {code,name,address,phone,email,vat_no}, title, issue_date, valid_until,
-- currency, vat_rate, discount_kind, discount_value, terms, show_bank_details.
-- p_lines: [{item_code, description, quantity, unit_price}], replaces all lines.
create function public.save_invoice_document(p_id uuid, p_version integer, p_doc jsonb, p_lines jsonb)
returns public.invoice_documents language plpgsql security definer set search_path = '' as $$
declare
  a public.profiles := public._inv_actor('write');
  d public.invoice_documents;
  cust public.invoice_customers;
  c jsonb := coalesce(p_doc->'customer', '{}');
  l jsonb; pos integer := 0; is_new boolean;
begin
  if p_id is null or jsonb_typeof(p_doc) <> 'object' or jsonb_typeof(coalesce(p_lines, '[]')) <> 'array' then raise exception 'Invalid document'; end if;
  if jsonb_array_length(coalesce(p_lines, '[]')) > 500 then raise exception 'A document can have at most 500 lines'; end if;
  is_new := not exists (select 1 from public.invoice_documents where id = p_id);
  if not is_new then
    d := public._inv_locked(p_id, p_version);
    if d.status not in ('draft', 'returned') then raise exception 'Only draft or returned documents can be edited'; end if;
    if d.kind = 'receipt' then raise exception 'Receipts are changed by recording the payment again'; end if;
  elsif coalesce(p_doc->>'kind', '') not in ('proforma', 'invoice') then
    raise exception 'Choose Proforma invoice or Invoice';
  end if;

  -- Customer: an existing record, or a new one created from the form.
  if nullif(p_doc->>'customer_id', '') is not null then
    select * into cust from public.invoice_customers where id = (p_doc->>'customer_id')::uuid;
    if not found then raise exception 'Customer not found'; end if;
  else
    if length(btrim(coalesce(c->>'name', ''))) not between 1 and 200 then raise exception 'Customer name is required'; end if;
    insert into public.invoice_customers(code, name, address, phone, email, vat_no, created_by)
    values (btrim(coalesce(c->>'code', '')), btrim(c->>'name'), coalesce(c->>'address', ''), btrim(coalesce(c->>'phone', '')),
            btrim(coalesce(c->>'email', '')), btrim(coalesce(c->>'vat_no', '')), a.id)
    returning * into cust;
  end if;
  if coalesce(p_doc->>'currency', '') not in ('GMD', 'USD', 'EUR') then raise exception 'Choose GMD, USD or EUR'; end if;
  if coalesce(p_doc->>'discount_kind', 'none') not in ('none', 'amount', 'percent') then raise exception 'Invalid discount type'; end if;

  if is_new then
    insert into public.invoice_documents(id, kind, number, status, customer_id, customer, currency, prepared_by, prepared_by_name)
    values (p_id, p_doc->>'kind',
      public._inv_next_number('SLI', nullif(p_doc->>'issue_date', '')::date), 'draft', cust.id, '{}', p_doc->>'currency', a.id, a.name);
  end if;
  update public.invoice_documents set
    customer_id = cust.id,
    customer = jsonb_build_object('code', cust.code, 'name', cust.name, 'address', cust.address, 'phone', cust.phone, 'email', cust.email, 'vat_no', cust.vat_no),
    title = btrim(coalesce(p_doc->>'title', '')),
    issue_date = coalesce(nullif(p_doc->>'issue_date', '')::date, current_date),
    valid_until = btrim(coalesce(p_doc->>'valid_until', '')),
    currency = p_doc->>'currency',
    vat_rate = coalesce(nullif(p_doc->>'vat_rate', '')::numeric, (select default_vat from public.invoice_settings)),
    discount_kind = coalesce(p_doc->>'discount_kind', 'none'),
    discount_value = coalesce(nullif(p_doc->>'discount_value', '')::numeric, 0),
    terms = coalesce(p_doc->>'terms', ''),
    show_bank_details = coalesce((p_doc->>'show_bank_details')::boolean, false),
    status = 'draft', updated_at = now(), version = version + case when is_new then 0 else 1 end
  where id = p_id;

  delete from public.invoice_lines where document_id = p_id;
  for l in select * from jsonb_array_elements(coalesce(p_lines, '[]')) loop
    pos := pos + 1;
    if length(btrim(coalesce(l->>'description', ''))) = 0 then raise exception 'Line % needs a description', pos; end if;
    if coalesce((l->>'quantity')::numeric, -1) < 0 or coalesce((l->>'unit_price')::numeric, -1) < 0 then raise exception 'Line % needs a quantity and price of zero or more', pos; end if;
    insert into public.invoice_lines(document_id, position, item_code, description, quantity, unit_price, line_total)
    values (p_id, pos, btrim(coalesce(l->>'item_code', '')), btrim(l->>'description'), (l->>'quantity')::numeric, (l->>'unit_price')::numeric, 0);
  end loop;

  d := public._inv_recalculate(p_id);
  perform public._inv_event(p_id, a, case when is_new then 'created' else 'edited' end, '', jsonb_build_object('total', d.total, 'lines', pos));
  return d;
end $$;

create function public.submit_invoice_document(p_id uuid, p_version integer)
returns public.invoice_documents language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._inv_actor('write'); d public.invoice_documents;
begin
  d := public._inv_locked(p_id, p_version);
  if d.status not in ('draft', 'returned') then raise exception 'Only draft or returned documents can be submitted'; end if;
  if d.kind <> 'receipt' and not exists (select 1 from public.invoice_lines where document_id = p_id) then raise exception 'Add at least one line before submitting'; end if;
  update public.invoice_documents set status = 'submitted', submitted_at = now(), review_note = '', version = version + 1, updated_at = now()
  where id = p_id returning * into d;
  perform public._inv_event(p_id, a, 'submitted');
  return d;
end $$;

-- Approve (stamp) or return with a reason. Approving a receipt updates the invoice it pays.
create function public.review_invoice_document(p_id uuid, p_version integer, p_approve boolean, p_note text default '')
returns public.invoice_documents language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._inv_actor('read'); d public.invoice_documents; inv public.invoice_documents;
begin
  if not public.invoice_can_approve(a.id) then raise exception 'You are not an approver' using errcode = '42501'; end if;
  d := public._inv_locked(p_id, p_version);
  if d.status <> 'submitted' then raise exception 'Only submitted documents can be reviewed'; end if;
  if d.prepared_by = a.id then raise exception 'You cannot approve or return a document you prepared' using errcode = '42501'; end if;
  if not p_approve and length(btrim(coalesce(p_note, ''))) = 0 then raise exception 'Say why the document is returned'; end if;
  if p_approve then
    update public.invoice_documents set status = 'approved', approved_by = a.id, approved_by_name = a.name, approved_at = now(),
      review_note = btrim(coalesce(p_note, '')), version = version + 1, updated_at = now() where id = p_id returning * into d;
    if d.kind = 'receipt' then
      update public.invoice_documents set paid_amount = paid_amount + d.paid_amount, version = version + 1, updated_at = now(),
        status = case when paid_amount + d.paid_amount >= total then 'paid' else status end
      where id = d.source_id returning * into inv;
      perform public._inv_event(inv.id, a, case when inv.status = 'paid' then 'paid' else 'payment' end, '', jsonb_build_object('receipt', d.number, 'amount', d.paid_amount));
    end if;
    perform public._inv_event(p_id, a, 'approved', btrim(coalesce(p_note, '')));
  else
    update public.invoice_documents set status = 'returned', review_note = btrim(p_note), version = version + 1, updated_at = now()
    where id = p_id returning * into d;
    perform public._inv_event(p_id, a, 'returned', btrim(p_note));
  end if;
  return d;
end $$;

-- An approved proforma becomes a new draft invoice with the same contents.
create function public.convert_proforma_to_invoice(p_id uuid, p_version integer, p_new_id uuid)
returns public.invoice_documents language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._inv_actor('write'); p public.invoice_documents; d public.invoice_documents;
begin
  p := public._inv_locked(p_id, p_version);
  if p.kind <> 'proforma' or p.status <> 'approved' then raise exception 'Only an approved proforma invoice can be converted'; end if;
  insert into public.invoice_documents(id, kind, number, status, customer_id, customer, title, issue_date, valid_until, currency, vat_rate,
    discount_kind, discount_value, terms, show_bank_details, source_id, prepared_by, prepared_by_name)
  values (p_new_id, 'invoice', public._inv_next_number('SLI', current_date), 'draft', p.customer_id, p.customer, p.title, current_date, '',
    p.currency, p.vat_rate, p.discount_kind, p.discount_value, p.terms, p.show_bank_details, p.id, a.id, a.name);
  insert into public.invoice_lines(document_id, position, item_code, description, quantity, unit_price, line_total)
  select p_new_id, position, item_code, description, quantity, unit_price, 0 from public.invoice_lines where document_id = p.id;
  d := public._inv_recalculate(p_new_id);
  update public.invoice_documents set status = 'converted', version = version + 1, updated_at = now() where id = p.id;
  perform public._inv_event(p.id, a, 'converted', '', jsonb_build_object('invoice', d.number));
  perform public._inv_event(p_new_id, a, 'created', '', jsonb_build_object('from', p.number));
  return d;
end $$;

-- A payment against an approved invoice becomes a draft receipt.
create function public.record_invoice_payment(p_invoice_id uuid, p_receipt_id uuid, p_amount numeric, p_date date, p_method text, p_reference text default '')
returns public.invoice_documents language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._inv_actor('write'); inv public.invoice_documents; d public.invoice_documents; outstanding numeric;
begin
  select * into inv from public.invoice_documents where id = p_invoice_id;
  if not found or inv.kind <> 'invoice' or inv.status <> 'approved' or inv.legacy then raise exception 'Payments are recorded against an approved invoice'; end if;
  outstanding := inv.total - inv.paid_amount - coalesce((select sum(paid_amount) from public.invoice_documents
    where source_id = inv.id and kind = 'receipt' and status in ('draft', 'submitted', 'returned')), 0);
  if p_amount is null or p_amount <= 0 or p_amount > outstanding then raise exception 'Enter an amount between 0 and the outstanding %', outstanding; end if;
  if length(btrim(coalesce(p_method, ''))) = 0 then raise exception 'Say how it was paid'; end if;
  insert into public.invoice_documents(id, kind, number, status, customer_id, customer, title, issue_date, currency, vat_rate,
    paid_amount, payment_method, payment_reference, payment_date, source_id, prepared_by, prepared_by_name)
  values (p_receipt_id, 'receipt', public._inv_next_number('RCT', coalesce(p_date, current_date)), 'draft', inv.customer_id, inv.customer,
    'Payment for invoice ' || inv.number, coalesce(p_date, current_date), inv.currency, 0, round(p_amount, 2), btrim(p_method),
    btrim(coalesce(p_reference, '')), coalesce(p_date, current_date), inv.id, a.id, a.name);
  d := public._inv_recalculate(p_receipt_id);
  perform public._inv_event(p_receipt_id, a, 'created', '', jsonb_build_object('invoice', inv.number, 'amount', d.total));
  return d;
end $$;

-- Cancelling keeps the document and its number. Drafts: anyone with write
-- access. Approved documents (not yet converted or paid): approvers only.
create function public.cancel_invoice_document(p_id uuid, p_version integer, p_note text)
returns public.invoice_documents language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._inv_actor('read'); d public.invoice_documents;
begin
  d := public._inv_locked(p_id, p_version);
  if length(btrim(coalesce(p_note, ''))) = 0 then raise exception 'Say why the document is cancelled'; end if;
  if d.status in ('draft', 'returned', 'submitted') then
    if public.invoice_level(a.id) <> 'write' then raise exception 'You do not have write access to invoicing' using errcode = '42501'; end if;
  elsif d.status = 'approved' then
    if not public.invoice_can_approve(a.id) then raise exception 'Only an approver can cancel an approved document' using errcode = '42501'; end if;
    if d.kind = 'invoice' and d.paid_amount > 0 then raise exception 'This invoice has payments recorded'; end if;
  else
    raise exception 'This document cannot be cancelled';
  end if;
  update public.invoice_documents set status = 'cancelled', review_note = btrim(p_note), version = version + 1, updated_at = now()
  where id = p_id returning * into d;
  perform public._inv_event(p_id, a, 'cancelled', btrim(p_note));
  return d;
end $$;

-- Owner tools -------------------------------------------------------------------
create function public.list_invoice_people() returns table(id uuid, name text, role text, eligible boolean, level text, approver boolean, owner boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is distinct from (select owner_id from public.invoice_settings) then raise exception 'Only the invoicing owner manages access' using errcode = '42501'; end if;
  return query select p.id, p.name, p.role, r.invoice_eligible, public.invoice_level(p.id),
    exists (select 1 from public.invoice_approvers v where v.profile_id = p.id), p.id = (select owner_id from public.invoice_settings)
  from public.profiles p join public.staff_roles r on r.key = p.role where p.active order by p.name;
end $$;

create function public.set_invoice_access(p_profile uuid, p_level text, p_approver boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare owner uuid := (select owner_id from public.invoice_settings); t public.profiles; eligible boolean;
begin
  if auth.uid() is distinct from owner then raise exception 'Only the invoicing owner manages access' using errcode = '42501'; end if;
  if p_profile = owner then raise exception 'The owner always has full access'; end if;
  select * into t from public.profiles where id = p_profile and active;
  if not found then raise exception 'Choose an active staff member'; end if;
  select invoice_eligible into eligible from public.staff_roles where key = t.role;
  if p_level not in ('none', 'read', 'write') then raise exception 'Access must be none, read or write'; end if;
  if p_level <> 'none' and not eligible then raise exception 'Their role cannot be given invoice access'; end if;
  if p_approver and p_level = 'none' then raise exception 'An approver needs read or write access'; end if;
  if p_level = 'none' then delete from public.invoice_access where profile_id = p_profile;
  else
    insert into public.invoice_access(profile_id, level, granted_by) values (p_profile, p_level, auth.uid())
    on conflict (profile_id) do update set level = excluded.level, granted_by = excluded.granted_by, granted_at = now();
  end if;
  if p_approver then insert into public.invoice_approvers(profile_id, added_by) values (p_profile, auth.uid()) on conflict do nothing;
  else delete from public.invoice_approvers where profile_id = p_profile; end if;
  insert into public.energy_access_audit(actor, subject, action, detail)
  values (auth.uid(), p_profile, 'invoice_access', jsonb_build_object('level', p_level, 'approver', p_approver));
end $$;

-- Letterhead, default VAT, bank details per currency, and the stamp image.
create function public.update_invoice_settings(p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is distinct from (select owner_id from public.invoice_settings) then raise exception 'Only the invoicing owner changes settings' using errcode = '42501'; end if;
  if jsonb_typeof(p->'company') <> 'object' or length(btrim(coalesce(p->'company'->>'name', ''))) = 0 then raise exception 'The company name is required'; end if;
  if jsonb_typeof(coalesce(p->'bank_details', '{}')) <> 'object' then raise exception 'Invalid bank details'; end if;
  update public.invoice_settings set
    company = jsonb_build_object('name', btrim(p->'company'->>'name'), 'address', coalesce(p->'company'->>'address', ''), 'phone', coalesce(p->'company'->>'phone', '')),
    default_vat = coalesce(nullif(p->>'default_vat', '')::numeric, default_vat),
    bank_details = coalesce(p->'bank_details', '{}'),
    footer = coalesce(p->>'footer', footer);
  insert into public.energy_access_audit(actor, subject, action, detail) values (auth.uid(), null, 'invoice_settings', '{}');
end $$;
create function public.set_invoice_stamp(p_image text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is distinct from (select owner_id from public.invoice_settings) then raise exception 'Only the invoicing owner changes the stamp' using errcode = '42501'; end if;
  if p_image is null or p_image = '' then delete from public.invoice_stamp;
  else
    if p_image !~ '^data:image/(png|jpeg);base64,' or length(p_image) > 700000 then raise exception 'Use a PNG or JPEG image under 500 KB'; end if;
    insert into public.invoice_stamp(id, image) values (true, p_image) on conflict (id) do update set image = excluded.image;
  end if;
  insert into public.energy_access_audit(actor, subject, action, detail) values (auth.uid(), null, 'invoice_stamp', jsonb_build_object('removed', p_image is null or p_image = ''));
end $$;

-- Grants -------------------------------------------------------------------------
revoke all on function public.invoice_level(uuid), public.invoice_can_approve(uuid), public.my_invoice_rights(),
  public._inv_actor(text), public._inv_event(uuid, public.profiles, text, text, jsonb), public._inv_next_number(text, date),
  public._inv_recalculate(uuid), public._inv_locked(uuid, integer),
  public.save_invoice_document(uuid, integer, jsonb, jsonb), public.submit_invoice_document(uuid, integer),
  public.review_invoice_document(uuid, integer, boolean, text), public.convert_proforma_to_invoice(uuid, integer, uuid),
  public.record_invoice_payment(uuid, uuid, numeric, date, text, text), public.cancel_invoice_document(uuid, integer, text),
  public.list_invoice_people(), public.set_invoice_access(uuid, text, boolean),
  public.update_invoice_settings(jsonb), public.set_invoice_stamp(text)
  from public, anon, authenticated;
grant execute on function public.my_invoice_rights(), public.save_invoice_document(uuid, integer, jsonb, jsonb),
  public.submit_invoice_document(uuid, integer), public.review_invoice_document(uuid, integer, boolean, text),
  public.convert_proforma_to_invoice(uuid, integer, uuid), public.record_invoice_payment(uuid, uuid, numeric, date, text, text),
  public.cancel_invoice_document(uuid, integer, text), public.list_invoice_people(), public.set_invoice_access(uuid, text, boolean),
  public.update_invoice_settings(jsonb), public.set_invoice_stamp(text)
  to authenticated;
-- RLS policies call invoice_level() as the reading user.
grant execute on function public.invoice_level(uuid) to authenticated;

alter publication supabase_realtime add table public.invoice_documents, public.invoice_events;

commit;
