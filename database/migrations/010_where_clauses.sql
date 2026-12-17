-- Migration 010: every UPDATE and DELETE in a function has a WHERE clause.
-- Supabase refuses UPDATE or DELETE without WHERE for requests from the app
-- ("UPDATE requires a WHERE clause"), even inside functions. These four
-- statements touch single-row tables and had none, so saving invitations,
-- approving the release, saving invoice settings and removing the stamp
-- failed in the app. Each gets "where id" (the one row's key is true).
-- The rewrite stops if a statement is not found, and the final check stops
-- if any function still has an UPDATE or DELETE without WHERE.
-- One transaction.
begin;

do $$
declare
  r record; out text; i int;
  rules text[][] := array[
    ['update public.energy_invitation_release set approved=false,approval_reference='''',approved_by=null,approved_at=null;',
     'update public.energy_invitation_release set approved=false,approval_reference='''',approved_by=null,approved_at=null where id;'],
    ['approved_by=auth.uid(),approved_at=now();',
     'approved_by=auth.uid(),approved_at=now() where id;'],
    ['footer = coalesce(p->>''footer'', footer);',
     'footer = coalesce(p->>''footer'', footer)
  where id;'],
    ['if p_image is null or p_image = '''' then delete from public.invoice_stamp;',
     'if p_image is null or p_image = '''' then delete from public.invoice_stamp where id;']
  ];
  hits int[] := array[0, 0, 0, 0];
begin
  for r in select p.oid, pg_get_functiondef(p.oid) as def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.prokind = 'f'
             and p.proname in ('energy_stage_invitation', 'energy_set_invitation_release', 'update_invoice_settings', 'set_invoice_stamp') loop
    out := r.def;
    for i in 1 .. array_length(rules, 1) loop
      if position(rules[i][1] in out) > 0 then
        hits[i] := hits[i] + 1;
        out := replace(out, rules[i][1], rules[i][2]);
      end if;
    end loop;
    execute out;
  end loop;
  for i in 1 .. array_length(rules, 1) loop
    if hits[i] <> 1 then raise exception 'Expected one match for: % (found %). Nothing changed.', rules[i][1], hits[i]; end if;
  end loop;
end $$;

-- No UPDATE or DELETE without WHERE anywhere in public functions.
do $$
declare r record; stmt text;
begin
  for r in select p.proname, pg_get_functiondef(p.oid) as def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.prokind = 'f' loop
    for stmt in select m[1] from regexp_matches(r.def, '((?:update|delete\s+from)\s+public\.\w+[^;]*;)', 'gi') as m loop
      if stmt !~* '\mwhere\M' then
        raise exception 'Function % has an UPDATE or DELETE without WHERE: %. Nothing changed.', r.proname, left(stmt, 120);
      end if;
    end loop;
  end loop;
end $$;

commit;
