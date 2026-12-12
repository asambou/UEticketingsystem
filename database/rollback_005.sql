-- Rollback for migration 005: returns the database to the v1 ticket model that
-- the v1 front end (repository root files) uses.
--
-- Use only if v2 has to be withdrawn. Nothing is lost:
--   * every ticket, history entry and material recorded while v2 was live is
--     written back into the v1 table first, in the formats the v1 front end
--     reads (Tech and Manager entries keep their v1 note layout);
--   * the v2 tables are kept, renamed *_v2_rolled_back, with no API access.
-- One transaction: if its reconciliation fails, nothing changes.
-- After running it, set FRONTEND: v1 in .github/workflows/pages.yml and push.
-- Migration 005 can be applied again later.
begin;

-- 1. Write v2 state back into tickets_v1 -------------------------------------
create temporary table rb_tickets on commit drop as
select t.id, t.number, t.version, t.created_at, t.legacy_source,
  jsonb_build_object(
    'title', t.title, 'customer', t.customer, 'phone', t.phone, 'location', t.location,
    'category', t.category, 'priority', t.priority, 'team', t.team,
    'assignee', coalesce((select p.name from public.profiles p where p.id = t.assignee_id), t.legacy_assignee, ''),
    'due', coalesce(t.due::text, ''), 'channel', t.channel, 'description', t.description,
    'status', t.status, 'resolution', t.resolution, 'satisfaction', t.satisfaction,
    'materials', coalesce((select jsonb_agg(jsonb_build_object('name', m.material, 'unit', m.unit, 'qty', m.qty) order by m.id)
                           from public.ticket_materials m where m.ticket_id = t.id), '[]'::jsonb)
  ) as data,
  -- Events that came from v1 keep their original form; events written in v2 are converted.
  coalesce((select v.events from public.tickets_v1 v where v.id = t.id), '[]'::jsonb) ||
  coalesce((select jsonb_agg(jsonb_build_object(
      'at', e.at, 'actor', e.actor_name, 'type', e.update_type,
      'note', case e.kind
        when 'technical' then 'TECHNICAL ACTIVITY UE-ACT-' || e.id ||
          E'\nActivity: ' || coalesce(e.detail->>'activity', '') ||
          E'\nCompletion: ' || coalesce(e.detail->>'completion', '') ||
          E'\nStarted: ' || coalesce(e.detail->>'started', 'Not recorded') ||
          E'\nCompleted: ' || coalesce(e.detail->>'completed', 'Not recorded') ||
          E'\nVehicle: ' || coalesce(e.detail->>'vehicle', 'Not recorded') ||
          E'\nAction taken: ' || coalesce(e.detail->>'action', '') ||
          E'\nTechnician notes: ' || coalesce(e.detail->>'notes', '')
        when 'customer' then 'CUSTOMER / MANAGER UPDATE UE-UPD-' || e.id ||
          E'\nContact: ' || coalesce(e.detail->>'contact', '') ||
          E'\nFollow-up required: ' || coalesce(e.detail->>'followup', '') ||
          E'\nNext follow-up: ' || coalesce(e.detail->>'next_due', 'Not recorded') ||
          E'\nEscalation required: ' || coalesce(e.detail->>'escalation', '') ||
          E'\nCustomer satisfaction: ' || coalesce(e.detail->>'satisfaction', '') ||
          E'\nUpdate: ' || coalesce(e.detail->>'notes', '') ||
          E'\nNext action: ' || coalesce(e.detail->>'next_action', '') ||
          E'\nManager notes: ' || coalesce(e.detail->>'manager_notes', '')
        when 'note' then coalesce(e.detail->>'activity', 'Other') || ' · ' || coalesce(e.detail->>'completion', 'In Progress') || ': ' || e.note
        else e.note
      end,
      'changes', e.changes) order by e.at, e.id)
    from public.ticket_events e where e.ticket_id = t.id and not (e.detail ? 'v1_index')), '[]'::jsonb) as events
from public.tickets t;

update public.tickets_v1 v set data = r.data, version = r.version, events = r.events
from rb_tickets r where r.id = v.id;
insert into public.tickets_v1(id, number, data, version, created_at, events, legacy_source)
select r.id, r.number, r.data, r.version, r.created_at, r.events, r.legacy_source
from rb_tickets r where not exists (select 1 from public.tickets_v1 v where v.id = r.id);

