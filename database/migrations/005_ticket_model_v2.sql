-- Migration 005: normalised ticket model (v2).
--
-- What changes
--   * Tickets become real columns instead of one jsonb blob.
--   * Assignee is linked by profile id, not display name. Names with no
--     account are kept in legacy_assignee and never grant access.
--   * History moves to ticket_events (one row per event, changed fields only,
--     structured form fields in detail). Materials move to ticket_materials.
--   * Dropdown lists and the material catalogue live in one place: ref_values
--     and material_catalogue. The database checks against these tables.
--   * save_ticket is replaced by one function per action.
--   * Tickets, events and materials are published for realtime updates.
--
-- Safety
--   * One transaction. Any failed check, including the reconciliation at the
--     end, rolls everything back and leaves the v1 tables untouched.
--   * The v1 table is kept as public.tickets_v1 (no API access) for audit and
--     rollback. Nothing is deleted.
--   * After this runs, the old front end can no longer save. Deploy the v2
--     front end in the same maintenance window.
--
-- Run database/preflight_005.sql first.
begin;

-- Reference lists -----------------------------------------------------------
create table public.ref_values(
  list_key text not null,
  value text not null,
  sort integer not null,
  selectable boolean not null default true,
  primary key (list_key, value)
);
create table public.material_catalogue(
  name text primary key,
  unit text not null,
  sort integer not null,
  active boolean not null default true
);
insert into public.ref_values(list_key, value, sort, selectable)
select k, v, o::int, not (k = 'channel' and v = 'Not recorded')
from (values
  ('status', array['Open','Assigned','In Progress','Pending Customer','Pending Parts','Escalated','Resolved - Pending Confirmation','Resolved','Closed','Cancelled']),
  ('priority', array['Critical','High','Medium','Low']),
  ('satisfaction', array['Satisfied','Partly Satisfied','Not Satisfied','No Response','Not Yet Confirmed']),
  ('team', array['Technical','Projects','Customer Service','Sales / Admin','Operations']),
  ('channel', array['Call','WhatsApp','Email','Site Visit','Internal Follow-up','Escalation','Not recorded']),
  ('update_type', array['Call','WhatsApp','Email','Site Visit','Internal Follow-up','Escalation']),
  ('category', array['Solar System','Inverter','Battery Bank','Generator','Electrical Wiring','Changeover / ATS','DB / Breaker','Power Backup','Streetlight','Pump / Power Supply','Site Survey','Commissioning','Preventive Maintenance','Corrective Maintenance','Load Assessment','Other Energy Service']),
  ('activity', array['Inspection','Assessment','Installation','Maintenance','Repair','Troubleshooting','Commissioning','Site Survey','Customer Visit','Other']),
  ('completion', array['In Progress','Completed','Pending Parts','Pending Customer']),
  ('unit', array['Unit','Piece','Meter','Roll','Set','Pair','Box','Pack','Litre','Kg']),
  ('yes_no', array['Yes','No'])
) as l(k, vs), unnest(vs) with ordinality as u(v, o);
insert into public.material_catalogue(name, unit, sort)
select m->>'name', m->>'unit', o::int
from jsonb_array_elements('[
 {"name":"Solar PV panel 100W","unit":"Unit"},{"name":"Solar PV panel 200W","unit":"Unit"},
 {"name":"Solar PV panel 300W","unit":"Unit"},{"name":"Solar PV panel 450W","unit":"Unit"},
 {"name":"Solar PV panel 550W","unit":"Unit"},{"name":"Solar mounting rail","unit":"Meter"},
 {"name":"Solar mounting clamp - mid","unit":"Piece"},{"name":"Solar mounting clamp - end","unit":"Piece"},
 {"name":"Roof mounting bracket","unit":"Piece"},{"name":"Ground mounting frame","unit":"Set"},
 {"name":"Panel earthing lug","unit":"Piece"},{"name":"Panel cleaning kit","unit":"Set"},
 {"name":"Solar inverter 1kVA","unit":"Unit"},{"name":"Solar inverter 3kVA","unit":"Unit"},
 {"name":"Solar inverter 5kVA","unit":"Unit"},{"name":"Solar inverter 10kVA","unit":"Unit"},
 {"name":"Lithium battery 5kWh","unit":"Unit"},{"name":"Lithium battery 10kWh","unit":"Unit"},
 {"name":"Lithium battery 14.3kWh","unit":"Unit"},{"name":"200Ah battery","unit":"Unit"},
 {"name":"DC cable 4mm²","unit":"Meter"},{"name":"DC cable 6mm²","unit":"Meter"},
 {"name":"AC cable 4mm²","unit":"Meter"},{"name":"AC cable 6mm²","unit":"Meter"},
 {"name":"MC4 connector pair","unit":"Pair"},{"name":"DC breaker","unit":"Unit"},
 {"name":"AC breaker","unit":"Unit"},{"name":"Surge protection device","unit":"Unit"},
 {"name":"Changeover switch","unit":"Unit"},{"name":"ATS","unit":"Unit"},
 {"name":"Distribution board","unit":"Unit"},{"name":"Cable trunking","unit":"Meter"},
 {"name":"Earthing rod","unit":"Unit"},{"name":"Cable ties","unit":"Pack"},
 {"name":"PVC conduit","unit":"Meter"},{"name":"Fuse","unit":"Unit"},
 {"name":"Lug / Terminal","unit":"Piece"}
]'::jsonb) with ordinality as x(m, o);

