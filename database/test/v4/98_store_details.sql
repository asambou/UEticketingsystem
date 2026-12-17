-- Migration 019: store details.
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
select pg_temp.refused($q$select public.save_stock_store_details((select id from public.stock_stores where is_main), 'x', '', '', '', '')$q$, 'You do not have write access to stock');
select pg_temp.as_user('00000000-0000-4000-8000-000000000a05');
do $$ declare s public.stock_stores; begin
  s := public.save_stock_store_details((select id from public.stock_stores where is_main), ' Kairaba Avenue ', 'Store Keeper', ' Keeper@Example.TEST ', '7000000', '24/7');
  if s.location <> 'Kairaba Avenue' or s.keeper_email <> 'keeper@example.test' or s.hours <> '24/7' then raise exception 'FAIL: details saved'; end if;
end $$;
select pg_temp.refused($q$select public.save_stock_store_details((select id from public.stock_stores where is_main), '', '', 'not-an-email', '', '')$q$, 'That email address does not look right');
select pg_temp.refused($q$select public.save_stock_store_details('00000000-0000-4000-8000-0000000000ff', '', '', '', '', '')$q$, 'Store not found');
reset role;
select 'PASS: store details are saved by stock writers, with a checked email.';
