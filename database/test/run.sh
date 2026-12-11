#!/usr/bin/env bash
# Builds a throwaway database from the repository migrations and runs every
# SQL test, including the v1 -> v2 upgrade path.
#   1. stub + schema.sql + migrations 002-004   (the v1 database as deployed)
#   2. v1 tests + energy access test             (proves the starting point)
#   3. fixture_v1.sql                            (realistic v1 tickets, committed)
#   4. migration 005                             (aborts on any reconciliation error)
#   5. v2 tests + energy access test
# Usage: database/test/run.sh [database-name]
# Connection settings come from the usual PG* environment variables.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB="${1:-ue_test}"
PSQL=(psql -X -q -v ON_ERROR_STOP=1 -d "$DB")
run() { echo "== $1"; "${PSQL[@]}" -t -f "$1" | { grep -E "PASS|FIXTURE" || true; }; }
dropdb --if-exists "$DB"
createdb "$DB"
"${PSQL[@]}" -f database/test/supabase_stub.sql 2>/dev/null
"${PSQL[@]}" -f database/schema.sql
for m in database/migrations/00[2-4]_*.sql; do run "$m"; done
for t in database/test/v1/*.sql database/test/energy_access.sql; do run "$t"; done
run database/test/fixture_v1.sql
run database/migrations/005_ticket_model_v2.sql
for m in database/migrations/*.sql; do
  case "$m" in */00[2-5]_*) ;; *) run "$m" ;; esac
done
for t in database/test/v2/*.sql database/test/energy_access.sql; do run "$t"; done
echo "== abort check"
bash database/test/abort_check.sh "${DB}_abort"
echo "ALL SQL TESTS PASSED"