-- Retire the v1 table -------------------------------------------------------
drop function public.save_ticket(uuid, integer, jsonb, text, text);
alter table public.tickets rename to tickets_v1;
drop policy staff_read_tickets on public.tickets_v1;
revoke all on public.tickets_v1 from anon, authenticated;

-- v2 tables -----------------------------------------------------------------
create table public.tickets(
  id uuid primary key,
  number text not null unique,
  title text not null check (length(btrim(title)) between 1 and 160),
  customer text not null check (length(btrim(customer)) between 1 and 120),
  phone text not null default '' check (length(phone) <= 40),
  location text not null check (length(btrim(location)) between 1 and 180),
  category text not null,
  priority text not null,
  team text not null,
  channel text not null,
  description text not null check (length(btrim(description)) between 1 and 6000),
  status text not null,
  assignee_id uuid references public.profiles(id) on delete restrict,
  legacy_assignee text check (legacy_assignee is null or length(btrim(legacy_assignee)) between 1 and 120),
  due date,
  resolution text not null default '' check (length(resolution) <= 6000),
  satisfaction text not null default 'Not Yet Confirmed',
  created_at timestamptz default now(),
  created_by uuid references public.profiles(id) on delete restrict,
  updated_at timestamptz not null default now(),
  version integer not null default 1 check (version >= 1),
  legacy_source jsonb,
  constraint one_assignee check (assignee_id is null or legacy_assignee is null),
  constraint due_required check (due is not null or legacy_source is not null),
  constraint assigned_has_assignee check (status <> 'Assigned' or assignee_id is not null or legacy_assignee is not null),
  constraint resolved_has_resolution check (status not in ('Resolved - Pending Confirmation','Resolved','Closed') or length(btrim(resolution)) > 0),
  constraint closed_has_feedback check (status <> 'Closed' or satisfaction <> 'Not Yet Confirmed')
);
create index tickets_status_idx on public.tickets(status);
create index tickets_assignee_idx on public.tickets(assignee_id);
create index tickets_due_idx on public.tickets(due);

create table public.ticket_events(
  id bigint generated always as identity primary key,
  ticket_id uuid not null references public.tickets(id) on delete restrict,
  -- Empty only for imported entries whose original time was never recorded.
  at timestamptz default now(),
  actor_id uuid references public.profiles(id) on delete restrict,
  actor_name text not null,
  kind text not null check (kind in ('created','update','note','technical','customer','material')),
  update_type text not null,
  note text not null check (length(note) <= 10000),
  changes jsonb not null default '{}' check (jsonb_typeof(changes) = 'object'),
  detail jsonb not null default '{}' check (jsonb_typeof(detail) = 'object')
);
create index ticket_events_ticket_idx on public.ticket_events(ticket_id, at);

create table public.ticket_materials(
  id bigint generated always as identity primary key,
  ticket_id uuid not null references public.tickets(id) on delete restrict,
  event_id bigint references public.ticket_events(id) on delete restrict,
  material text not null,
  unit text not null,
  qty numeric(12,2) not null check (qty > 0 and qty <= 100000),
  recorded_at timestamptz,
  recorded_by uuid references public.profiles(id) on delete restrict
);
create index ticket_materials_ticket_idx on public.ticket_materials(ticket_id);

-- Read access: active staff only. No direct writes for anyone.
alter table public.ref_values enable row level security;
alter table public.material_catalogue enable row level security;
alter table public.tickets enable row level security;
alter table public.ticket_events enable row level security;
alter table public.ticket_materials enable row level security;
revoke all on public.ref_values, public.material_catalogue, public.tickets, public.ticket_events, public.ticket_materials from anon, authenticated;
grant select on public.ref_values, public.material_catalogue, public.tickets, public.ticket_events, public.ticket_materials to authenticated;
create policy staff_read on public.ref_values for select to authenticated using (public.is_active_staff());
create policy staff_read on public.material_catalogue for select to authenticated using (public.is_active_staff());
create policy staff_read on public.tickets for select to authenticated using (public.is_active_staff());
create policy staff_read on public.ticket_events for select to authenticated using (public.is_active_staff());
create policy staff_read on public.ticket_materials for select to authenticated using (public.is_active_staff());

