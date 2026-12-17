-- Migration 017: NAWEC spare parts, monthly O&M, tenders and old debts.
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

set role authenticated;
-- A technician has no report access: cannot write, reads nothing.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a04');
select pg_temp.refused($q$select public.save_sales_account('00000000-0000-4000-8000-0000000ac001', null, '{"register":"tenders","description":"x","amount":1}')$q$, 'You do not have write access to the sales report');

-- Sales records one row of each kind.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a02');
do $$ declare r public.sales_accounts; begin
  r := public.save_sales_account('00000000-0000-4000-8000-0000000ac001', null,
    '{"register":"nawec_spares","customer":"Example Utility","description":"Pump elements","amount":"1000.50","currency":"EUR","status":"ETA end of March"}');
  if r.paid <> 0 or r.version <> 1 or r.status <> 'ETA end of March' then raise exception 'FAIL: spares row'; end if;
  r := public.save_sales_account('00000000-0000-4000-8000-0000000ac002', null,
    '{"register":"monthly_om","reference":"OM-01","description":"May","amount":"3675000","currency":"GMD","fx_amount":"50000","fx_currency":"EUR","paid":"3675000"}');
  if r.fx_amount <> 50000 or r.paid <> 3675000 then raise exception 'FAIL: O&M row'; end if;
  r := public.save_sales_account('00000000-0000-4000-8000-0000000ac003', null,
    '{"register":"old_debts","category":"Commodities","customer":"Example Trader","description":"50kg sugar","qty":"10","unit_price":"2250","amount":"1","paid":"5000"}');
  if r.amount <> 22500 then raise exception 'FAIL: amount from qty x price %', r.amount; end if;
  r := public.save_sales_account('00000000-0000-4000-8000-0000000ac004', null,
    '{"register":"tenders","entry_date":"2026-12-02","customer":"Example Ministry","description":"Fertiliser","amount":"198750"}');
end $$;
select pg_temp.refused($q$select public.save_sales_account('00000000-0000-4000-8000-0000000ac009', null, '{"register":"other","description":"x","amount":1}')$q$, 'Choose a register');
select pg_temp.refused($q$select public.save_sales_account('00000000-0000-4000-8000-0000000ac009', null, '{"register":"tenders","description":" ","amount":1}')$q$, 'Describe what this row is for');
select pg_temp.refused($q$select public.save_sales_account('00000000-0000-4000-8000-0000000ac009', null, '{"register":"tenders","description":"x","amount":1,"fx_amount":5}')$q$, 'Give both the other amount%');

-- Updating the paid total keeps the old figures in the history; a stale version is refused.
do $$ declare r public.sales_accounts; begin
  r := public.save_sales_account('00000000-0000-4000-8000-0000000ac001', 1,
    '{"register":"nawec_spares","customer":"Example Utility","description":"Pump elements","amount":"1000.50","currency":"EUR","paid":"400","status":"Delivered"}');
  if r.version <> 2 or r.paid <> 400 or r.updated_by_name is null then raise exception 'FAIL: update'; end if;
  if (select (before->>'paid')::numeric from public.sales_account_events where account_id = r.id and action = 'changed') <> 0 then raise exception 'FAIL: history'; end if;
end $$;
select pg_temp.refused($q$select public.save_sales_account('00000000-0000-4000-8000-0000000ac001', 1, '{"register":"nawec_spares","description":"x","amount":1}')$q$, 'This row changed%');
select pg_temp.refused($q$select public.save_sales_account('00000000-0000-4000-8000-0000000ac001', 2, '{"register":"tenders","description":"x","amount":1}')$q$, 'A row cannot move%');

-- Cancelling keeps the row, with a reason; it cannot then be changed.
select pg_temp.refused($q$select public.cancel_sales_account('00000000-0000-4000-8000-0000000ac004', 1, '')$q$, 'Say why%');
select public.cancel_sales_account('00000000-0000-4000-8000-0000000ac004', 1, 'Entered twice');
select pg_temp.refused($q$select public.save_sales_account('00000000-0000-4000-8000-0000000ac004', 2, '{"register":"tenders","description":"x","amount":1}')$q$, 'This row is cancelled');

-- Finance reads the registers; the technician reads nothing.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a03');
do $$ begin
  if (select count(*) from public.sales_accounts) <> 4 or (select count(*) from public.sales_account_events) <> 6 then raise exception 'FAIL: finance reads'; end if;
end $$;
select pg_temp.as_user('00000000-0000-4000-8000-000000000a04');
do $$ begin if exists (select 1 from public.sales_accounts) then raise exception 'FAIL: technician reads registers'; end if; end $$;
reset role;
do $$ begin
  begin
    set local role authenticated;
    insert into public.sales_accounts(id, register, description, amount, recorded_by_name) values (gen_random_uuid(), 'tenders', 'x', 1, 'x');
    raise exception 'FAIL: direct insert allowed';
  exception when insufficient_privilege then null; end;
end $$;
select 'PASS: NAWEC spares, monthly O&M, tenders and old debts keep a running paid total with history, for report users only.';
