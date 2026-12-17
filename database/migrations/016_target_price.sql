-- Migration 016: a deal line with no preferred price is priced at the TARGET markup.
--
-- The Sales Deal & Profitability Calculator workbook heads its price column
-- "Unit Selling Price @ Target Margin" but its formula points at the minimum
-- cell, so every line came out BELOW TARGET. Migration 014 copied the formula.
-- This follows the heading: target markup sets the default price, and the
-- minimum markup stays the floor that needs a Management OK.
--
-- Saved deals keep their figures until they are next saved. Closed deals
-- (converted, lost) are never recalculated. Safe to run again.

-- Works out every line and the deal summary; see the header for the rules.
create or replace function public._deal_recalculate(p_id uuid) returns public.sales_deals
language plpgsql security definer set search_path = '' as $$
declare d public.sales_deals; extra numeric; net numeric; cost numeric; no_cost_profit numeric; after numeric; dec text; floor_lines boolean;
begin
  select * into d from public.sales_deals where id = p_id;
  update public.sales_deal_lines l set
    cost = round(l.qty * l.unit_cost, 2),
    unit_price = coalesce(l.price, round(l.unit_cost * (1 + d.target_markup / 100), 2))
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

do $$ begin
  if position('d.target_markup / 100), 2))' in pg_get_functiondef('public._deal_recalculate(uuid)'::regprocedure)) = 0 then
    raise exception 'Migration 016 did not apply';
  end if;
end $$;
select 'migration 016 applied' as result;
