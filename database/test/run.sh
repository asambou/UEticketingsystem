#!/usr/bin/env bash
# Builds a throwaway database from the repository migrations and runs every
# SQL test, including the v1 -> v2 upgrade path.
#   1. stub + schema.sql + migrations 002-004   (the v1 database as deployed)
#   2. v1 tests + energy access test             (proves the starting point)
#   3. fixture_v1.sql                            (realistic v1 tickets, committed)
#   4. migration 005                             (aborts on any reconciliation error)
#   5. v2 tests + energy access test
#   6. v2 activity, rollback_005.sql, v1 tests again, then 005 re-applied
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
for t in database/test/v2/*.sql database/test/energy_access.sql; do run "$t"; done
# Rollback: real v2 work, roll back, prove v1 is whole again, then re-apply 005.
run database/test/rollback/00_v2_activity.sql
run database/rollback_005.sql
run database/test/rollback/10_restored.sql
for t in database/test/v1/*.sql database/test/energy_access.sql; do run "$t"; done
run database/migrations/005_ticket_model_v2.sql
run database/test/v2/20_permissions.sql
echo " PASS: migration 005 applies again after a rollback."
# Migration 006 (staff roles) on top of v2.
run database/test/v3/00_queue_fixture.sql
run database/migrations/006_staff_roles.sql
for t in database/test/v3/*_roles.sql database/test/v2/20_permissions.sql database/test/energy_access.sql; do run "$t"; done
run database/migrations/007_finance_runs_tickets.sql
run database/test/v3/20_finance.sql
run database/test/v4/00_invoice_people.sql
run database/migrations/008_invoicing.sql
run database/test/v4/10_invoicing.sql
run database/test/v4/15_alex.sql
run database/migrations/009_invoice_owners.sql
run database/test/v4/20_owners.sql
run database/migrations/010_where_clauses.sql
run database/test/v4/30_where.sql
run database/migrations/011_add_materials.sql
run database/test/v4/40_materials.sql
run database/migrations/012_access_groups.sql
run database/test/v4/50_groups.sql
run database/migrations/013_default_groups.sql
run database/test/v4/60_default_groups.sql
run database/migrations/014_sales_deals.sql
run database/test/v4/70_deals.sql
run database/migrations/015_weekly_sales.sql
run database/test/v4/80_weekly.sql
run database/migrations/016_target_price.sql
run database/test/v4/90_target_price.sql
run database/migrations/017_sales_registers.sql
run database/test/v4/95_registers.sql
run database/migrations/018_stock.sql
run database/test/v4/97_stock.sql
run database/migrations/019_store_details.sql
run database/test/v4/98_store_details.sql
run database/test/v4/30_where.sql
for m in database/migrations/*.sql; do
  case "$m" in */0[01][0-9]_*) ;; *) run "$m" ;; esac
done
echo "== abort check"
bash database/test/abort_check.sh "${DB}_abort"
echo "ALL SQL TESTS PASSED"
