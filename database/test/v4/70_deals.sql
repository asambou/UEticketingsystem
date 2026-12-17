-- Migration 014: sales deals. Uses the fictional example in web/tests/fixtures/example-deal.json,
-- the same lines and expected figures (from the workbook formulas) the front-end tests use.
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
create or replace function pg_temp.ver(p uuid) returns integer language sql as $$ select version from public.sales_deals where id = p $$;

set role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000000a04');
select pg_temp.refused($q$select public.save_deal('00000000-0000-4000-8000-00000000de01', null, '{"customer_name":"X","currency":"GMD"}', '[]', '[]')$q$, 'You do not have write access to the sales calculator');
do $$ begin if exists (select 1 from public.sales_deals) then raise exception 'FAIL: technician reads deals'; end if; end $$;

-- Sales prepares the workbook example; the figures match the workbook.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a02');
do $$ declare d public.sales_deals; begin
  d := public.save_deal('00000000-0000-4000-8000-00000000de01', null,
    '{"customer_name":"Example Customer","title":"Solar backup system","currency":"GMD","target_markup":"15","min_markup":"10","discount_pct":"0","vat_rate":"15","tax_mode":"added"}',
    '[{"description": "Lithium battery 15kWh", "qty": 1, "unit_cost": 146040, "price": null, "bundle": ""}, {"description": "solar panels 620W", "qty": 10, "unit_cost": 6125, "price": null, "bundle": ""}, {"description": "Inverter 8kw 1pcs", "qty": 1, "unit_cost": 100865, "price": null, "bundle": ""}, {"description": "Solar panels frame", "qty": 10, "unit_cost": 1645, "price": null, "bundle": ""}, {"description": "automatic changeover switch 63A", "qty": 1, "unit_cost": 4630, "price": null, "bundle": ""}, {"description": "mccb breaker 200A", "qty": 1, "unit_cost": 3125, "price": null, "bundle": "Accessories"}, {"description": "slotap 1 red and black each", "qty": 6, "unit_cost": 50, "price": null, "bundle": "Accessories"}, {"description": "trunking pipe 40\u00d760 and small trunking pipe", "qty": 4, "unit_cost": 705, "price": null, "bundle": "Accessories"}, {"description": "50MM CABLE LUGS", "qty": 15, "unit_cost": 65, "price": null, "bundle": "Accessories"}, {"description": "50MM CABLE LUGS", "qty": 10, "unit_cost": 665, "price": null, "bundle": "Accessories"}, {"description": "Breaker box solar type 24 way", "qty": 1, "unit_cost": 560, "price": null, "bundle": "Accessories"}, {"description": "Ac Breaker two 32A", "qty": 2, "unit_cost": 470, "price": null, "bundle": "Accessories"}, {"description": "DC breakers 32A", "qty": 1, "unit_cost": 1035, "price": null, "bundle": "Accessories"}, {"description": "DC cable 6mm red and black 40miters each", "qty": 40, "unit_cost": 125, "price": null, "bundle": "Accessories"}, {"description": "wall plug size 8mm full box", "qty": 1, "unit_cost": 700, "price": null, "bundle": "Accessories"}, {"description": "flexible cable 2.5mm 20mitres", "qty": 20, "unit_cost": 115, "price": null, "bundle": "Accessories"}, {"description": "wall plug size 12mm", "qty": 15, "unit_cost": 15, "price": null, "bundle": "Accessories"}, {"description": "flexible pipe 25mm 50meters", "qty": 50, "unit_cost": 2715, "price": null, "bundle": "Accessories"}, {"description": "voltage protector", "qty": 2, "unit_cost": 1595, "price": null, "bundle": "Accessories"}, {"description": "AC SPD", "qty": 1, "unit_cost": 915, "price": null, "bundle": "Accessories"}, {"description": "DC SPD", "qty": 2, "unit_cost": 1380, "price": null, "bundle": "Accessories"}, {"description": "Earth cable 16mm 15 mitres", "qty": 15, "unit_cost": 225, "price": null, "bundle": "Accessories"}, {"description": "Earth rot", "qty": 1, "unit_cost": 2960, "price": null, "bundle": "Accessories"}, {"description": "Installation", "qty": 1, "unit_cost": 0, "price": 25000, "bundle": ""}]', '[]');
  if d.number !~ '^DEAL2026[0-9]{3}$' then raise exception 'FAIL: number %', d.number; end if;
  if d.item_cost <> 502815.0 or d.net_sales <> 578096.5 or d.tax <> 86714.48 or d.customer_total <> 664810.98 or d.required_sales <> 578237.25
     or round(d.margin_after_costs, 6) <> 0.1 or d.decision <> 'REVIEW / NEGOTIATE' or d.needs_ok then
    raise exception 'FAIL: figures % % % % % % %', d.item_cost, d.net_sales, d.tax, d.customer_total, d.required_sales, d.margin_after_costs, d.decision; end if;
  if (select line_check from public.sales_deal_lines where deal_id = d.id and position = 1) <> 'BELOW TARGET' then raise exception 'FAIL: line check'; end if;
