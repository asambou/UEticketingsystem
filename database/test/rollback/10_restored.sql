-- Checks the database after rollback_005.sql: v1 is back and nothing is lost.
do $$
declare t public.tickets; n int;
begin
  if to_regclass('public.tickets_v1') is not null or to_regclass('public.ref_values') is not null then raise exception 'FAIL: v2 objects left in place'; end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'tickets' and column_name = 'data') then raise exception 'FAIL: tickets is not the v1 table'; end if;
  if exists (select 1 from pg_proc where proname in ('create_ticket','update_ticket','_change_ticket')) then raise exception 'FAIL: v2 functions remain'; end if;
  if has_table_privilege('authenticated', 'public.tickets_v2_rolled_back', 'select') then raise exception 'FAIL: rolled-back v2 table readable'; end if;
  if (select count(*) from pg_publication_tables where pubname = 'supabase_realtime') <> 0 then raise exception 'FAIL: realtime still publishes'; end if;

  -- The ticket created in v2, in the v1 shape the v1 front end reads.
  select * into t from public.tickets where id = '00000000-0000-4000-8000-0000000000e1';
  if t.id is null then raise exception 'FAIL: v2 ticket lost'; end if;
  if t.data->>'assignee' <> 'Fixture Tech' or t.data->>'status' <> 'In Progress' or t.data->>'satisfaction' <> 'Satisfied' or t.data->>'due' <> '2027-01-10' then raise exception 'FAIL: v2 ticket fields %', t.data; end if;
  if t.data->'materials' <> '[{"name":"Fuse","unit":"Unit","qty":2.00}]'::jsonb then raise exception 'FAIL: materials %', t.data->'materials'; end if;
  if jsonb_array_length(t.events) <> 5 then raise exception 'FAIL: v2 ticket events %', jsonb_array_length(t.events); end if;
  if not exists (select 1 from jsonb_array_elements(t.events) e where e->>'note' like 'TECHNICAL ACTIVITY%' and e->>'note' like '%Vehicle: BJL 77%' and e->>'note' like '%Action taken: Replaced AVR%') then raise exception 'FAIL: technical note format'; end if;
  if not exists (select 1 from jsonb_array_elements(t.events) e where e->>'note' like 'CUSTOMER / MANAGER UPDATE%' and e->>'note' like '%Next action: Close next week%') then raise exception 'FAIL: customer note format'; end if;
  if not exists (select 1 from jsonb_array_elements(t.events) e where e->>'note' = 'Inspection · In Progress: Checked the alternator') then raise exception 'FAIL: work note format'; end if;

  -- A migrated ticket: original v1 history untouched, v2 change appended.
  select * into t from public.tickets where id = '00000000-0000-4000-8000-0000000000b1';
  if t.data->>'satisfaction' <> 'Partly Satisfied' or jsonb_array_length(t.events) <> 8 or t.events->0->>'note' not like 'Ticket created.%' then raise exception 'FAIL: migrated ticket history'; end if;
  select count(*) into n from public.tickets;
  if n <> 5 then raise exception 'FAIL: ticket count %', n; end if;
end $$;

-- The v1 save function works again on the ticket made in v2.
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a2', true);
do $$ declare t public.tickets; r public.tickets; begin
  select * into t from public.tickets where id = '00000000-0000-4000-8000-0000000000e1';
  r := public.save_ticket(t.id, t.version, t.data || '{"status":"Pending Parts"}', 'Waiting for AVR', 'Call');
  if r.version <> t.version + 1 then raise exception 'FAIL: v1 save after rollback'; end if;
end $$;
reset role;
rollback;
select 'PASS: rollback restored v1 with every v2 ticket, history entry and material, in the v1 formats; v1 saves work again.';
