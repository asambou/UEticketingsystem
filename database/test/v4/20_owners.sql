-- Migration 009: Alex Sambou has the same invoicing rights as Abdoulie.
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

set role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000000a10');
do $$ begin
  if public.my_invoice_rights() <> '{"level": "write", "approver": true, "owner": true}'::jsonb then raise exception 'FAIL: Alex rights %', public.my_invoice_rights(); end if;
  if (select count(*) from public.list_invoice_people() where owner) <> 2 then raise exception 'FAIL: two owners listed'; end if;
  perform public.set_invoice_access('00000000-0000-4000-8000-000000000a06', 'read', false);
  perform public.update_invoice_settings('{"company":{"name":"Unique Energy Company Ltd","address":"130 Kairaba Avenue","phone":"4498224"},"default_vat":"15","bank_details":{},"footer":"POWERING THE ENERGY OF THE FUTURE"}');
  perform public.set_invoice_stamp('data:image/png;base64,BBBB');
end $$;
select pg_temp.refused($q$select public.set_invoice_access('00000000-0000-4000-8000-000000000a01', 'read', false)$q$, 'Owners always have full access');

-- Alex prepares; he cannot approve his own document, Abdoulie can.
do $$ declare d public.invoice_documents; begin
  d := public.save_invoice_document('00000000-0000-4000-8000-00000000d0a1', null,
    '{"kind":"invoice","currency":"GMD","customer":{"name":"Owner Test Co"},"issue_date":"2026-12-16"}',
    '[{"description":"Service","quantity":1,"unit_price":1000}]');
  perform public.submit_invoice_document(d.id, d.version);
end $$;
select pg_temp.refused($q$select public.review_invoice_document('00000000-0000-4000-8000-00000000d0a1', (select version from public.invoice_documents where id = '00000000-0000-4000-8000-00000000d0a1'), true)$q$, 'You cannot approve%');
select pg_temp.as_user('00000000-0000-4000-8000-000000000a01');
do $$ begin
  perform public.review_invoice_document('00000000-0000-4000-8000-00000000d0a1', (select version from public.invoice_documents where id = '00000000-0000-4000-8000-00000000d0a1'), true, '');
end $$;

-- Other staff are unchanged: a non-owner still cannot manage access.
select pg_temp.as_user('00000000-0000-4000-8000-000000000a05');
select pg_temp.refused($q$select public.set_invoice_access('00000000-0000-4000-8000-000000000a06', 'write', false)$q$, 'Only the invoicing owner%');
reset role;
select 'PASS: Alex and Abdoulie are both invoicing owners; nobody approves their own document.';
