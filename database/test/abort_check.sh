#!/usr/bin/env bash
# Proves migration 005 aborts as a whole when v1 data breaks a rule, leaving
# the v1 table exactly as it was. Called by run.sh with a database name.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB="$1"
PSQL=(psql -X -q -v ON_ERROR_STOP=1 -d "$DB")
dropdb --if-exists "$DB"
createdb "$DB"
"${PSQL[@]}" -f database/test/supabase_stub.sql 2>/dev/null
"${PSQL[@]}" -f database/schema.sql
for m in database/migrations/00[2-4]_*.sql; do "${PSQL[@]}" -f "$m"; done
"${PSQL[@]}" -f database/test/fixture_v1.sql >/dev/null
"${PSQL[@]}" -c "update public.tickets set data = data || '{\"status\":\"Closed\",\"satisfaction\":\"Not Yet Confirmed\"}' where number = 'WB-0002'"
if "${PSQL[@]}" -f database/migrations/005_ticket_model_v2.sql >/dev/null 2>&1; then
  echo "FAIL: migration 005 accepted a ticket that breaks the closure rule"; exit 1
fi
STATE=$("${PSQL[@]}" -At -c "select to_regclass('public.tickets_v1') is null and to_regclass('public.ref_values') is null and exists(select 1 from pg_proc where proname = 'save_ticket') and (select count(*) from public.tickets where data ? 'title') = 4")
[ "$STATE" = "t" ] || { echo "FAIL: v1 state changed after aborted migration"; exit 1; }
dropdb "$DB"
echo " PASS: migration 005 aborts on bad v1 data and leaves the v1 database unchanged."
