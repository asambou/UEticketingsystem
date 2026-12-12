-- Checks what migration 005 produced from fixture_v1.sql. Read-only.
do $$
declare t public.tickets; kinds text; e public.ticket_events; n int;
begin
  -- v1 table kept, closed to the API.
  if not exists (select 1 from public.tickets_v1) then raise exception 'FAIL: tickets_v1 missing'; end if;
  if has_table_privilege('authenticated', 'public.tickets_v1', 'select') then raise exception 'FAIL: tickets_v1 still readable by API'; end if;
  if exists (select 1 from pg_proc where proname = 'save_ticket') then raise exception 'FAIL: v1 save_ticket still exists'; end if;

  -- T1: full lifecycle.
  select * into t from public.tickets where id = '00000000-0000-4000-8000-0000000000b1';
  if t.assignee_id <> '00000000-0000-4000-8000-0000000000a2' or t.legacy_assignee is not null then raise exception 'FAIL: T1 assignee not linked by id'; end if;
  if t.status <> 'Resolved' or t.resolution <> 'Breaker replaced' or t.satisfaction <> 'Satisfied' or t.due <> '2026-12-05' then raise exception 'FAIL: T1 fields'; end if;
  if t.created_by <> '00000000-0000-4000-8000-0000000000a1' then raise exception 'FAIL: T1 created_by'; end if;
  select string_agg(kind, ',' order by id) into kinds from public.ticket_events where ticket_id = t.id;
  if kinds <> 'created,note,technical,material,material,customer,update' then raise exception 'FAIL: T1 event kinds %', kinds; end if;

  select * into e from public.ticket_events where ticket_id = t.id and kind = 'note';
  if e.detail->>'activity' <> 'Troubleshooting' or e.detail->>'completion' <> 'In Progress' or e.update_type <> 'Site Visit' then raise exception 'FAIL: note detail %', e.detail; end if;

  select * into e from public.ticket_events where ticket_id = t.id and kind = 'technical';
  if e.detail->>'vehicle' <> 'BJL 1234' or e.detail->>'action' <> E'Replaced DC breaker\nRetested under load'
     or e.detail->>'notes' <> 'Customer present' or e.detail->>'started' <> '2026-12-01T09:00' or e.detail->>'activity' <> 'Repair' then
    raise exception 'FAIL: technical detail %', e.detail; end if;
  if e.changes <> '{"status":["Assigned","In Progress"]}' then raise exception 'FAIL: technical diff %', e.changes; end if;
  if e.actor_id <> '00000000-0000-4000-8000-0000000000a2' or e.actor_name <> 'Fixture Tech' then raise exception 'FAIL: technical actor'; end if;

  select * into e from public.ticket_events where ticket_id = t.id and kind = 'customer';
  if e.detail->>'next_action' <> 'Close after one week' or e.detail->>'contact' <> '220 111 1111' or e.detail->>'notes' <> 'Customer confirmed power is stable'
     or e.detail ? 'next_due' or e.update_type <> 'Call' then
    raise exception 'FAIL: customer detail %', e.detail; end if;

  select * into e from public.ticket_events where ticket_id = t.id and kind = 'update';
  if e.changes <> '{"status":["In Progress","Resolved"],"resolution":["","Breaker replaced"]}' then raise exception 'FAIL: update diff %', e.changes; end if;

  -- Materials linked to the event that added them.
  select count(*) into n from public.ticket_materials m join public.ticket_events ev on ev.id = m.event_id
  where m.ticket_id = t.id and ev.kind = 'material' and m.recorded_by = '00000000-0000-4000-8000-0000000000a2';
  if n <> 2 then raise exception 'FAIL: materials not linked (%)', n; end if;
  if not exists (select 1 from public.ticket_materials where ticket_id = t.id and material = 'DC cable 6mm²' and qty = 2.5 and unit = 'Meter') then raise exception 'FAIL: material values'; end if;

  -- L1: historical name kept, no account link, no date, off-list category kept, no events.
  select * into t from public.tickets where number = 'WB-0001';
  if t.assignee_id is not null or t.legacy_assignee <> 'Old Workbook Tech' or t.due is not null
     or t.category <> 'Old Workbook Category' or t.created_at is not null or t.legacy_source->>'source_row' <> '2' then
    raise exception 'FAIL: L1 legacy handling'; end if;
  -- Imported entries: the dateless one stays dateless; the workbook activity becomes site work and keeps its row whole.
  if (select string_agg(kind || ':' || coalesce(at::text, 'no time'), ',' order by id) from public.ticket_events where ticket_id = t.id)
     <> 'update:no time,technical:2026-09-01 16:16:00+00' then raise exception 'FAIL: L1 imported events %', (select string_agg(kind || ':' || coalesce(at::text, 'no time'), ',' order by id) from public.ticket_events where ticket_id = t.id); end if;
  select * into e from public.ticket_events where ticket_id = t.id and kind = 'technical';
  if e.detail->>'activity' <> 'Site Survey' or e.detail->>'vehicle' <> 'bjl:3340' or e.detail->>'action' <> 'Replaced fuse' or e.detail ? 'notes'
     or e.detail->'v1_extra'->'source_activity'->>'Submitted By' <> 'Old Workbook Tech' or e.detail->'v1_extra'->'source_activity'->>'' <> '' or e.actor_id is not null then
    raise exception 'FAIL: imported activity detail %', e.detail; end if;

  -- L2: name matched a profile, so it is linked; its first event is an edit, not a creation.
  select * into t from public.tickets where number = 'WB-0002';
  if t.assignee_id <> '00000000-0000-4000-8000-0000000000a2' or t.priority <> 'High' then raise exception 'FAIL: L2'; end if;
  if (select string_agg(kind, ',') from public.ticket_events where ticket_id = t.id) <> 'update' then raise exception 'FAIL: L2 event kind'; end if;

  -- Realtime publication.
  if (select count(*) from pg_publication_tables where pubname = 'supabase_realtime' and tablename in ('tickets','ticket_events','ticket_materials')) <> 3 then
    raise exception 'FAIL: realtime publication'; end if;
end $$;
select 'PASS: migration 005 kept every ticket, event and material; assignees linked by id; legacy names, dates and categories preserved; structured fields parsed; v1 table closed.';