-- Migrate v1 data -----------------------------------------------------------
insert into public.tickets(id, number, title, customer, phone, location, category, priority, team, channel,
  description, status, assignee_id, legacy_assignee, due, resolution, satisfaction, created_at, created_by,
  updated_at, version, legacy_source)
select v.id, v.number,
  btrim(v.data->>'title'), btrim(v.data->>'customer'), coalesce(v.data->>'phone', ''), btrim(v.data->>'location'),
  v.data->>'category', v.data->>'priority', v.data->>'team', v.data->>'channel',
  btrim(v.data->>'description'), v.data->>'status',
  p.id,
  case when p.id is null then nullif(v.data->>'assignee', '') end,
  nullif(v.data->>'due', '')::date,
  coalesce(v.data->>'resolution', ''), v.data->>'satisfaction',
  v.created_at,
  (select c.id from public.profiles c where c.name = v.events->0->>'actor'),
  coalesce((v.events->-1->>'at')::timestamptz, v.created_at, now()),
  v.version, v.legacy_source
from public.tickets_v1 v
left join public.profiles p on p.name = nullif(v.data->>'assignee', '');

-- Each v1 event held a full ticket snapshot. Keep only what changed.
with ev as (
  select v.id as ticket_id, e, o,
    lag(e->'changes') over (partition by v.id order by o) as prev,
    count(*) filter (where e->>'note' like 'Material used:%') over (partition by v.id order by o) as material_n
  from public.tickets_v1 v, jsonb_array_elements(v.events) with ordinality as x(e, o)
),
classified as (
  select ev.*,
    case
      -- Imported tickets have no creation event; their first event is an edit.
      when o = 1 and e->>'note' like 'Ticket created%' then 'created'
      when e->>'note' like 'TECHNICAL ACTIVITY%' then 'technical'
      when e->>'note' like 'CUSTOMER / MANAGER UPDATE%' then 'customer'
      when e->>'note' like 'Material used:%' then 'material'
      -- Imported workbook activities carry the original row in source_activity.
      when e ? 'source_activity' then 'technical'
      when e->>'note' ~ '^[^\n:]+ · [^\n:]+: ' then 'note'
      else 'update'
    end as kind
  from ev
)
insert into public.ticket_events(ticket_id, at, actor_id, actor_name, kind, update_type, note, changes, detail)

select c.ticket_id,
  (e->>'at')::timestamptz,
  (select p.id from public.profiles p where p.name = e->>'actor'),
  coalesce(e->>'actor', 'Unknown'),
  c.kind,
  coalesce(e->>'type', 'Internal Follow-up'),
  coalesce(e->>'note', ''),
  coalesce((
    select jsonb_object_agg(k, jsonb_build_array(c.prev->k, c.e->'changes'->k))
    from jsonb_object_keys(coalesce(c.e->'changes', '{}')) k
    where c.prev is not null and k <> 'materials' and (c.prev->k) is distinct from (c.e->'changes'->k)
  ), '{}'),
  jsonb_strip_nulls(jsonb_build_object('v1_index', c.o) ||
    -- Any other v1 fields (such as source_activity) are kept whole.
    case when (e - array['at','actor','type','note','changes']) <> '{}'::jsonb
      then jsonb_build_object('v1_extra', e - array['at','actor','type','note','changes']) else '{}'::jsonb end ||
    case c.kind
      when 'technical' then case when e ? 'source_activity' then jsonb_build_object(
        'activity', nullif(e->'source_activity'->>'Activity Type', ''),
        'completion', nullif(e->'source_activity'->>'Completion Status', ''),
        'started', nullif(e->'source_activity'->>'Time Started', ''),
        'completed', nullif(e->'source_activity'->>'Time Completed', ''),
        'vehicle', nullif(e->'source_activity'->>'Vehicle No.', ''),
        'action', nullif(e->'source_activity'->>'Action Taken', ''),
        'notes', nullif(e->'source_activity'->>'Technician Notes', ''))
      else jsonb_build_object(
        'activity', (regexp_match(e->>'note', '\nActivity: ([^\n]*)'))[1],
        'completion', (regexp_match(e->>'note', '\nCompletion: ([^\n]*)'))[1],
        'started', nullif((regexp_match(e->>'note', '\nStarted: ([^\n]*)'))[1], 'Not recorded'),
        'completed', nullif((regexp_match(e->>'note', '\nCompleted: ([^\n]*)'))[1], 'Not recorded'),
        'vehicle', nullif((regexp_match(e->>'note', '\nVehicle: ([^\n]*)'))[1], 'Not recorded'),
        'action', (regexp_match(e->>'note', '\nAction taken: (.*)\nTechnician notes: '))[1],
        'notes', (regexp_match(e->>'note', '\nTechnician notes: (.*)$'))[1]) end
      when 'customer' then jsonb_build_object(
        'contact', (regexp_match(e->>'note', '\nContact: ([^\n]*)'))[1],
        'followup', (regexp_match(e->>'note', '\nFollow-up required: ([^\n]*)'))[1],
        'next_due', nullif((regexp_match(e->>'note', '\nNext follow-up: ([^\n]*)'))[1], 'Not recorded'),
        'escalation', (regexp_match(e->>'note', '\nEscalation required: ([^\n]*)'))[1],
        'satisfaction', (regexp_match(e->>'note', '\nCustomer satisfaction: ([^\n]*)'))[1],
        'notes', (regexp_match(e->>'note', '\nUpdate: (.*)\nNext action: '))[1],
        'next_action', (regexp_match(e->>'note', '\nNext action: ([^\n]*)\nManager notes: '))[1],
        'manager_notes', (regexp_match(e->>'note', '\nManager notes: (.*)$'))[1])
      when 'note' then jsonb_build_object(
        'activity', (regexp_match(e->>'note', '^([^\n:]+) · '))[1],
        'completion', (regexp_match(e->>'note', '^[^\n:]+ · ([^\n:]+): '))[1])
      when 'material' then jsonb_build_object('v1_material_n', c.material_n)
      else '{}'::jsonb
    end)
