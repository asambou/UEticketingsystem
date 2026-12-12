-- Read-only check to run in the Supabase SQL Editor BEFORE migration 005.
-- It changes nothing. Every row it returns is something migration 005 would
-- either reject (the migration then aborts and rolls back) or handle in a way
-- you should know about first. An empty "finding" list means no surprises.
with v1 as (
  select t.id, t.number, t.data d, t.events, t.legacy_source is not null as legacy
  from public.tickets t
),
lists(k, v) as (
  values
  ('status', array['Open','Assigned','In Progress','Pending Customer','Pending Parts','Escalated','Resolved - Pending Confirmation','Resolved','Closed','Cancelled']),
  ('priority', array['Critical','High','Medium','Low']),
  ('satisfaction', array['Satisfied','Partly Satisfied','Not Satisfied','No Response','Not Yet Confirmed']),
  ('team', array['Technical','Projects','Customer Service','Sales / Admin','Operations']),
  ('channel', array['Call','WhatsApp','Email','Site Visit','Internal Follow-up','Escalation','Not recorded']),
  ('category', array['Solar System','Inverter','Battery Bank','Generator','Electrical Wiring','Changeover / ATS','DB / Breaker','Power Backup','Streetlight','Pump / Power Supply','Site Survey','Commissioning','Preventive Maintenance','Corrective Maintenance','Load Assessment','Other Energy Service'])
),
findings as (
  -- 1. Values outside the lists. Migration keeps them; they are only checked when changed.
  select 'off-list value (kept as-is)' as finding, v1.number, l.k || ' = ' || coalesce(v1.d->>l.k, 'NULL') as detail
  from v1 cross join lists l where not (coalesce(v1.d->>l.k, '') = any(l.v))
  union all
  -- 2. Constraint violations. Any row here ABORTS migration 005.
  select 'BLOCKS MIGRATION: title length', number, coalesce(length(btrim(d->>'title')), 0)::text from v1 where coalesce(length(btrim(d->>'title')), 0) not between 1 and 160
  union all select 'BLOCKS MIGRATION: customer length', number, coalesce(length(btrim(d->>'customer')), 0)::text from v1 where coalesce(length(btrim(d->>'customer')), 0) not between 1 and 120
  union all select 'BLOCKS MIGRATION: location length', number, coalesce(length(btrim(d->>'location')), 0)::text from v1 where coalesce(length(btrim(d->>'location')), 0) not between 1 and 180
  union all select 'BLOCKS MIGRATION: description length', number, coalesce(length(btrim(d->>'description')), 0)::text from v1 where coalesce(length(btrim(d->>'description')), 0) not between 1 and 6000
  union all select 'BLOCKS MIGRATION: phone length', number, length(d->>'phone')::text from v1 where length(coalesce(d->>'phone', '')) > 40
  union all select 'BLOCKS MIGRATION: resolution length', number, length(d->>'resolution')::text from v1 where length(coalesce(d->>'resolution', '')) > 6000
  union all select 'BLOCKS MIGRATION: resolved without resolution', number, d->>'status' from v1 where d->>'status' in ('Resolved - Pending Confirmation','Resolved','Closed') and coalesce(btrim(d->>'resolution'), '') = ''
  union all select 'BLOCKS MIGRATION: closed without feedback', number, d->>'satisfaction' from v1 where d->>'status' = 'Closed' and d->>'satisfaction' = 'Not Yet Confirmed'
  union all select 'BLOCKS MIGRATION: Assigned with no assignee', number, '' from v1 where d->>'status' = 'Assigned' and coalesce(d->>'assignee', '') = ''
  union all select 'BLOCKS MIGRATION: no due date on a non-legacy ticket', number, coalesce(d->>'due', 'NULL') from v1 where coalesce(d->>'due', '') = '' and not legacy
  union all select 'BLOCKS MIGRATION: due is not a date', number, d->>'due' from v1 where coalesce(d->>'due', '') <> '' and d->>'due' !~ '^\d{4}-\d{2}-\d{2}$'
  union all select 'BLOCKS MIGRATION: events is not an array', number, jsonb_typeof(events) from v1 where jsonb_typeof(events) <> 'array'
  union all select 'BLOCKS MIGRATION: bad material entry', number, m::text from v1, jsonb_array_elements(coalesce(d->'materials', '[]')) m
    where jsonb_typeof(m) <> 'object' or jsonb_typeof(m->'qty') <> 'number' or (m->>'qty')::numeric <= 0
  union all
  -- 3. Assignees without an account. Kept as a historical name, not linked to a login.
  select 'historical assignee (no account)', number, d->>'assignee' from v1
  where coalesce(d->>'assignee', '') <> '' and not exists (select 1 from public.profiles p where p.name = v1.d->>'assignee')
  union all
  -- 4. Event authors without an account. Kept as a name on the event.
  select 'event author without account', null, e->>'actor' || ' (' || count(*) || ' events)'
  from v1, jsonb_array_elements(events) e
  where not exists (select 1 from public.profiles p where p.name = e->>'actor')
  group by e->>'actor'
  union all
  -- 5. History entries. Missing times stay empty; extra fields are kept whole.
  select 'history entry with no time (kept, shown as Not recorded)', number, coalesce(e->>'actor', '') from v1, jsonb_array_elements(events) e where e->>'at' is null
  union all select 'history entry with extra fields (kept in full)', number, (select string_agg(k, ', ') from jsonb_object_keys(e - array['at','actor','type','note','changes']) k)
  from v1, jsonb_array_elements(events) e where (e - array['at','actor','type','note','changes']) <> '{}'::jsonb
  union all select 'BLOCKS MIGRATION: history time is not a timestamp', number, e->>'at' from v1, jsonb_array_elements(events) e
  where e->>'at' is not null and e->>'at' !~ '^\d{4}-\d{2}-\d{2}'
)
select * from findings order by finding, number;

-- Run this second query separately. It shows what the live reference_lists
-- table holds, so it can be compared with the lists migration 005 seeds.
-- select key, jsonb_array_length(items) as n, items from public.reference_lists order by key;

-- And this third one: the totals the migration must reproduce exactly.
-- select count(*) as tickets, sum(jsonb_array_length(events)) as events, sum(jsonb_array_length(data->'materials')) as materials, count(*) filter (where legacy_source is not null) as legacy from public.tickets;