do $$ begin
  if (select count(*) from public.tickets_v1) <> (select count(*) from public.tickets) then raise exception 'Rollback reconciliation failed: ticket count'; end if;
  if (select coalesce(sum(jsonb_array_length(events)), 0) from public.tickets_v1) <> (select count(*) from public.ticket_events) then raise exception 'Rollback reconciliation failed: event count'; end if;
  if (select coalesce(sum(jsonb_array_length(data->'materials')), 0) from public.tickets_v1) <> (select count(*) from public.ticket_materials) then raise exception 'Rollback reconciliation failed: material count'; end if;
end $$;

-- 2. Retire v2 -----------------------------------------------------------------
alter publication supabase_realtime drop table public.tickets, public.ticket_events, public.ticket_materials;
drop function public.create_ticket(uuid, jsonb), public.update_ticket(uuid, integer, jsonb, text),
  public.add_ticket_note(uuid, text, text, text, text), public.record_technical_activity(uuid, integer, jsonb),
  public.record_customer_update(uuid, integer, jsonb), public.add_ticket_material(uuid, text, numeric),
  public._change_ticket(uuid, integer, jsonb, text, text, text, jsonb), public._check_ticket(public.tickets, public.tickets),
  public._ref(text, text, text), public._actor();
-- Keep the v2 rows for audit, closed to the API and no longer tied to accounts.
do $$ declare r record; begin
  for r in select conrelid::regclass as tbl, conname from pg_constraint
           where contype = 'f' and conrelid in ('public.tickets'::regclass, 'public.ticket_events'::regclass, 'public.ticket_materials'::regclass)
  loop execute format('alter table %s drop constraint %I', r.tbl, r.conname); end loop;
end $$;
alter table public.ticket_materials rename to ticket_materials_v2_rolled_back;
alter table public.ticket_events rename to ticket_events_v2_rolled_back;
alter table public.tickets rename to tickets_v2_rolled_back;
alter index public.tickets_status_idx rename to tickets_v2_rolled_back_status_idx;
alter index public.tickets_assignee_idx rename to tickets_v2_rolled_back_assignee_idx;
alter index public.tickets_due_idx rename to tickets_v2_rolled_back_due_idx;
alter index public.ticket_events_ticket_idx rename to ticket_events_v2_rolled_back_ticket_idx;
alter index public.ticket_materials_ticket_idx rename to ticket_materials_v2_rolled_back_ticket_idx;
revoke all on public.tickets_v2_rolled_back, public.ticket_events_v2_rolled_back, public.ticket_materials_v2_rolled_back from anon, authenticated;
-- Seeded lists are recreated if 005 is applied again.
drop table public.ref_values, public.material_catalogue;

-- 3. Restore v1 ------------------------------------------------------------------
alter table public.tickets_v1 rename to tickets;
create policy staff_read_tickets on public.tickets for select to authenticated using (public.is_active_staff());
grant select on public.tickets to authenticated;
-- The v1 write function, exactly as migration 002 defined it.
create or replace function public.save_ticket(p_id uuid,p_expected_version integer,p_data jsonb,p_note text,p_type text)
returns public.tickets language plpgsql security definer set search_path='' as $$
declare
 actor public.profiles;
 old_ticket public.tickets;
 result public.tickets;
 managing boolean;
 k text;
 required_keys text[] := array['title','customer','phone','location','category','priority','team','assignee','due','channel','description','status','resolution','satisfaction','materials'];
