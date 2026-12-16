-- Migration 008: invoicing access, approval, totals, conversion, payments.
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
create or replace function pg_temp.ver(p uuid) returns integer language sql as $$ select version from public.invoice_documents where id = p $$;

do $$ begin
  if (select owner_id from public.invoice_settings) <> '00000000-0000-4000-8000-000000000a01' then raise exception 'FAIL: Abdoulie is not the invoicing owner'; end if;
end $$;

set role authenticated;

-- Before any grant: only the owner sees invoicing.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a02');
do $$ begin
  if public.my_invoice_rights()->>'level' <> 'none' then raise exception 'FAIL: sales has access before a grant'; end if;
  if exists (select 1 from public.invoice_settings) then raise exception 'FAIL: settings visible without access'; end if;
end $$;
select pg_temp.refused($q$select public.set_invoice_access('00000000-0000-4000-8000-000000000a06', 'write', false)$q$, 'Only the invoicing owner%');

-- A second administrator is not the owner.
reset role; insert into auth.users(id, email) values ('00000000-0000-4000-8000-000000000a07', 'inv-admin2@example.test');
insert into public.profiles(id, name, role) values ('00000000-0000-4000-8000-000000000a07', 'Admin Two', 'admin'); set role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000000a07');
select pg_temp.refused($q$select public.set_invoice_access('00000000-0000-4000-8000-000000000a02', 'write', false)$q$, 'Only the invoicing owner%');
do $$ begin if public.my_invoice_rights()->>'level' <> 'none' then raise exception 'FAIL: other admin has access without a grant'; end if; end $$;

-- Owner grants.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a01');
do $$ begin
  if (public.my_invoice_rights()->>'owner')::boolean is not true then raise exception 'FAIL: owner flag'; end if;
  perform public.set_invoice_access('00000000-0000-4000-8000-000000000a02', 'write', false);
  perform public.set_invoice_access('00000000-0000-4000-8000-000000000a03', 'read', false);
  perform public.set_invoice_access('00000000-0000-4000-8000-000000000a05', 'write', true);
  if (select count(*) from public.list_invoice_people()) < 6 then raise exception 'FAIL: people list'; end if;
end $$;
select pg_temp.refused($q$select public.set_invoice_access('00000000-0000-4000-8000-000000000a04', 'read', false)$q$, 'Their role cannot be given invoice access');
select pg_temp.refused($q$select public.set_invoice_access('00000000-0000-4000-8000-000000000a06', 'none', true)$q$, 'An approver needs%');

-- Read-only and technician cannot write.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a03');
select pg_temp.refused($q$select public.save_invoice_document('00000000-0000-4000-8000-00000000d0ff', null, '{"kind":"proforma","currency":"GMD","customer":{"name":"X"}}', '[]')$q$, 'You do not have write access%');
select pg_temp.as_user('00000000-0000-4000-8000-000000000a04');
select pg_temp.refused($q$select public.save_invoice_document('00000000-0000-4000-8000-00000000d0ff', null, '{"kind":"proforma","currency":"GMD","customer":{"name":"X"}}', '[]')$q$, 'You do not have write access%');

-- Sales prepares a proforma; totals are calculated on the server.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a02');
do $$ declare d public.invoice_documents; begin
  d := public.save_invoice_document('00000000-0000-4000-8000-00000000d001', null,
    '{"kind":"proforma","currency":"GMD","customer":{"name":"Kairaba Clinic","address":"Kairaba Avenue","phone":"7000000"},"title":"Solar backup","issue_date":"2026-12-16","valid_until":"Two Weeks","vat_rate":"15","discount_kind":"amount","discount_value":"1000","subtotal":"1"}',
    '[{"description":"Inverter 5kVA","quantity":2,"unit_price":25000},{"description":"Battery 200Ah","quantity":4,"unit_price":12500.50},{"description":"Installation","quantity":1,"unit_price":5000}]');
  if d.number !~ '^SLI2026[0-9]{3}$' then raise exception 'FAIL: number %', d.number; end if;
  if d.subtotal <> 105002 or d.discount_amount <> 1000 or d.vat_amount <> 15600.30 or d.total <> 119602.30 then
    raise exception 'FAIL: totals % % % %', d.subtotal, d.discount_amount, d.vat_amount, d.total; end if;
  if d.status <> 'draft' or d.prepared_by_name <> 'Aminata Yatim' then raise exception 'FAIL: draft fields'; end if;
  perform public.submit_invoice_document(d.id, d.version);