from classified c
order by c.ticket_id, c.o;

-- The k-th material in the v1 array was added by the k-th "Material used" event.
insert into public.ticket_materials(ticket_id, event_id, material, unit, qty, recorded_at, recorded_by)
select v.id, ev.id, m->>'name', m->>'unit', (m->>'qty')::numeric, ev.at, ev.actor_id
from public.tickets_v1 v
cross join lateral jsonb_array_elements(coalesce(v.data->'materials', '[]')) with ordinality as x(m, o)
left join public.ticket_events ev on ev.ticket_id = v.id and ev.kind = 'material' and (ev.detail->>'v1_material_n')::int = x.o
order by v.id, x.o;

-- Reconciliation: abort unless every ticket, event and material arrived intact.
do $$
declare bad text;
begin
  if (select count(*) from public.tickets) <> (select count(*) from public.tickets_v1) then
    raise exception 'Reconciliation failed: ticket count'; end if;
  select string_agg(v.number, ', ') into bad
  from public.tickets_v1 v join public.tickets t on t.id = v.id
  where t.number <> v.number or t.title <> btrim(v.data->>'title') or t.status <> v.data->>'status'
     or t.priority <> v.data->>'priority' or t.resolution <> coalesce(v.data->>'resolution', '')
     or coalesce(t.due::text, '') <> coalesce(v.data->>'due', '')
     or coalesce((select name from public.profiles where id = t.assignee_id), t.legacy_assignee, '') <> coalesce(v.data->>'assignee', '')
     or t.legacy_source is distinct from v.legacy_source;
  if bad is not null then raise exception 'Reconciliation failed: fields differ on %', bad; end if;
  if (select count(*) from public.ticket_events) <> (select coalesce(sum(jsonb_array_length(events)), 0) from public.tickets_v1) then
    raise exception 'Reconciliation failed: event count'; end if;
  if (select count(*) from public.ticket_events where detail ? 'v1_extra') <>
     (select count(*) from public.tickets_v1, jsonb_array_elements(events) e where (e - array['at','actor','type','note','changes']) <> '{}'::jsonb) then
    raise exception 'Reconciliation failed: extra event fields'; end if;
  if exists (select 1 from public.tickets_v1 v cross join lateral jsonb_array_elements(v.events) with ordinality x(e, o)
             join public.ticket_events te on te.ticket_id = v.id and (te.detail->>'v1_index')::int = x.o
             where te.at is distinct from (e->>'at')::timestamptz or te.note <> coalesce(e->>'note', '')
                or te.detail->'v1_extra' is distinct from nullif(e - array['at','actor','type','note','changes'], '{}'::jsonb)) then
    raise exception 'Reconciliation failed: an event time, note or extra field differs'; end if;
  if (select count(*) from public.ticket_materials) <> (select coalesce(sum(jsonb_array_length(coalesce(data->'materials', '[]'))), 0) from public.tickets_v1) then
    raise exception 'Reconciliation failed: material count'; end if;
