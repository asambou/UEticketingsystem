-- Work done through the v2 functions while v2 is live. Committed, so the
-- rollback has real v2 data to carry back.
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a1', true);
select public.create_ticket('00000000-0000-4000-8000-0000000000e1', '{"title":"Made in v2","customer":"Rollback Co","phone":"","location":"Sukuta","category":"Generator","priority":"High","team":"Technical","channel":"Call","description":"Created after the cut-over","assignee_id":"00000000-0000-4000-8000-0000000000a2","due":"2027-01-10"}');
select public.update_ticket('00000000-0000-4000-8000-0000000000b1', (select version from public.tickets where id = '00000000-0000-4000-8000-0000000000b1'), '{"satisfaction":"Partly Satisfied"}');
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a2', true);
select public.add_ticket_note('00000000-0000-4000-8000-0000000000e1', 'Site Visit', 'Inspection', 'In Progress', 'Checked the alternator');
select public.record_technical_activity('00000000-0000-4000-8000-0000000000e1', 1, '{"activity":"Repair","completion":"Completed","started":"2027-01-09T09:00","completed":"2027-01-09T11:00","vehicle":"BJL 77","action":"Replaced AVR","notes":"Customer present","status":"In Progress"}');
select public.add_ticket_material('00000000-0000-4000-8000-0000000000e1', 'Fuse', 2);
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a1', true);
select public.record_customer_update('00000000-0000-4000-8000-0000000000e1', 2, '{"type":"WhatsApp","contact":"220 222","followup":"No","due":"","escalation":"No","satisfaction":"Satisfied","status":"In Progress","resolution":"","notes":"Customer happy","next_action":"Close next week","manager_notes":""}');
reset role;
commit;
select 'FIXTURE: v2 activity recorded (1 new ticket, 6 v2 events, 1 material)';
