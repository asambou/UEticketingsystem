-- Migration 015: cash sales book and workbook invoice status.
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
select pg_temp.as_user('00000000-0000-4000-8000-000000000a04');
select pg_temp.refused($q$select public.add_sales_entry('00000000-0000-4000-8000-00000000c001', 'energy', current_date, 'X', 'Item', 1, 100)$q$, 'You do not have write access to the sales report');
do $$ begin if exists (select 1 from public.sales_business_lines) then raise exception 'FAIL: technician reads the report'; end if; end $$;

select pg_temp.as_user('00000000-0000-4000-8000-000000000a02');
do $$ declare e public.sales_entries; begin
  e := public.add_sales_entry('00000000-0000-4000-8000-00000000c001', 'commodities', current_date, 'Fatou', 'Sunflower oil 5 litre', 3, 850.5);
  if e.amount <> 2551.5 or e.recorded_by_name <> 'Aminata Yatim' then raise exception 'FAIL: entry %', e.amount; end if;
  e := public.cancel_sales_entry(e.id, 'Entered twice');
  if not e.cancelled then raise exception 'FAIL: cancel'; end if;
end $$;
select pg_temp.refused($q$select public.cancel_sales_entry('00000000-0000-4000-8000-00000000c001', 'again')$q$, 'Sale not found or already cancelled');
select pg_temp.refused($q$select public.add_sales_entry('00000000-0000-4000-8000-00000000c002', 'energy', current_date + 30, '', 'Item', 1, 1)$q$, 'Enter the sale date%');
select pg_temp.refused($q$select public.add_sales_entry('00000000-0000-4000-8000-00000000c002', 'groceries', current_date, '', 'Item', 1, 1)$q$, 'Choose a business line');
select pg_temp.refused($q$select public.add_sales_entry('00000000-0000-4000-8000-00000000c002', 'energy', current_date, '', 'Item', 0, 1)$q$, 'Quantity must be more than zero');
select pg_temp.refused($q$update public.sales_entries set amount = 1$q$, 'permission denied%');
do $$ begin
  if (select count(*) from public.sales_business_lines) <> 3 or (select count(*) from public.sales_entries) <> 1 then raise exception 'FAIL: reads'; end if;
end $$;
reset role;
-- The workbook status belongs to imported documents only.
select pg_temp.refused($q$update public.invoice_documents set workbook_status = 'paid' where not legacy$q$, '%workbook_status_legacy%');
select 'PASS: cash sales book with cancel-only corrections; workbook status only on imported invoices.';
