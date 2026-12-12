-- Fictional v1 data written exactly as the v1 front end wrote it (through the
-- v1 save_ticket function and its note formats). Committed, so that migration
-- 005 has real v1 rows to convert. Test databases only.
begin;
insert into auth.users(id, email) values
 ('00000000-0000-4000-8000-0000000000a1', 'fixture-manager@example.test'),
 ('00000000-0000-4000-8000-0000000000a2', 'fixture-tech@example.test'),
 ('00000000-0000-4000-8000-0000000000a3', 'fixture-tech2@example.test');
insert into public.profiles(id, name, role) values
 ('00000000-0000-4000-8000-0000000000a1', 'Fixture Manager', 'manager'),
 ('00000000-0000-4000-8000-0000000000a2', 'Fixture Tech', 'technician'),
 ('00000000-0000-4000-8000-0000000000a3', 'Fixture Tech Two', 'technician');

-- Two imported workbook tickets, inserted directly as the import did.
-- L1: historical assignee with no account, no due date, off-list category, untouched since import.
insert into public.tickets(id, number, data, created_at, legacy_source, events) values
('00000000-0000-4000-8000-0000000000c1', 'WB-0001',
 '{"title":"Legacy inverter fault","customer":"Fixture Lodge","phone":"","location":"Kololi","category":"Old Workbook Category","priority":"High","team":"Technical","assignee":"Old Workbook Tech","due":"","channel":"Not recorded","description":"Imported from workbook","status":"Resolved","resolution":"Replaced fuse","satisfaction":"Not Yet Confirmed","materials":[]}',
 null, '{"source_ticket_id":"WB-0001","workbook":"fixture.xlsx","source_sheet":"Tickets","source_row":2,"ticket":{"Service Request No.":"SR-1"}}',
 -- Same shapes as the live import: an entry with no recorded time, and a site-work entry carrying the original workbook row.
 '[{"at":null,"actor":"Workbook Clerk","type":"Imported record","note":"Imported record. Original ticket WB-0001 / SR-1."},
   {"at":"2026-09-01T16:16:00+00:00","actor":"Old Workbook Tech","type":"Imported technical activity","note":"UE-ACT-260901-0001 · Site Survey · Completed · Status: Resolved Action taken: Replaced fuse","source_activity":{"":"","Activity Type":"Site Survey","Completion Status":"Completed","Vehicle No.":"bjl:3340","Action Taken":"Replaced fuse","Technician Notes":"","Time Started":"1/0/1900 0:01","Time Completed":"1/0/1900 0:30","Submitted By":"Old Workbook Tech"}}]'),
-- L2: imported, then edited once in v1 (so its first event is an edit, not a creation).
('00000000-0000-4000-8000-0000000000c2', 'WB-0002',
 '{"title":"Legacy battery check","customer":"Fixture Office","phone":"220 000 0000","location":"Banjul","category":"Battery Bank","priority":"Medium","team":"Technical","assignee":"Fixture Tech","due":"2026-11-01","channel":"Call","description":"Imported from workbook","status":"Open","resolution":"","satisfaction":"Not Yet Confirmed","materials":[]}',
 '2026-10-01 09:00+00', '{"source_ticket_id":"WB-0002","ticket":{}}', '[]');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a1', true);
do $$
declare t public.tickets; d jsonb;
begin
  -- L2 edited by the manager through the v1 update form.
  select * into t from public.tickets where number = 'WB-0002';
  perform public.save_ticket(t.id, 1, t.data || '{"priority":"High"}', 'priority: High', 'Internal Follow-up');

  -- T1: full lifecycle. Created and assigned by the manager.
  perform public.save_ticket('00000000-0000-4000-8000-0000000000b1', 0,
    '{"title":"Inverter trips under load","customer":"Fixture Hotel","phone":"","location":"Bakau","category":"Inverter","priority":"Critical","team":"Technical","assignee":"Fixture Tech","due":"2026-12-05","channel":"Call","description":"Inverter shuts down when the pump starts","status":"Assigned","resolution":"","satisfaction":"Not Yet Confirmed","materials":[]}',
    'Ticket created. Inverter shuts down when the pump starts', 'Internal Follow-up');
  -- T2: created, unassigned, nothing else.
  perform public.save_ticket('00000000-0000-4000-8000-0000000000b2', 0,
    '{"title":"Generator service","customer":"Fixture Stores","phone":"","location":"Serrekunda","category":"Generator","priority":"Low","team":"Technical","assignee":"","due":"2026-12-20","channel":"WhatsApp","description":"Annual service","status":"Open","resolution":"","satisfaction":"Not Yet Confirmed","materials":[]}',
    'Ticket created. Annual service', 'Internal Follow-up');
end $$;

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a2', true);
do $$
declare t public.tickets;
begin
  select * into t from public.tickets where id = '00000000-0000-4000-8000-0000000000b1';
  -- Note from the ticket view.
  t := public.save_ticket(t.id, t.version, t.data, 'Troubleshooting · In Progress: Checked inverter logs', 'Site Visit');
  -- Tech form, status to In Progress. Action is two lines.
  t := public.save_ticket(t.id, t.version, t.data || '{"status":"In Progress"}',
    E'TECHNICAL ACTIVITY UE-ACT-261201-ABCD1234\nActivity: Repair\nCompletion: In Progress\nStarted: 2026-12-01T09:00\nCompleted: 2026-12-01T11:30\nVehicle: BJL 1234\nAction taken: Replaced DC breaker\nRetested under load\nTechnician notes: Customer present',
    'Internal Follow-up');
  -- Two materials.
  t := public.save_ticket(t.id, t.version, jsonb_set(t.data, '{materials}', '[{"name":"DC breaker","unit":"Unit","qty":1}]'),
    'Material used: DC breaker × 1 Unit', 'Internal Follow-up');
  t := public.save_ticket(t.id, t.version, jsonb_set(t.data, '{materials}', t.data->'materials' || '[{"name":"DC cable 6mm²","unit":"Meter","qty":2.5}]'),
    'Material used: DC cable 6mm² × 2.5 Meter', 'Internal Follow-up');
end $$;

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a1', true);
do $$
declare t public.tickets;
begin
  select * into t from public.tickets where id = '00000000-0000-4000-8000-0000000000b1';
  -- Manager form.
  t := public.save_ticket(t.id, t.version, t.data || '{"satisfaction":"Satisfied"}',
    E'CUSTOMER / MANAGER UPDATE UE-UPD-261202-EFGH5678\nContact: 220 111 1111\nFollow-up required: No\nNext follow-up: Not recorded\nEscalation required: No\nCustomer satisfaction: Satisfied\nUpdate: Customer confirmed power is stable\nNext action: Close after one week\nManager notes: ',
    'Call');
  -- Update form: resolve.
  t := public.save_ticket(t.id, t.version, t.data || '{"status":"Resolved","resolution":"Breaker replaced"}',
    'status: Resolved; resolution: Breaker replaced', 'Internal Follow-up');
end $$;
reset role;
commit;
select 'FIXTURE: v1 data loaded (' || count(*) || ' tickets, ' || sum(jsonb_array_length(events)) || ' events)' from public.tickets;