begin
 select * into actor from public.profiles where id=auth.uid() and active;
 if not found then raise exception 'Active staff membership required' using errcode='42501'; end if;
 managing := actor.role in ('admin','manager','dispatcher');
 if p_id is null or p_expected_version is null or p_expected_version < 0 then raise exception 'Invalid ticket identity/version'; end if;
 if p_note is null or length(trim(p_note)) < 1 or length(p_note)>10000 then raise exception 'A work note is required (maximum 10000 characters)'; end if;
 if p_type is null or p_type not in ('Call','WhatsApp','Email','Site Visit','Internal Follow-up','Escalation') then raise exception 'Invalid update type'; end if;
 if p_data is null or jsonb_typeof(p_data)<>'object' or not(p_data ?& required_keys) then raise exception 'Incomplete ticket fields'; end if;
 for k in select jsonb_object_keys(p_data) loop
  if not(k=any(required_keys)) then raise exception 'Unknown ticket field: %',k; end if;
  if k<>'materials' and jsonb_typeof(p_data->k)<>'string' then raise exception 'Invalid field type: %',k; end if;
 end loop;
 if length(trim(p_data->>'title')) not between 1 and 160 or length(trim(p_data->>'customer')) not between 1 and 120 or length(trim(p_data->>'location')) not between 1 and 180 or length(trim(p_data->>'description')) not between 1 and 6000 or length(p_data->>'resolution')>6000 or length(p_data->>'phone')>40 then raise exception 'Ticket field length is invalid'; end if;
 if p_data->>'status' not in ('Open','Assigned','In Progress','Pending Customer','Pending Parts','Escalated','Resolved - Pending Confirmation','Resolved','Closed','Cancelled') then raise exception 'Invalid status'; end if;
 if p_data->>'priority' not in ('Critical','High','Medium','Low') then raise exception 'Invalid priority'; end if;
 if p_data->>'satisfaction' not in ('Satisfied','Partly Satisfied','Not Satisfied','No Response','Not Yet Confirmed') then raise exception 'Invalid satisfaction'; end if;
 if p_data->>'team' not in ('Technical','Projects','Customer Service','Sales / Admin','Operations') then raise exception 'Invalid team'; end if;
 if p_data->>'channel' not in ('Call','WhatsApp','Email','Site Visit','Internal Follow-up','Escalation','Not recorded') then raise exception 'Invalid channel'; end if;
 if p_data->>'due'='' then
  if not exists(select 1 from public.tickets where id=p_id and legacy_source is not null and data->>'due'='') then raise exception 'A valid follow-up date is required'; end if;
 else
  if (p_data->>'due') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'A valid follow-up date is required'; end if;
  perform (p_data->>'due')::date;
 end if;
 if p_data->>'assignee'<>'' and not exists(select 1 from public.profiles where name=p_data->>'assignee' and active) and not exists(select 1 from public.tickets where id=p_id and legacy_source is not null and data->>'assignee'=p_data->>'assignee') then raise exception 'Assignee must be active staff'; end if;
 if p_data->>'status'='Assigned' and p_data->>'assignee'='' then raise exception 'An assigned ticket needs an assignee'; end if;
 if p_data->>'status' in ('Resolved - Pending Confirmation','Resolved','Closed') and length(trim(p_data->>'resolution'))=0 then raise exception 'Resolution summary required'; end if;
 if p_data->>'status'='Closed' and p_data->>'satisfaction'='Not Yet Confirmed' then raise exception 'Customer feedback or No Response required before closure'; end if;
 if jsonb_typeof(p_data->'materials')<>'array' or jsonb_array_length(p_data->'materials')>1000 then raise exception 'Invalid materials list'; end if;
 if exists(select 1 from jsonb_array_elements(p_data->'materials') m where jsonb_typeof(m)<>'object' or not(m ?& array['name','unit','qty']) or jsonb_typeof(m->'name')<>'string' or jsonb_typeof(m->'unit')<>'string' or jsonb_typeof(m->'qty')<>'number') then raise exception 'Invalid material record'; end if;
 if exists(select 1 from jsonb_array_elements(p_data->'materials') m where (m->>'qty')::numeric<=0 or (m->>'qty')::numeric>100000) then raise exception 'Invalid material quantity'; end if;
 select * into old_ticket from public.tickets where id=p_id for update;
 if found then
  if old_ticket.version<>p_expected_version then raise exception 'This ticket changed. Close it, refresh the page and try again.' using errcode='40001'; end if;
  if not managing then
   if old_ticket.data->>'assignee'<>actor.name then raise exception 'Only the assigned technician may update this ticket' using errcode='42501'; end if;
   if (p_data - array['status','due','resolution','satisfaction','materials']) <> (old_ticket.data - array['status','due','resolution','satisfaction','materials']) then raise exception 'Only managers can change ticket ownership and intake fields' using errcode='42501'; end if;
   if p_data->>'status' in ('Closed','Cancelled') and p_data->>'status'<>old_ticket.data->>'status' then raise exception 'Only managers can close or cancel tickets' using errcode='42501'; end if;
  end if;
  update public.tickets set data=p_data,version=version+1,events=events||jsonb_build_array(jsonb_build_object('at',now(),'actor',actor.name,'type',p_type,'note',p_note,'changes',p_data)) where id=p_id returning * into result;
 else
  if not managing then raise exception 'Only managers and dispatchers can create tickets' using errcode='42501'; end if;
  if p_expected_version<>0 then raise exception 'Ticket does not exist'; end if;
  insert into public.tickets(id,number,data,events) values(p_id,'UE-TKT-'||to_char(current_date,'YYMMDD')||'-'||lpad(nextval('public.ticket_number_seq')::text,6,'0'),p_data,jsonb_build_array(jsonb_build_object('at',now(),'actor',actor.name,'type',p_type,'note',p_note,'changes',p_data))) returning * into result;
 end if;
 return result;
end;
$$;
revoke all on function public.save_ticket(uuid,integer,jsonb,text,text) from public;
grant execute on function public.save_ticket(uuid,integer,jsonb,text,text) to authenticated;
commit;