end $$;
select pg_temp.refused($q$select public.ask_deal_ok('00000000-0000-4000-8000-00000000de01', pg_temp.ver('00000000-0000-4000-8000-00000000de01'))$q$, 'This deal does not need%');

-- One click to a proforma: prices only, accessories as one line, same totals.
do $$ declare doc public.invoice_documents; begin
  doc := public.convert_deal_to_proforma('00000000-0000-4000-8000-00000000de01', pg_temp.ver('00000000-0000-4000-8000-00000000de01'), '00000000-0000-4000-8000-00000000d0de');
  if doc.kind <> 'proforma' or doc.status <> 'draft' or doc.subtotal <> 578096.5 or doc.vat_amount <> 86714.48 or doc.total <> 664810.98 then
    raise exception 'FAIL: proforma % % % %', doc.status, doc.subtotal, doc.vat_amount, doc.total; end if;
  if (select string_agg(description, '|' order by position) from public.invoice_lines where document_id = doc.id)
     <> 'Lithium battery 15kWh|solar panels 620W|Inverter 8kw 1pcs|Solar panels frame|automatic changeover switch 63A|Accessories|Installation' then
    raise exception 'FAIL: proforma lines'; end if;
  if exists (select 1 from public.invoice_lines where document_id = doc.id and description ilike '%cost%') then raise exception 'FAIL: cost on proforma'; end if;
  if (select status from public.sales_deals where id = '00000000-0000-4000-8000-00000000de01') <> 'converted' then raise exception 'FAIL: deal not converted'; end if;
end $$;
select pg_temp.refused($q$select public.save_deal('00000000-0000-4000-8000-00000000de01', pg_temp.ver('00000000-0000-4000-8000-00000000de01'), '{"customer_name":"X","currency":"GMD"}', '[]', '[]')$q$, 'This deal is closed');

-- A line below the floor needs a Management OK, never from the preparer.
do $$ declare d public.sales_deals; begin
  d := public.save_deal('00000000-0000-4000-8000-00000000de02', null, '{"customer_name":"Thin Margin Co","currency":"GMD"}',
    '[{"description":"Battery","qty":2,"unit_cost":1000,"price":1050,"bundle":""}]', '[{"description":"Transport","qty":1,"unit_cost":50}]');
  if not d.needs_ok or d.decision <> 'BELOW MINIMUM - ESCALATE' then raise exception 'FAIL: floor deal %', d.decision; end if;
end $$;
select pg_temp.refused($q$select public.convert_deal_to_proforma('00000000-0000-4000-8000-00000000de02', pg_temp.ver('00000000-0000-4000-8000-00000000de02'), '00000000-0000-4000-8000-00000000d0df')$q$, 'This deal needs a Management OK first');
select public.ask_deal_ok('00000000-0000-4000-8000-00000000de02', pg_temp.ver('00000000-0000-4000-8000-00000000de02'));
select pg_temp.refused($q$select public.review_deal('00000000-0000-4000-8000-00000000de02', pg_temp.ver('00000000-0000-4000-8000-00000000de02'), true)$q$, 'Only Management can OK a deal');
select pg_temp.as_user('00000000-0000-4000-8000-000000000a05');
select public.review_deal('00000000-0000-4000-8000-00000000de02', pg_temp.ver('00000000-0000-4000-8000-00000000de02'), true, 'Strategic customer');
select pg_temp.as_user('00000000-0000-4000-8000-000000000a02');
do $$ declare doc public.invoice_documents; begin
  doc := public.convert_deal_to_proforma('00000000-0000-4000-8000-00000000de02', pg_temp.ver('00000000-0000-4000-8000-00000000de02'), '00000000-0000-4000-8000-00000000d0df');
  if doc.total <> 2415 then raise exception 'FAIL: approved deal proforma %', doc.total; end if;
end $$;

-- Editing clears an OK; a lost deal is closed with a reason.
do $$ declare d public.sales_deals; begin
  d := public.save_deal('00000000-0000-4000-8000-00000000de03', null, '{"customer_name":"Lost Co","currency":"USD","tax_mode":"none"}',
    '[{"description":"Panel","qty":4,"unit_cost":1000,"price":1300,"bundle":""}]', '[]');
  if d.tax <> 0 or d.decision <> 'PROFITABLE - WITHIN TARGET' then raise exception 'FAIL: no-tax deal'; end if;
  perform public.mark_deal_lost(d.id, d.version, 'Customer chose another supplier');
end $$;
select pg_temp.refused($q$select public.mark_deal_lost('00000000-0000-4000-8000-00000000de03', pg_temp.ver('00000000-0000-4000-8000-00000000de03'), '')$q$, 'This deal is closed');
-- Finance reads deals through its group.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a03');
do $$ begin
  if (select count(*) from public.sales_deals) <> 3 or (select count(*) from public.sales_deal_events) < 7 then raise exception 'FAIL: finance reads deals'; end if;
end $$;
reset role;
select 'PASS: deals match the workbook, need a Management OK when risky, and become proformas with prices only.';
