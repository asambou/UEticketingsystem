# Cut-over to v2 (database migration 005 and the v2 front end)

About 15 minutes. Pick a quiet time and tell staff the desk will be unavailable for that time. Avoid the Supabase maintenance window on 15 December, 14:15 to 15:15 GMT.

Before you start, both pull requests are merged into `main`: the v2 front end (it stays switched off with `FRONTEND: v1`) and this rollback.

## 1. Checks (read-only)

In the Supabase SQL Editor of the live project:

1. Run `database/check_lists_005.sql`. It must say `5 of 5 identical`.
2. Run `database/preflight_005.sql`. It must show no `BLOCKS MIGRATION` rows.

## 2. Database

Open https://raw.githubusercontent.com/asambou/UEticketingsystem/main/database/migrations/005_ticket_model_v2.sql, copy all of it into a new SQL Editor query and run it. Expected result: `Success. No rows returned`. Any error means nothing was changed. Stop there and send the error.

From this moment the old front end cannot save tickets, so do step 3 straight away.

## 3. Front end

On GitHub, edit `.github/workflows/pages.yml` on `main`. Change `FRONTEND: v1` to `FRONTEND: v2` and commit. Wait for the Actions run to finish (about two minutes), then load the site with Ctrl+Shift+R.

## 4. Check it works

1. Sign in. The ticket count and the tickets match what you had before. The two imported tickets still show Ousman Njie.
2. Open a ticket. Its history is all there.
3. Open the site in a second browser window. In the first window, create a ticket called "Cut-over check". It appears in the second window without refreshing. Then set it to Cancelled with the note "Cut-over check".
4. Sign in as a technician, if one is available. They see only the work pages they should.

## If anything fails: roll back

1. Run `database/rollback_005.sql` in the SQL Editor. It writes everything done in v2 back into the v1 table, then restores v1. If its own check fails, nothing changes.
2. Change `FRONTEND: v2` back to `FRONTEND: v1` and commit.

CI proves this rollback on every push. It records real work in v2, rolls back, runs all the v1 tests on the result, and applies 005 again.