end $$;

-- Write functions -----------------------------------------------------------
-- Internal helpers are not callable through the API.
create function public._actor() returns public.profiles language plpgsql stable security definer set search_path = '' as $$
declare a public.profiles;
begin
  select * into a from public.profiles where id = auth.uid() and active;
  if not found then raise exception 'Active staff membership required' using errcode = '42501'; end if;
  return a;
end $$;

create function public._ref(p_list text, p_value text, p_label text) returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.ref_values where list_key = p_list and value = p_value and selectable) then
    raise exception 'Invalid %: %', p_label, coalesce(p_value, 'empty');
  end if;
end $$;

-- Checks a candidate row. List values and the assignee are checked only when
-- they change, so imported tickets with older values stay editable.
create function public._check_ticket(n public.tickets, o public.tickets) returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if o is null or n.category is distinct from o.category then perform public._ref('category', n.category, 'category'); end if;
  if o is null or n.priority is distinct from o.priority then perform public._ref('priority', n.priority, 'priority'); end if;
  if o is null or n.team is distinct from o.team then perform public._ref('team', n.team, 'team'); end if;
  if o is null or n.channel is distinct from o.channel then perform public._ref('channel', n.channel, 'contact channel'); end if;
  if o is null or n.status is distinct from o.status then perform public._ref('status', n.status, 'status'); end if;
  if o is null or n.satisfaction is distinct from o.satisfaction then perform public._ref('satisfaction', n.satisfaction, 'satisfaction'); end if;
  if n.assignee_id is not null and n.assignee_id is distinct from o.assignee_id
     and not exists (select 1 from public.profiles where id = n.assignee_id and active) then
    raise exception 'Assignee must be active staff';
  end if;
  if n.due is null and (o is null or o.due is not null or o.legacy_source is null) then
    raise exception 'A valid follow-up date is required';
  end if;
  if length(btrim(coalesce(n.title, ''))) not between 1 and 160 then raise exception 'Title must be 1-160 characters'; end if;
  if length(btrim(coalesce(n.customer, ''))) not between 1 and 120 then raise exception 'Customer must be 1-120 characters'; end if;
  if length(btrim(coalesce(n.location, ''))) not between 1 and 180 then raise exception 'Location must be 1-180 characters'; end if;
  if length(btrim(coalesce(n.description, ''))) not between 1 and 6000 then raise exception 'Description must be 1-6000 characters'; end if;
  if length(coalesce(n.phone, '')) > 40 then raise exception 'Contact number is too long'; end if;
  if length(coalesce(n.resolution, '')) > 6000 then raise exception 'Resolution is too long'; end if;
  if n.status = 'Assigned' and n.assignee_id is null and n.legacy_assignee is null then raise exception 'An assigned ticket needs an assignee'; end if;
  if n.status in ('Resolved - Pending Confirmation','Resolved','Closed') and length(btrim(n.resolution)) = 0 then raise exception 'Resolution summary required'; end if;
  if n.status = 'Closed' and n.satisfaction = 'Not Yet Confirmed' then raise exception 'Customer feedback or No Response required before closure'; end if;
end $$;

-- Applies field changes to one ticket and appends one event, in one transaction.
create function public._change_ticket(p_id uuid, p_version integer, p_changes jsonb, p_kind text, p_type text,
  p_note text, p_detail jsonb) returns public.tickets language plpgsql security definer set search_path = '' as $$
declare
  a public.profiles := public._actor();
  managing boolean := a.role in ('admin','manager','dispatcher');
  o public.tickets;
  n public.tickets;
  k text;
  diff jsonb := '{}';
  c jsonb := coalesce(p_changes, '{}');
  tech_keys text[] := array['status','due','resolution','satisfaction'];
  manager_keys text[] := array['status','due','resolution','satisfaction','assignee_id','priority',
                               'title','customer','phone','location','category','team','channel','description'];
