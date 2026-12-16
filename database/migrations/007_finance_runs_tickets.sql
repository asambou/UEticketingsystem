-- Migration 007: finance can update tickets too.
-- Owner decision: every office role (everyone except technicians) runs tickets.
-- Technicians keep updating only the tickets assigned to them.
begin;
update public.staff_roles set runs_tickets = true where key = 'finance';
do $$ begin
  if exists (select 1 from public.staff_roles where key <> 'technician' and not runs_tickets) then
    raise exception 'An office role still cannot run tickets. Nothing changed.';
  end if;
end $$;
commit;