end $$;
select pg_temp.refused($q$select public.save_invoice_document('00000000-0000-4000-8000-00000000d001', pg_temp.ver('00000000-0000-4000-8000-00000000d001'), '{"currency":"GMD","customer":{"name":"X"}}', '[]')$q$, 'Only draft or returned%');
-- A preparer cannot approve, and a non-approver cannot either.
select pg_temp.refused($q$select public.review_invoice_document('00000000-0000-4000-8000-00000000d001', pg_temp.ver('00000000-0000-4000-8000-00000000d001'), true)$q$, 'You are not an approver');
select pg_temp.as_user('00000000-0000-4000-8000-000000000a03');
select pg_temp.refused($q$select public.review_invoice_document('00000000-0000-4000-8000-00000000d001', pg_temp.ver('00000000-0000-4000-8000-00000000d001'), true)$q$, 'You are not an approver');

-- Abdoulie returns it, sales fixes it, the added approver stamps it.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a01');
select pg_temp.refused($q$select public.review_invoice_document('00000000-0000-4000-8000-00000000d001', pg_temp.ver('00000000-0000-4000-8000-00000000d001'), false, '')$q$, 'Say why%');
select public.review_invoice_document('00000000-0000-4000-8000-00000000d001', pg_temp.ver('00000000-0000-4000-8000-00000000d001'), false, 'Use the 15 percent discount agreed');
select pg_temp.as_user('00000000-0000-4000-8000-000000000a02');
do $$ declare d public.invoice_documents; begin
  d := public.save_invoice_document('00000000-0000-4000-8000-00000000d001', pg_temp.ver('00000000-0000-4000-8000-00000000d001'),
    format('{"currency":"GMD","customer_id":"%s","title":"Solar backup","issue_date":"2026-12-16","discount_kind":"percent","discount_value":"15"}',
      (select customer_id from public.invoice_documents where id = '00000000-0000-4000-8000-00000000d001'))::jsonb,
    '[{"description":"Inverter 5kVA","quantity":2,"unit_price":25000}]');
  if d.total <> 48875 then raise exception 'FAIL: percent discount total %', d.total; end if;
  perform public.submit_invoice_document(d.id, d.version);
end $$;
select pg_temp.as_user('00000000-0000-4000-8000-000000000a05');
do $$ declare d public.invoice_documents; begin
  d := public.review_invoice_document('00000000-0000-4000-8000-00000000d001', pg_temp.ver('00000000-0000-4000-8000-00000000d001'), true, 'Approved');
  if d.status <> 'approved' or d.approved_by_name <> 'Manager One' then raise exception 'FAIL: approval'; end if;
end $$;
-- Stale versions are refused.
select pg_temp.refused($q$select public.submit_invoice_document('00000000-0000-4000-8000-00000000d001', 1)$q$, 'This document changed%');

-- Convert to invoice, approve, pay in two parts with receipts.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a02');
do $$ declare inv public.invoice_documents; begin
  inv := public.convert_proforma_to_invoice('00000000-0000-4000-8000-00000000d001', pg_temp.ver('00000000-0000-4000-8000-00000000d001'), '00000000-0000-4000-8000-00000000d002');
  if inv.kind <> 'invoice' or inv.total <> 48875 or inv.source_id <> '00000000-0000-4000-8000-00000000d001' then raise exception 'FAIL: conversion'; end if;
  if (select status from public.invoice_documents where id = '00000000-0000-4000-8000-00000000d001') <> 'converted' then raise exception 'FAIL: proforma not marked converted'; end if;
  perform public.submit_invoice_document(inv.id, inv.version);
end $$;
select pg_temp.refused($q$select public.convert_proforma_to_invoice('00000000-0000-4000-8000-00000000d001', pg_temp.ver('00000000-0000-4000-8000-00000000d001'), '00000000-0000-4000-8000-00000000d0aa')$q$, 'Only an approved proforma%');
select pg_temp.refused($q$select public.record_invoice_payment('00000000-0000-4000-8000-00000000d002', '00000000-0000-4000-8000-00000000d003', 100, '2026-12-20', 'Cash')$q$, 'Payments are recorded against an approved invoice');
select pg_temp.as_user('00000000-0000-4000-8000-000000000a01');
select public.review_invoice_document('00000000-0000-4000-8000-00000000d002', pg_temp.ver('00000000-0000-4000-8000-00000000d002'), true);
select pg_temp.as_user('00000000-0000-4000-8000-000000000a02');
select pg_temp.refused($q$select public.record_invoice_payment('00000000-0000-4000-8000-00000000d002', '00000000-0000-4000-8000-00000000d003', 50000, '2026-12-20', 'Cash')$q$, 'Enter an amount%');
do $$ declare r public.invoice_documents; begin
  r := public.record_invoice_payment('00000000-0000-4000-8000-00000000d002', '00000000-0000-4000-8000-00000000d003', 20000, '2026-12-20', 'Bank transfer', 'TRX-1');
  if r.number !~ '^RCT2026[0-9]{3}$' or r.total <> 20000 then raise exception 'FAIL: receipt %', r.number; end if;
  perform public.submit_invoice_document(r.id, r.version);
  r := public.record_invoice_payment('00000000-0000-4000-8000-00000000d002', '00000000-0000-4000-8000-00000000d004', 28875, '2026-12-21', 'Cash');
  perform public.submit_invoice_document(r.id, r.version);