begin
  if jsonb_typeof(c) <> 'object' then raise exception 'Changes must be an object'; end if;
  select * into o from public.tickets where id = p_id for update;
  if not found then raise exception 'Ticket not found' using errcode = 'P0002'; end if;
  if p_version is null or o.version <> p_version then
    raise exception 'This ticket changed. Reload it and try again.' using errcode = '40001';
  end if;
  if not managing and o.assignee_id is distinct from a.id then
    raise exception 'Only the assigned technician may update this ticket' using errcode = '42501';
  end if;
  for k in select jsonb_object_keys(c) loop
    if not k = any(case when managing then manager_keys else tech_keys end) then
      raise exception 'Field not allowed: %', k using errcode = '42501';
    end if;
    if jsonb_typeof(c->k) not in ('string','null') then raise exception 'Invalid field type: %', k; end if;
  end loop;
  -- Empty strings mean "not set" for the nullable fields.
  if c->>'due' = '' then c := c || '{"due":null}'; end if;
  if c->>'assignee_id' = '' then c := c || '{"assignee_id":null}'; end if;
  n := jsonb_populate_record(o, c);
  if n.assignee_id is distinct from o.assignee_id then n.legacy_assignee := null; end if;
  if not managing and n.status in ('Closed','Cancelled') and n.status <> o.status then
    raise exception 'Only managers can close or cancel tickets' using errcode = '42501';
  end if;
  perform public._check_ticket(n, o);
  for k in select unnest(manager_keys) loop
    if to_jsonb(n)->k is distinct from to_jsonb(o)->k then
      diff := diff || jsonb_build_object(k, jsonb_build_array(to_jsonb(o)->k, to_jsonb(n)->k));
    end if;
  end loop;
  if diff ? 'assignee_id' then
    diff := diff - 'assignee_id' || jsonb_build_object('assignee', jsonb_build_array(
      coalesce((select name from public.profiles where id = o.assignee_id), o.legacy_assignee),
      (select name from public.profiles where id = n.assignee_id)));
  end if;
  if diff = '{}' and p_kind = 'update' then raise exception 'No changes to save'; end if;
  update public.tickets set title = n.title, customer = n.customer, phone = n.phone, location = n.location,
    category = n.category, priority = n.priority, team = n.team, channel = n.channel, description = n.description,
    status = n.status, assignee_id = n.assignee_id, legacy_assignee = n.legacy_assignee, due = n.due,
    resolution = n.resolution, satisfaction = n.satisfaction, version = o.version + 1, updated_at = now()
  where id = p_id returning * into n;
  insert into public.ticket_events(ticket_id, actor_id, actor_name, kind, update_type, note, changes, detail)
  values (p_id, a.id, a.name, p_kind, p_type,
    coalesce(nullif(btrim(p_note), ''), (select string_agg(key || ': ' || coalesce(value->>1, 'not set'), '; ') from jsonb_each(diff))),
    diff, coalesce(p_detail, '{}'));
  return n;
end $$;

-- Public API ----------------------------------------------------------------
create function public.create_ticket(p_id uuid, p_ticket jsonb) returns public.tickets
language plpgsql security definer set search_path = '' as $$
declare
  a public.profiles := public._actor();
  n public.tickets;
  k text;
begin
  if a.role not in ('admin','manager','dispatcher') then
    raise exception 'Only managers and dispatchers can create tickets' using errcode = '42501'; end if;
  if p_id is null or jsonb_typeof(p_ticket) <> 'object' then raise exception 'Invalid ticket'; end if;
  for k in select jsonb_object_keys(p_ticket) loop
    if not k = any(array['title','customer','phone','location','category','priority','team','channel','description','assignee_id','due']) then
      raise exception 'Unknown ticket field: %', k; end if;
  end loop;
  if exists (select 1 from public.tickets where id = p_id) then raise exception 'This ticket was already created'; end if;
  n.id := p_id;
  n.title := btrim(p_ticket->>'title');
  n.customer := btrim(p_ticket->>'customer');
  n.phone := coalesce(btrim(p_ticket->>'phone'), '');
  n.location := btrim(p_ticket->>'location');
  n.category := p_ticket->>'category';
  n.priority := p_ticket->>'priority';
  n.team := p_ticket->>'team';
  n.channel := p_ticket->>'channel';
  n.description := btrim(p_ticket->>'description');
  n.assignee_id := nullif(p_ticket->>'assignee_id', '')::uuid;
  if (p_ticket->>'due') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'A valid follow-up date is required'; end if;
  n.due := (p_ticket->>'due')::date;
  n.status := case when n.assignee_id is null then 'Open' else 'Assigned' end;
  n.resolution := '';
  n.satisfaction := 'Not Yet Confirmed';
  perform public._check_ticket(n, null);
  insert into public.tickets(id, number, title, customer, phone, location, category, priority, team, channel,
    description, status, assignee_id, due, resolution, satisfaction, created_by)
  values (n.id, 'UE-TKT-' || to_char(current_date, 'YYMMDD') || '-' || lpad(nextval('public.ticket_number_seq')::text, 6, '0'),
    n.title, n.customer, n.phone, n.location, n.category, n.priority, n.team, n.channel,
    n.description, n.status, n.assignee_id, n.due, n.resolution, n.satisfaction, a.id)
  returning * into n;
  insert into public.ticket_events(ticket_id, actor_id, actor_name, kind, update_type, note)
  values (n.id, a.id, a.name, 'created', 'Internal Follow-up', 'Ticket created.');
  return n;
