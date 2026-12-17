-- Migration 016: a line with no preferred price is priced at the target markup.
create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', p::text, false); end $$;

set role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000000a02');
do $$ declare d public.sales_deals; begin
  d := public.save_deal('00000000-0000-4000-8000-00000000de04', null,
    '{"customer_name":"Target Co","currency":"GMD","target_markup":"15","min_markup":"10","discount_pct":"0","vat_rate":"15","tax_mode":"added"}',
    '[{"description":"Battery","qty":2,"unit_cost":1000,"price":null,"bundle":""},{"description":"Installation","qty":1,"unit_cost":0,"price":500,"bundle":""}]', '[]');
  if (select unit_price from public.sales_deal_lines where deal_id = d.id and position = 1) <> 1150 then raise exception 'FAIL: default price not at target'; end if;
  if (select line_check from public.sales_deal_lines where deal_id = d.id and position = 1) <> 'OK' then raise exception 'FAIL: line check at target'; end if;
  if d.net_sales <> 2800 or d.decision <> 'PROFITABLE - WITHIN TARGET' or d.needs_ok then raise exception 'FAIL: target deal % %', d.net_sales, d.decision; end if;
end $$;
-- The converted workbook deal keeps its figures.
do $$ begin
  if (select net_sales from public.sales_deals where id = '00000000-0000-4000-8000-00000000de01') <> 578096.5 then raise exception 'FAIL: closed deal changed'; end if;
end $$;
reset role;
select 'PASS: deal lines with no preferred price use the target markup; closed deals keep their figures.';
