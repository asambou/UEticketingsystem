-- Migration 018: stock in several stores, one ID per unit or batch, taken out once.
create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', p::text, false); end $$;
create or replace function pg_temp.refused(p_sql text, p_like text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'FAIL: expected refusal: %', p_sql;
exception when others then
  if sqlerrm like 'FAIL:%' then raise; end if;
  if sqlerrm not like p_like then raise exception 'FAIL: wrong refusal for %: %', p_sql, sqlerrm; end if;
end $$;
create or replace function pg_temp.left_of(p_code text, p_store text default null) returns numeric language sql as $$
  select coalesce(sum(case when m.to_store is not null and (p_store is null or m.to_store = st.id) then m.qty else 0 end), 0)
       - coalesce(sum(case when m.from_store is not null and (p_store is null or m.from_store = st.id) then m.qty else 0 end), 0)
  from public.stock_lots l join public.stock_moves m on m.lot_id = l.id
  left join public.stock_stores st on st.name = p_store
  where l.code = p_code
$$;
create temporary table t_codes(k text primary key, code text);
grant all on t_codes to authenticated;

do $$ begin
  if public._stock_codes('ug000012, UG000014-UG000016') <> array['UG000012', 'UG000014', 'UG000015', 'UG000016'] then raise exception 'FAIL: code list'; end if;
  if (select count(*) from public.stock_products where catalogue_name is not null) <> (select count(*) from public.material_catalogue) then raise exception 'FAIL: catalogue products'; end if;
  if (select tracking from public.stock_products where name = 'Lithium battery 5kWh') <> 'unit' or (select tracking from public.stock_products where name = 'Solar mounting rail') <> 'batch' then
    raise exception 'FAIL: tracking from unit'; end if;
end $$;

set role authenticated;
-- A technician reads stock but cannot receive it; Sales reads too.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a04');
do $$ begin if (select count(*) from public.stock_stores) <> 1 then raise exception 'FAIL: technician reads stores'; end if; end $$;
select pg_temp.refused($q$select public.save_stock_store('00000000-0000-4000-8000-00000000bb01', 'Brikama store')$q$, 'You do not have write access to stock');

-- Management receives: three batteries (one ID each) and 100 m of rail (one batch ID).
select pg_temp.as_user('00000000-0000-4000-8000-000000000a05');
do $$ declare main uuid := (select id from public.stock_stores where is_main); bat uuid := (select id from public.stock_products where name = 'Lithium battery 5kWh');
  rail uuid := (select id from public.stock_products where name = 'Solar mounting rail'); r record; i int := 0;
begin
  perform public.save_stock_store('00000000-0000-4000-8000-00000000bb01', 'Brikama store');
  for r in select * from public.receive_stock(bat, main, 3, 45000, array['SN-A', 'SN-B'], 'Example Supplier') loop
    i := i + 1; insert into t_codes values ('bat' || i, r.code);
  end loop;
  if i <> 3 or (select serial from public.stock_lots where code = (select code from t_codes where k = 'bat2')) <> 'SN-B' then raise exception 'FAIL: unit receipt'; end if;
  for r in select * from public.receive_stock(rail, main, 100, 350) loop insert into t_codes values ('rail', r.code); end loop;
  if pg_temp.left_of((select code from t_codes where k = 'rail')) <> 100 then raise exception 'FAIL: batch receipt'; end if;
  perform public.transfer_stock((select code from t_codes where k = 'bat3'), null, main, '00000000-0000-4000-8000-00000000bb01', 'For Brikama jobs');
  if pg_temp.left_of((select code from t_codes where k = 'bat3'), 'Brikama store') <> 1 or pg_temp.left_of((select code from t_codes where k = 'bat3'), 'Main store') <> 0 then raise exception 'FAIL: transfer'; end if;
end $$;
select pg_temp.refused($q$select public.receive_stock((select id from public.stock_products where name = 'Lithium battery 5kWh'), (select id from public.stock_stores where is_main), 1.5)$q$, 'Units are received as a whole number%');

-- A ticket uses battery 1 and 30 m of rail; the same battery cannot be used again.
do $$ declare t uuid := (select id from public.tickets order by number limit 1); begin
  if public.use_stock_on_ticket(t, (select code from t_codes where k = 'bat1')) <> 1 then raise exception 'FAIL: ticket use'; end if;
  perform public.use_stock_on_ticket(t, (select code from t_codes where k = 'rail'), 30);
  if (select count(*) from public.ticket_materials where ticket_id = t and lot_id is not null) <> 2 then raise exception 'FAIL: ticket materials linked'; end if;
  if pg_temp.left_of((select code from t_codes where k = 'rail')) <> 70 then raise exception 'FAIL: rail after ticket'; end if;
end $$;
select pg_temp.refused(format($q$select public.use_stock_on_ticket((select id from public.tickets order by number limit 1), %L)$q$, (select code from t_codes where k = 'bat1')), '% is already out of stock');
select pg_temp.refused(format($q$select public.use_stock_on_ticket((select id from public.tickets order by number limit 1), %L, 500)$q$, (select code from t_codes where k = 'rail')), 'Batch % has only 70%');

-- An invoice lists battery 1 (already used on the ticket: billed, not taken again),
-- battery 2 (taken), the 30 m of rail (billed) and an ID that does not exist (warning).
select pg_temp.as_user('00000000-0000-4000-8000-000000000a02');
do $$ declare d public.invoice_documents; begin
  d := public.save_invoice_document('00000000-0000-4000-8000-00000000d5a1', null,
    '{"kind":"invoice","currency":"GMD","customer":{"name":"Stock Test Co"},"title":"Backup system","issue_date":"2026-12-17","vat_rate":"0"}',
    format('[{"item_code":"%s","description":"Battery","quantity":1,"unit_price":60000},{"item_code":"%s","description":"Battery","quantity":1,"unit_price":60000},{"item_code":"%s","description":"Rail","quantity":30,"unit_price":500},{"item_code":"UG999999","description":"Mystery","quantity":1,"unit_price":1},{"description":"Installation","quantity":1,"unit_price":5000}]',
      (select code from t_codes where k = 'bat1'), (select code from t_codes where k = 'bat2'), (select code from t_codes where k = 'rail'))::jsonb);
  perform public.submit_invoice_document(d.id, d.version);
end $$;
select pg_temp.as_user('00000000-0000-4000-8000-000000000a01');
select public.review_invoice_document('00000000-0000-4000-8000-00000000d5a1', (select version from public.invoice_documents where id = '00000000-0000-4000-8000-00000000d5a1'), true, 'OK');
do $$ begin
  if pg_temp.left_of((select code from t_codes where k = 'bat2')) <> 0 then raise exception 'FAIL: battery 2 not taken'; end if;
  if pg_temp.left_of((select code from t_codes where k = 'rail')) <> 70 then raise exception 'FAIL: rail taken twice'; end if;
  if (select count(*) from public.stock_moves where billed_document_id = '00000000-0000-4000-8000-00000000d5a1') <> 2 then raise exception 'FAIL: ticket moves billed'; end if;
  if (select count(*) from public.stock_moves where document_id = '00000000-0000-4000-8000-00000000d5a1' and kind = 'invoice') <> 1 then raise exception 'FAIL: one invoice move'; end if;
  if (select count(*) from public.stock_warnings where code = 'UG999999' and not resolved) <> 1 then raise exception 'FAIL: warning for unknown ID'; end if;
end $$;
-- Cancelling the approved invoice puts battery 2 back and un-bills the ticket stock.
select public.cancel_invoice_document('00000000-0000-4000-8000-00000000d5a1', (select version from public.invoice_documents where id = '00000000-0000-4000-8000-00000000d5a1'), 'Customer cancelled');
do $$ begin
  if pg_temp.left_of((select code from t_codes where k = 'bat2'), 'Main store') <> 1 then raise exception 'FAIL: battery 2 not back'; end if;
  if exists (select 1 from public.stock_moves where billed_document_id = '00000000-0000-4000-8000-00000000d5a1') then raise exception 'FAIL: still billed'; end if;
end $$;
select public.resolve_stock_warning((select id from public.stock_warnings where code = 'UG999999'));

-- A cash sale of battery 3 takes it from the Brikama store; cancelling the sale puts it back there.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a02');
do $$ declare e public.sales_entries; begin
  e := public.add_stock_sale('00000000-0000-4000-8000-00000000e5a1', 'energy', current_date, 'Walk-in', (select code from t_codes where k = 'bat3'), null, 62000);
  if e.item <> 'Lithium battery 5kWh' or e.qty <> 1 or e.amount <> 62000 then raise exception 'FAIL: stock sale entry % % %', e.item, e.qty, e.amount; end if;
  if pg_temp.left_of((select code from t_codes where k = 'bat3')) <> 0 then raise exception 'FAIL: sold battery still in stock'; end if;
  perform public.cancel_sales_entry(e.id, 'Wrong customer');
  if pg_temp.left_of((select code from t_codes where k = 'bat3'), 'Brikama store') <> 1 then raise exception 'FAIL: cancelled sale not returned'; end if;
end $$;
select pg_temp.refused($q$select public.receive_stock((select id from public.stock_products limit 1), (select id from public.stock_stores where is_main), 1)$q$, 'You do not have write access to stock');

-- Counting and returns by the store admin.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a05');
do $$ begin
  if public.count_stock((select code from t_codes where k = 'rail'), (select id from public.stock_stores where is_main), 65, 'Recount after job') <> -5 then raise exception 'FAIL: count'; end if;
  perform public.return_stock((select id from public.stock_moves where kind = 'ticket' and lot_id = (select id from public.stock_lots where code = (select code from t_codes where k = 'bat1'))),
    (select id from public.stock_stores where is_main), 'Not installed');
  if pg_temp.left_of((select code from t_codes where k = 'bat1')) <> 1 then raise exception 'FAIL: return'; end if;
end $$;
select pg_temp.refused(format($q$select public.count_stock(%L, (select id from public.stock_stores where is_main), 2, 'x')$q$, (select code from t_codes where k = 'bat1')), 'A unit is either there%');
select pg_temp.refused($q$select public.save_stock_store((select id from public.stock_stores where is_main), 'Main store', false)$q$, 'The main store cannot be closed');

-- A new material becomes a stock product.
select public.add_catalogue_item('Lithium battery 20kWh', 'Unit');
do $$ begin
  if (select tracking from public.stock_products where name = 'Lithium battery 20kWh') <> 'unit' then raise exception 'FAIL: new material not a product'; end if;
end $$;
reset role;
do $$ begin
  begin
    set local role authenticated;
    insert into public.stock_moves(lot_id, kind, qty, to_store, by_name) select id, 'receive', 1, (select id from public.stock_stores where is_main), 'x' from public.stock_lots limit 1;
    raise exception 'FAIL: direct insert allowed';
  exception when insufficient_privilege then null; end;
end $$;
select 'PASS: stock is received with IDs, moved between stores, and taken out once by tickets, invoices or cash sales.';