end $$;

-- Status, assignment, priority, due date, resolution, satisfaction (and intake
-- fields for managers). Optional note; one is generated from the changes.
create function public.update_ticket(p_id uuid, p_version integer, p_changes jsonb, p_note text default null)
returns public.tickets language sql security definer set search_path = '' as $$
  select public._change_ticket(p_id, p_version, p_changes, 'update', 'Internal Follow-up', p_note, '{}');
$$;

-- A work or customer note from the ticket view. Does not change fields, so it
-- needs no version and cannot conflict with a colleague's edit.
create function public.add_ticket_note(p_id uuid, p_type text, p_activity text, p_completion text, p_note text)
returns public.ticket_events language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._actor(); t public.tickets; e public.ticket_events;
begin
  select * into t from public.tickets where id = p_id;
  if not found then raise exception 'Ticket not found' using errcode = 'P0002'; end if;
  if a.role not in ('admin','manager','dispatcher') and t.assignee_id is distinct from a.id then
    raise exception 'Only the assigned technician may update this ticket' using errcode = '42501'; end if;
  perform public._ref('update_type', p_type, 'update type');
  perform public._ref('activity', p_activity, 'activity');
  perform public._ref('completion', p_completion, 'completion');
  if length(btrim(coalesce(p_note, ''))) not between 1 and 6000 then raise exception 'Update details are required (maximum 6000 characters)'; end if;
  insert into public.ticket_events(ticket_id, actor_id, actor_name, kind, update_type, note, detail)
  values (p_id, a.id, a.name, 'note', p_type, btrim(p_note), jsonb_build_object('activity', p_activity, 'completion', p_completion))
  returning * into e;
  return e;
end $$;

-- Tech form. p: activity, completion, started, completed, vehicle, action, notes, status.
create function public.record_technical_activity(p_id uuid, p_version integer, p jsonb)
returns public.tickets language plpgsql security definer set search_path = '' as $$
declare o public.tickets; c jsonb := '{}'; d jsonb;
begin
  perform public._ref('activity', p->>'activity', 'activity');
  perform public._ref('completion', p->>'completion', 'completion');
  if length(btrim(coalesce(p->>'action', ''))) not between 1 and 3000 then raise exception 'Action taken is required (maximum 3000 characters)'; end if;
  if length(coalesce(p->>'notes', '')) > 3000 or length(coalesce(p->>'vehicle', '')) > 80 then raise exception 'Technician notes or vehicle too long'; end if;
  if nullif(p->>'completed', '') is not null and nullif(p->>'started', '') is null then raise exception 'Record a start time before a completion time'; end if;
  if nullif(p->>'completed', '') is not null and (p->>'completed')::timestamp < (p->>'started')::timestamp then raise exception 'Completion must be after the start time'; end if;
  select * into o from public.tickets where id = p_id;
  if p->>'status' is distinct from o.status then c := jsonb_build_object('status', p->>'status'); end if;
  -- Resolving from the Tech form uses the action taken as the resolution summary.
  if p->>'status' in ('Resolved','Resolved - Pending Confirmation','Closed')
     and (p->>'status' is distinct from o.status or btrim(o.resolution) = '') then
    c := c || jsonb_build_object('resolution', btrim(p->>'action'));
  end if;
  d := jsonb_strip_nulls(jsonb_build_object('activity', p->>'activity', 'completion', p->>'completion',
    'started', nullif(p->>'started', ''), 'completed', nullif(p->>'completed', ''), 'vehicle', nullif(btrim(p->>'vehicle'), ''),
    'action', btrim(p->>'action'), 'notes', nullif(btrim(p->>'notes'), '')));
  return public._change_ticket(p_id, p_version, c, 'technical', 'Internal Follow-up',
    'Technical activity: ' || (p->>'activity') || ' - ' || (p->>'completion'), d);
end $$;

