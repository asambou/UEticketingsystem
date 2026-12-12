-- Read-only. Compares the five live lists not yet confirmed on screen with
-- the values migration 005 seeds. Expected: "5 of 5 identical", differing = none.
with expected(key, v) as (values
  ('activities', array['Inspection','Assessment','Installation','Maintenance','Repair','Troubleshooting','Commissioning','Site Survey','Customer Visit','Other']),
  ('categories', array['Solar System','Inverter','Battery Bank','Generator','Electrical Wiring','Changeover / ATS','DB / Breaker','Power Backup','Streetlight','Pump / Power Supply','Site Survey','Commissioning','Preventive Maintenance','Corrective Maintenance','Load Assessment','Other Energy Service']),
  ('units', array['Unit','Piece','Meter','Roll','Set','Pair','Box','Pack','Litre','Kg']),
  ('updateTypes', array['Call','WhatsApp','Email','Site Visit','Internal Follow-up','Escalation']),
  ('yesNo', array['Yes','No'])
),
live as (
  select key, array(select x #>> '{}' from jsonb_array_elements(items) with ordinality as e(x, o) order by o) as v
  from public.reference_lists where key in (select key from expected)
)
select count(*) filter (where e.v = l.v) || ' of 5 identical' as summary,
  coalesce(string_agg(e.key, ', ') filter (where l.v is distinct from e.v), 'none') as differing
from expected e left join live l on l.key = e.key;
