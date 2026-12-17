-- Migration 011: office staff add materials; technicians cannot; duplicates refused.
create or replace function pg_temp.refused(p_sql text, p_like text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'FAIL: expected refusal: %', p_sql;
exception when others then
  if sqlerrm like 'FAIL:%' then raise; end if;
  if sqlerrm not like p_like then raise exception 'FAIL: wrong refusal for %: %', p_sql, sqlerrm; end if;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000a02', false);
select public.add_catalogue_item('Test cable 99mm', 'Meter');
select pg_temp.refused($q$select public.add_catalogue_item('test CABLE 99mm', 'Meter')$q$, 'That material is already%');
select pg_temp.refused($q$select public.add_catalogue_item('Odd unit thing', 'Bucketful')$q$, 'Choose a unit%');
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000a04', false);
select pg_temp.refused($q$select public.add_catalogue_item('Tech item', 'Meter')$q$, 'Your role cannot add materials');
reset role;
do $$ begin
  if not exists (select 1 from public.material_catalogue where name = 'Test cable 99mm' and unit = 'Meter' and active) then raise exception 'FAIL: material not added'; end if;
end $$;
select 'PASS: office staff add materials; technicians and duplicates refused.';