-- Manager form. p: type, contact, followup, due, escalation, satisfaction,
-- status, resolution, notes, next_action, manager_notes.
create function public.record_customer_update(p_id uuid, p_version integer, p jsonb)
returns public.tickets language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._actor(); o public.tickets; c jsonb := '{}'; d jsonb; new_status text;
begin
  if a.role not in ('admin','manager','dispatcher') then
    raise exception 'Only dispatchers, managers and administrators record customer updates' using errcode = '42501'; end if;
  perform public._ref('update_type', p->>'type', 'update type');
  perform public._ref('yes_no', p->>'followup', 'follow-up answer');
  perform public._ref('yes_no', p->>'escalation', 'escalation answer');
  if length(btrim(coalesce(p->>'notes', ''))) not between 1 and 3000 then raise exception 'Customer update notes are required (maximum 3000 characters)'; end if;
  if length(btrim(coalesce(p->>'next_action', ''))) not between 1 and 1000 then raise exception 'Next action is required'; end if;
  if length(coalesce(p->>'contact', '')) > 180 or length(coalesce(p->>'manager_notes', '')) > 2000 then raise exception 'Contact or manager notes too long'; end if;
  if p->>'followup' = 'Yes' and coalesce(p->>'due', '') = '' then raise exception 'Set the next follow-up date'; end if;
  select * into o from public.tickets where id = p_id;
  new_status := case when p->>'escalation' = 'Yes' then 'Escalated' else p->>'status' end;
  if new_status is distinct from o.status then c := c || jsonb_build_object('status', new_status); end if;
  if p->>'satisfaction' is distinct from o.satisfaction then c := c || jsonb_build_object('satisfaction', p->>'satisfaction'); end if;
  if btrim(coalesce(p->>'resolution', '')) is distinct from o.resolution then c := c || jsonb_build_object('resolution', btrim(coalesce(p->>'resolution', ''))); end if;
  if coalesce(p->>'due', '') <> '' and (p->>'due') is distinct from o.due::text then c := c || jsonb_build_object('due', p->>'due'); end if;
  d := jsonb_strip_nulls(jsonb_build_object('contact', nullif(btrim(p->>'contact'), ''), 'followup', p->>'followup',
    'next_due', nullif(p->>'due', ''), 'escalation', p->>'escalation', 'satisfaction', p->>'satisfaction',
    'notes', btrim(p->>'notes'), 'next_action', btrim(p->>'next_action'), 'manager_notes', nullif(btrim(p->>'manager_notes'), '')));
  return public._change_ticket(p_id, p_version, c, 'customer', p->>'type', 'Customer update: ' || btrim(p->>'notes'), d);
end $$;

-- Material usage. Append-only, so no version is needed.
create function public.add_ticket_material(p_id uuid, p_material text, p_qty numeric)
returns public.ticket_materials language plpgsql security definer set search_path = '' as $$
declare a public.profiles := public._actor(); t public.tickets; m public.material_catalogue; e public.ticket_events; r public.ticket_materials;
begin
  select * into t from public.tickets where id = p_id;
  if not found then raise exception 'Ticket not found' using errcode = 'P0002'; end if;
  if a.role not in ('admin','manager','dispatcher') and t.assignee_id is distinct from a.id then
    raise exception 'Only the assigned technician may update this ticket' using errcode = '42501'; end if;
  select * into m from public.material_catalogue where name = p_material and active;
  if not found then raise exception 'Material is not in the catalogue'; end if;
  if p_qty is null or p_qty <= 0 or p_qty > 100000 then raise exception 'Enter a positive quantity'; end if;
  insert into public.ticket_events(ticket_id, actor_id, actor_name, kind, update_type, note, detail)
  values (p_id, a.id, a.name, 'material', 'Internal Follow-up', 'Material used: ' || m.name || ' × ' || p_qty || ' ' || m.unit,
    jsonb_build_object('material', m.name, 'qty', p_qty, 'unit', m.unit))
  returning * into e;
  insert into public.ticket_materials(ticket_id, event_id, material, unit, qty, recorded_at, recorded_by)
  values (p_id, e.id, m.name, m.unit, p_qty, e.at, a.id) returning * into r;
  return r;
end $$;

revoke all on function public._actor(), public._ref(text, text, text), public._check_ticket(public.tickets, public.tickets),
  public._change_ticket(uuid, integer, jsonb, text, text, text, jsonb),
  public.create_ticket(uuid, jsonb), public.update_ticket(uuid, integer, jsonb, text),
  public.add_ticket_note(uuid, text, text, text, text), public.record_technical_activity(uuid, integer, jsonb),
  public.record_customer_update(uuid, integer, jsonb), public.add_ticket_material(uuid, text, numeric)
  from public, anon, authenticated;
grant execute on function public.create_ticket(uuid, jsonb), public.update_ticket(uuid, integer, jsonb, text),
  public.add_ticket_note(uuid, text, text, text, text), public.record_technical_activity(uuid, integer, jsonb),
  public.record_customer_update(uuid, integer, jsonb), public.add_ticket_material(uuid, text, numeric)
  to authenticated;

-- Realtime: RLS above decides who receives each change.
alter publication supabase_realtime add table public.tickets, public.ticket_events, public.ticket_materials;

commit;