end $$;
-- Pending receipts count against the outstanding amount.
select pg_temp.refused($q$select public.record_invoice_payment('00000000-0000-4000-8000-00000000d002', '00000000-0000-4000-8000-00000000d005', 1, '2026-12-21', 'Cash')$q$, 'Enter an amount%');
select pg_temp.as_user('00000000-0000-4000-8000-000000000a01');
do $$ declare i public.invoice_documents; begin
  perform public.review_invoice_document('00000000-0000-4000-8000-00000000d003', pg_temp.ver('00000000-0000-4000-8000-00000000d003'), true);
  select * into i from public.invoice_documents where id = '00000000-0000-4000-8000-00000000d002';
  if i.status <> 'approved' or i.paid_amount <> 20000 then raise exception 'FAIL: part payment'; end if;
  perform public.review_invoice_document('00000000-0000-4000-8000-00000000d004', pg_temp.ver('00000000-0000-4000-8000-00000000d004'), true);
  select * into i from public.invoice_documents where id = '00000000-0000-4000-8000-00000000d002';
  if i.status <> 'paid' or i.paid_amount <> 48875 then raise exception 'FAIL: paid status % %', i.status, i.paid_amount; end if;
end $$;

-- Read-only user sees everything, including history; direct writes are refused.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a03');
do $$ begin
  if (select count(*) from public.invoice_documents) <> 4 then raise exception 'FAIL: read access count'; end if;
  if (select count(*) from public.invoice_events where document_id = '00000000-0000-4000-8000-00000000d001') < 6 then raise exception 'FAIL: history'; end if;
end $$;
select pg_temp.refused($q$update public.invoice_documents set total = 1$q$, 'permission denied%');
select pg_temp.refused($q$insert into public.invoice_access(profile_id, level) values ('00000000-0000-4000-8000-000000000a03', 'write')$q$, 'permission denied%');

-- Removing access hides invoicing again; access ends when a role is no longer eligible.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a01');
select public.set_invoice_access('00000000-0000-4000-8000-000000000a03', 'none', false);
select pg_temp.as_user('00000000-0000-4000-8000-000000000a03');
do $$ begin if exists (select 1 from public.invoice_documents) then raise exception 'FAIL: access not removed'; end if; end $$;
reset role;
update public.profiles set role = 'technician' where id = '00000000-0000-4000-8000-000000000a02';
do $$ begin if public.invoice_level('00000000-0000-4000-8000-000000000a02') <> 'none' then raise exception 'FAIL: ineligible role kept access'; end if; end $$;
update public.profiles set role = 'sales' where id = '00000000-0000-4000-8000-000000000a02';
do $$ begin
  if (select count(*) from public.energy_access_audit where action = 'invoice_access') <> 4 then raise exception 'FAIL: access audit'; end if;
end $$;
-- Settings and stamp: owner only; the stamp is readable only with access.
set role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000000a05');
select pg_temp.refused($q$select public.set_invoice_stamp('data:image/png;base64,AAAA')$q$, 'Only the invoicing owner%');
select pg_temp.as_user('00000000-0000-4000-8000-000000000a01');
select pg_temp.refused($q$select public.set_invoice_stamp('javascript:alert(1)')$q$, 'Use a PNG or JPEG%');
select public.set_invoice_stamp('data:image/png;base64,AAAA');
select public.update_invoice_settings('{"company":{"name":"Unique Energy Company Ltd","address":"130 Kairaba Avenue","phone":"4498224"},"default_vat":"15","bank_details":{"USD":"Bank: Example"},"footer":"POWERING THE ENERGY OF THE FUTURE"}');
select pg_temp.as_user('00000000-0000-4000-8000-000000000a03');
do $$ begin if exists (select 1 from public.invoice_stamp) then raise exception 'FAIL: stamp visible without access'; end if; end $$;
select pg_temp.as_user('00000000-0000-4000-8000-000000000a05');
do $$ begin
  if not exists (select 1 from public.invoice_stamp) then raise exception 'FAIL: approver cannot see the stamp'; end if;
  if (select bank_details->>'USD' from public.invoice_settings) <> 'Bank: Example' then raise exception 'FAIL: settings'; end if;
end $$;
reset role;
select 'PASS: invoicing access, approval, totals, conversion and payments.';
