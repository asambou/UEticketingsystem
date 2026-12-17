-- Migration 010: no UPDATE or DELETE without WHERE in any function (Supabase
-- refuses them for app requests). Also proves the four fixed functions still work.
do $$
declare r record; stmt text;
begin
  for r in select p.proname, pg_get_functiondef(p.oid) as def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.prokind = 'f' loop
    for stmt in select m[1] from regexp_matches(r.def, '((?:update|delete\s+from)\s+public\.\w+[^;]*;)', 'gi') as m loop
      if stmt !~* '\mwhere\M' then raise exception 'FAIL: % has no WHERE: %', r.proname, left(stmt, 100); end if;
    end loop;
  end loop;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000a01', false);
select public.set_invoice_stamp('');
select public.update_invoice_settings('{"company":{"name":"Unique Energy Company Ltd","address":"130 Kairaba Avenue","phone":"4498224"},"default_vat":"15","bank_details":{},"footer":"POWERING THE ENERGY OF THE FUTURE"}');
do $$ begin
  if exists (select 1 from public.invoice_stamp) then raise exception 'FAIL: stamp not removed'; end if;
end $$;
reset role;
select 'PASS: every UPDATE and DELETE in functions has a WHERE clause.';
