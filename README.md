# Unique Group Service Desk

A lightweight service desk tailored to Unique Group's energy-service operations. The web interface runs on GitHub Pages; Supabase provides staff authentication and a shared PostgreSQL database. No server secrets are shipped to the browser.

## Features

- Customer/site intake, service category, contact channel, priority and follow-up date.
- Dispatcher/manager assignment, technician updates, escalation, pending-parts and pending-customer stages.
- Work activities and completion outcomes recorded in the timeline.
- Resolution summary and customer-feedback checks before closure.
- Server-generated ticket numbers, immutable history through the API, and version checks that reject stale writes.
- Material usage against 37 catalogue items, staff workload, category reports, CSV and full JSON exports.
- Responsive layout and a clearly separate browser-only demo at `demo.html`.

The supplied CSV is a set of master lists, not historical ticket records. It supplies 10 statuses, 16 service categories, 5 teams, 10 activity types, 11 private staff-directory entries and 37 material items. Staff emails and phone numbers from the original file stay in protected database tables. The public demo uses fictional staff names and customer records.

## First deployment

1. Run `database/schema.sql` **once**, then apply every file in `database/migrations/` in number order in your Supabase project's SQL Editor. For an existing installation, apply only unapplied migrations, and never rerun the initializer. `database/test/run.sh` builds this exact chain from empty in CI, so the repository alone reproduces the database.
2. Set the Project URL and **publishable** key in `config.js`. Never use a secret or `service_role` key.
3. In GitHub repository **Settings → Pages**, choose **GitHub Actions**. Push to `main` to run `.github/workflows/pages.yml`. Only the six website files are included in the published artifact.
4. In Supabase **Authentication → URL Configuration**, set the Site URL to the final Pages URL, including its repository path and trailing slash. Add that exact URL to allowed redirect URLs. Invite/password-reset emails return here.
5. In **Authentication → Sign In / Providers**, disable new user signups; provision staff centrally. Disable anonymous sign-ins. Use suitable password protection and company email delivery before wider rollout.
6. Invite a staff user from **Authentication → Users**. Invitations send email: do this only for intended staff. The recipient follows the link and sets their own password in the app. If using Supabase's default mail service, check its recipient restrictions; configure your organisation's SMTP for staff rollout.
7. Add their profile using their Auth user UUID, exact name, and role:

```sql
insert into public.profiles (id, name, role)
values ('AUTH-USER-UUID-HERE', 'Staff Name', 'admin');
```

Use `manager`, `dispatcher`, or `technician` for subsequent users. After bootstrap, use the administrator-only Team access screen for invitations, role changes and deactivation; there is no self-service role elevation. Do not grant admin based solely on an email address embedded in a request.

## Permissions

All active staff can read the company service queue and active staff names/roles for coordination. The application does not provide a customer portal or isolate records by branch. Managers, dispatchers and admins can create tickets and edit ownership, priority and all workflow stages. Technicians can update status, follow-up date, resolution, satisfaction and materials only on their own assigned tickets; they cannot newly close/cancel tickets or change assignment/intake fields. Database checks enforce this even if the browser is modified. No public reads or direct client inserts, updates or deletes are granted. Work history is appended in the save transaction and includes the actual resulting data, independently of the submitted note.

Deactivate a profile with `update public.profiles set active=false where id='UUID';`. The next database request checks active membership. Account/password administration stays in Supabase Auth. Use unique names matching the intended assignee; user UUIDs are used for authentication.

## Usage

Dispatch creates a ticket, chooses a follow-up date, and assigns a member of staff. The technician records the work activity and completion result, notes any customer contact, and adds materials used. They resolve with a summary, then dispatch records customer feedback and closes. Reopen by selecting an active stage and recording the next follow-up date. Waiting tickets still count as overdue once their follow-up date passes. This is a follow-up tracker, not a negotiated SLA engine. Refresh the page to retrieve colleagues' latest changes; stale writes fail without replacing the newer ticket.

Use `demo.html` for management review. It never connects to Supabase and stores fictional records locally. Local demo data is not copied to the shared database. Production does not fall back to demo on a connection failure.

## Preview locally

From this folder, run:

```sh
python3 -m http.server 4173 --bind 127.0.0.1
```

Visit `http://127.0.0.1:4173/demo.html`. Visit the root for the configured shared version. Modern browsers and HTTPS (or localhost for preview) are required.

## Backups and later server migration

Download full JSON exports for a portable record of tickets, material usage and events. Keep exports with company-protected files. CSV is for reporting and omits the full timeline. JSON exports are not a database restore mechanism; take PostgreSQL backups through the Supabase-supported backup/export process and test recovery before relying on this for critical operations.

The interface consists of portable HTML/CSS/JavaScript and can be hosted on nginx or another static web server. For the simplest move, host the interface on the new server while retaining Supabase. To move the entire service, migrate PostgreSQL tables, sequences, functions and policies, then choose either a self-hosted Supabase stack (including Auth) or a replacement authenticated API. Auth accounts do not migrate by importing the two public tables alone. Update the adapter functions `request`, `loadShared` and `saveTicket` in `app.js` if replacing the API. Change the Auth Site URL and redirects to the new origin. Test roles, stale writes and recovery before switching staff over.

## Current boundaries

No attachments, automated customer email/WhatsApp notifications, inventory balances, scheduled SLA escalations or real-time subscriptions are included. Administrator-only membership management and staff invitation emails are included. Selecting WhatsApp records a communication event; it does not send a message. Material quantities are usage records, not stock deductions. The material catalogue and operational dropdowns are versioned in `lists.js`. Font files are loaded from Google Fonts, with local sans-serif fallbacks.

The JSON/data API is designed for an initial small team; the current UI loads the visible company queue at sign-in. Add server-side pagination and date-bounded reporting before the queue grows large. Sessions live in the current tab's session storage and tokens are refreshed when needed. Use normal sign-out on shared devices.


## Continuity from an existing workbook

Imported records keep the exact original ticket number. The protected `legacy_source` column retains original ticket fields, technical-activity fields, source sheet/row, import timestamp and source fingerprint. The ticket detail shows original service-request number, contact information, invoice, internal notes and data-quality issues, with the full original fields available in a disclosure. JSON exports include this provenance. The original workbook is not modified.

A missing or invalid original creation date stays null; it is not replaced with the import date. A valid original SLA target supplies the initial due / follow-up calendar date and its exact original timestamp remains in provenance. Missing source due dates can stay blank on existing imported records. New tickets still require a valid date. The contact channel is `Not recorded` if the workbook did not capture it. Only submitted registers are imported; unsaved intake/manager form values are not operational history.

An imported historical assignee stays attached even before that person has an account. Managers can continue editing the record without silently losing this assignment. Reassignments still require active staff, and an imported name does not grant authentication or broader access. Add an invited staff account with the matching unique display name to enable that technician's access. The team workload view includes historical assignees explicitly labelled as awaiting an account.

Private import SQL and customer extracts must never be committed to this public repository. Migration inserts should use deterministic identity, duplicate-number protection, a transaction and a post-import reconciliation. Existing live tickets must never be overwritten by a workbook re-import. `database/test/v1/20_legacy.sql` and `database/test/v2/` exercise continuity cases with fictional fixtures. Legacy source metadata is not writable through any API function.


## Energy access and workbook work areas

The approved `profiles` table is the Energy membership allowlist. An Auth account, a matching email domain, or an active entry in the old workbook directory does not grant access on its own. Public signup, anonymous login and social providers are disabled in the selected project. Only an approved active administrator can invite accounts and approve membership. Deactivation is checked by the database on every request; the open interface also checks membership on focus and every minute.

Deploy `supabase/functions/energy-members/index.ts` as the `energy-members` Edge Function using the accompanying configuration. The handler validates the caller through Supabase Auth and checks their active admin profile before using the server-only invitation credential. The membership approval RPC runs with the caller's identity, so a revoked administrator cannot approve membership while an invitation is being sent. Never copy function environment secrets into `config.js` or browser code. The legacy-only gateway JWT switch is off because the handler performs authoritative user validation and supports current JWT signing keys. Its unauthenticated and invalid-token responses have been checked.

**Team access** invites a named colleague, sets one of four roles, lists approved accounts and changes active status. You cannot remove your own administrator access or leave the app without an active admin. Approval and role/status changes are logged in `energy_access_audit`, readable only by administrators. Use the same exact display name as the original assignee when adding a technician who should continue historical work, or reassign those tickets to the new profile through a manager.

**Tech** records activity type, completion, explicit start/end times, vehicle, action and notes on an assigned ticket. **Manager** records customer contact, channel, follow-up, satisfaction, escalation, next action and status/manager notes. These append to the ticket history. **Ticket report** joins current ticket fields with original service-request/invoice/source fields and all activity/material history; use the browser print dialog to print or save PDF. **Lists** shows the protected original directory, all dropdown sets, the material catalogue link and automatic ticket selection. The old spreadsheet submit buttons and derived report formulas are represented by web forms and live views, not copied Office scripts.

`staff_directory` and `reference_lists` were populated from private source extracts. Those extracts and real invitation recipients must not be committed to this public repository. The database source directory has 11 people and 37 catalogue items; the public demo deliberately uses a smaller fictional roster. Listing a person is distinct from approving an account.

`database/test/energy_access.sql` runs alongside the permission/legacy tests to verify outsider denial, self-approval/promotion denial, administrator-only management and deactivation. All fixtures roll back. Email delivery still depends on the configured Supabase mail provider; check the recipient's inbox and use your organisation's SMTP configuration for wider rollout.

### Invitations on hold
Apply `database/migrations/004_invitation_hold.sql` after migration 003 and redeploy `energy-members`. Team access stores draft invitations privately without creating Auth users or granting membership. The active workbook directory seeds the pending list, skipping existing approved accounts. Unmapped workbook roles are excluded for review. Administrators review roles/inclusion, record Operations approval, then explicitly release the pending batch. Every roster edit restores the hold; the server refuses invitations while held or for unlisted/excluded entries. Sending stops on failure and preserves completed entries for safe review/retry. The hold is restored when the batch finishes. Already sent invitations cannot be recalled by placing the batch on hold; deactivate those memberships if required.

### Manual password setup while email delivery is unavailable
Active administrators can use **Team access → Approved members → Generate password-setup link** for an existing active approved account. The server resolves the exact member email through the admin-only membership RPC, generates a Supabase recovery link without sending email, and rechecks the caller and target before returning it. This action neither creates members nor releases pending invitations. Share the link only with the named recipient through a trusted private channel. Links grant account access, expire, and are displayed only in a temporary dialog; they are not stored in browser storage or application tables. Closing the dialog clears its value. Normal email-based recovery still requires a configured sender. A signed-in administrator is required; this is not a public account-recovery endpoint.

### Direct account password setting
Active administrators can use **Team access → Approved members → Set account password** for an existing active approved account. The administrator enters and confirms a unique 16–128 character password and explicitly saves it. The server resolves the target through the admin-only membership RPC, updates its password through Supabase Auth Admin, and confirms that already-approved account for sign-in. No email is sent, no member is created, and pending invitations remain held. The interface clears password fields after a request and on close; passwords are not written to app tables or browser storage. Share the password privately with its recipient. This password has no automatic expiry or enforced first-login change.


## Database tests

`database/test/run.sh` runs on every push and pull request (`.github/workflows/pages.yml`); Pages deploys only after it passes. It needs a PostgreSQL 16 server reachable through the usual `PG*` variables and runs on plain PostgreSQL through `database/test/supabase_stub.sql`, which stands in for the Supabase `auth` schema, API roles and realtime publication. Never apply the stub to a real project. The run:

1. builds the v1 database (schema plus migrations 002-004) and runs the v1 and access tests;
2. loads `fixture_v1.sql`, fictional tickets written through the v1 save function in the exact note formats the v1 front end used;
3. applies migration 005 and every later migration, then runs the v2 migration, permission and access tests;
4. proves migration 005 aborts as a whole, leaving v1 unchanged, when v1 data breaks a rule.

`database/live_check_invitation_hold.sql` needs a real administrator profile and is run by hand against the live project only.

## Ticket model v2 (migration 005)

Migration 005 replaces the single-JSON ticket with columns, links assignees by account id, moves history to `ticket_events` (changed fields only, form fields in `detail`) and materials to `ticket_materials`, keeps dropdown values in `ref_values` and the catalogue in `material_catalogue`, and publishes the ticket tables for realtime. Writes go through `create_ticket`, `update_ticket`, `add_ticket_note`, `record_technical_activity`, `record_customer_update` and `add_ticket_material`. The v1 table is kept, closed to the API, as `tickets_v1`.

**Do not apply 005 until the v2 front end is released.** The v1 front end cannot read or save v2 tickets. Cut-over order:

1. Run `database/preflight_005.sql` in the SQL Editor. Resolve every `BLOCKS MIGRATION` row, and review the rest.
2. Take a database backup.
3. Apply `005_ticket_model_v2.sql`. It runs in one transaction and aborts, changing nothing, if its reconciliation fails.
4. In the same window, change `FRONTEND: v1` to `FRONTEND: v2` in `.github/workflows/pages.yml` and push to `main`. Pages then serves the build of `web/` instead of the root files.
5. Sign in, open a ticket, save a change, and confirm it appears in a second browser without refreshing (live updates).

## Front end v2 (`web/`)

TypeScript with plain DOM, built with Vite. It talks to the v2 database functions through `src/backend/supabase.ts`; `demo.html` runs the same app on `src/backend/demo.ts`, an in-browser copy of the database rules with fictional data that never contacts Supabase. Live updates use Supabase Realtime on the tables migration 005 publishes. Sessions are kept per browser tab.

```sh
cd web
npm ci
npm run dev
npm test
npm run build
```

`npm test` covers the ticket rules, the demo backend, the rendered pages and a contract check that reads `database/` and fails if the front end calls a function with a parameter it does not have, reads a missing table or column, or lists values that differ from what migration 005 seeds. CI runs it on every push; Pages deploys only after both the database tests and these pass.

The v1 root files (`index.html`, `demo.html`, `app.js`, `lists.js`, `styles.css`, `config.js`) stay deployed until the cut-over and can be removed in a later change once v2 is live.

## Staff roles (migration 006)

Roles live in `public.staff_roles`: administrator, manager, operations officer, sales, sales executive, finance and technician. The dispatcher role is removed. Every role check reads that table, in the database functions, the invitation edge function and the front end, so adding or changing a role is one row.

- Run tickets (create, assign, close): administrator, manager, operations officer, sales, sales executive, finance (finance since migration 007).
- Update their own tickets: technician.
- Manage access: administrator.
- `invoice_eligible` marks the roles the invoicing owner may give invoice access (every role except technician).

Apply order: run `006_staff_roles.sql` in the SQL Editor, then redeploy the `energy-members` Edge Function so invitations accept the new roles. The migration maps the two queued dispatchers (Amina Yatim and Madina Savage) to sales, and stops without changing anything if any other profile or invitation holds a role it cannot map.

`rollback_005.sql` applies only before 006. CI runs the 005 rollback round trip first, then applies 006 and its tests.

## Invoicing (migration 008)

Proforma invoices, invoices and receipts live in the same app, under Invoicing in the sidebar. The section appears only for people with invoicing access.

- Access comes from groups (migration 012, Admin > Groups): each group gives none, read, or read and write per area (invoicing, sales calculator, weekly sales report), and someone in several groups gets the highest. Starting groups follow the roles: Management, Sales and business development, Finance, Operations, Technical. Ticket rights still follow the role. New staff join their role's starting group when their account is created (migration 013); a later role change does not move them.
- Owners: Abdoulie Sallah (asallah@uniquegroupe.com) and, since migration 009, Alex Sambou (asambou@unique.gm, developer). Only owners manage groups, members and approvers (read, or read and write) to staff whose role is eligible, and chooses who else approves. Owners also set the letterhead, the bank details printed per currency, and upload the stamp. Owners cannot approve documents they prepared either.
- Flow: draft, submit for approval, then an approver approves and stamps it or returns it with a reason. Nobody approves a document they prepared. An approved proforma converts to a draft invoice; payments on an approved invoice are drafted as receipts and count once an approver stamps them. The invoice is marked paid when approved receipts cover the total.
- Totals are calculated by the database (line = quantity x price; discount as an amount or a percentage; VAT on the discounted amount). Nothing is deleted: cancelling keeps the document and its number.
- Numbers: `SLI<year><nnn>` for proformas and invoices (one series, as in the workbook) and `RCT<year><nnn>` for receipts. New numbers skip any number already used.
- The stamp image is stored in the database and readable only by people with invoicing access. It is never committed here.

### Importing the workbook

`database/import/invoices_from_workbook.py` reads the invoice workbook (one sheet per document) and writes SQL that loads it: customers, documents with their lines, and the numbering counter. Imported documents keep their workbook numbers and the totals as the workbook computed them, are marked as issued, and cannot be edited; they can be copied into a new draft. Anything the reader could not interpret cleanly is listed on the document.

The output contains customer data. Write it outside this repository and never commit it (the workbook and generated files are in `.gitignore`).

    python3 -I database/import/invoices_from_workbook.py WORKBOOK.xlsx /some/private/folder/import_invoices.sql /some/private/folder/report.json

It also writes `import_invoices-part1.sql` and onwards, small enough to paste into the SQL Editor. Run them in order after migration 008. Every statement skips rows that already exist, so a part can be re-run.

Apply order: `007_finance_runs_tickets.sql`, then `008_invoicing.sql` (it stops if Abdoulie has no staff profile), then the private import parts, then `009_invoice_owners.sql`; later `010`, `011` and `012_access_groups.sql` (it stops, changing nothing, if anyone with invoice access today would have less with the starting groups).

`010_where_clauses.sql` adds a WHERE clause to the four statements Supabase refused from the app (saving invitations, the release approval, invoice settings and removing the stamp). Supabase rejects any UPDATE or DELETE without WHERE from app requests; the database tests fail if a function ever has one again. `011_add_materials.sql` lets staff who run tickets add items to the materials list.

If the import reader is corrected later, `python3 -I database/import/invoices_from_workbook.py --repair WORKBOOK.xlsx REPAIR.sql` writes SQL that fixes customer details and job titles of the imported documents in place, without touching amounts or lines. Like the import, its output holds customer data and is never committed. The front end works before 008: without it the invoicing section stays hidden.

## Sales deals (migration 014)

Sales, Deal calculator follows the "Sales Deal & Profitability Calculator" workbook. A deal holds item lines (quantity, unit cost, optional unit price, optional invoice bundle) and extra deal costs. The database works out every figure the way `web/src/deals.ts` does; both are tested against a fictional example laid out like the workbook (`web/tests/fixtures/example-deal.json`), whose expected figures come from the workbook's own column formulas.

- Unit price: the price typed, or unit cost x (1 + target markup). The workbook heads this column "at Target Margin" but its formula used the minimum; migration 016 follows the heading. Saved deals keep their figures until next saved.
- Line check: below the minimum markup is BELOW FLOOR, below the target is BELOW TARGET. Lines without a cost (installation, services) are not checked.
- Decision: ENTER SELLING PRICES, LOSS-MAKING, BELOW MINIMUM - ESCALATE, REVIEW / NEGOTIATE or PROFITABLE - WITHIN TARGET, from the margin after deal costs (profit on no-cost lines excluded, as in the workbook).
- A loss-making deal, a deal below the minimum, or one with a line below the floor needs a Management OK (owners or the Management group, never the person who prepared it). Saving a deal clears its OK.
- Make proforma creates a draft proforma with prices only. Lines sharing a bundle name become one line (for example Accessories); the deal's discount becomes the document discount; VAT applies when tax is added to the customer price. It needs invoicing write access as well.

Two places differ from the workbook on purpose: the discount applies to the whole line (the workbook took it off one unit only), and a typed unit price is always per unit (the workbook used it as a line total in one place and a unit price in another).

## Weekly sales report (migration 015)

Sales, Weekly report replaces the cash sales sheets, the Invoice Tracker and the credit sales ageing of the Weekly Sales Report workbook.

- Cash sales book: one row per sale with business line (Commodities, Nyamannari, Energy), date, customer, item, quantity and unit price. The report adds them by week (days 1 to 7, 8 to 14, 15 to 21, 22 to the end of the month) and month. A wrong row is cancelled with a reason, never deleted.
- Invoice tracker: every proforma and invoice issued in the month with its status in the tracker's words (not sent, awaiting confirmation, confirmed, awaiting payment, part paid, paid, cancelled), worked out from invoicing. Imported workbook documents keep the status the workbook tracker gave them (`workbook_status`).
- What customers owe: approved invoices not fully paid, and imported ones the tracker marks unpaid, by customer and age (1 to 30, 31 to 60, 61 to 90, over 90 days from the invoice date), per currency.
- Access: the sales_report area of the groups; the tracker and ageing also need invoice access.

`database/import/weekly_report_from_workbook.py` writes private SQL (never committed) that brings in the workbook's cash sales rows and sets the tracker status and amount paid on the imported invoices. It matches by invoice number (SLI20260101 and SLI2026101 count as the same) together with the total or sub total. A number alone is not accepted, because the two workbooks sometimes number the same job differently. Rows it cannot match are counted, not guessed.


## Contracts and debts (migration 017)

Weekly report part 2, the "Contracts and debts" tab under Sales: NAWEC O&M spare parts, monthly O&M, tenders and old debts. Each row is owed in one currency with one running paid total, as the workbook keeps them; the balance and the totals per currency are worked out. NAWEC rows carry a delivery status; monthly O&M rows carry the euro amount next to the GMD amount; old debts carry quantity, unit price and Commodities or Oil. Every change is kept with the old and new figures (sales_account_events). A wrong row is cancelled with a reason, never deleted. Access follows the sales_report area of the groups.

To bring in the existing sheets, run `python3 -I database/import/registers_from_workbook.py WORKBOOK.xlsx OUTPUT.sql` with OUTPUT outside the repository, then run OUTPUT once in the SQL Editor after migration 017. Re-running it skips rows already imported.

## Stock (migration 018)

The Stock area holds stock in several stores, with an ID on every unit (panels, inverters, batteries: like a serial) and one ID per batch for bulk products (cable, lugs, rice). IDs look like UG000123; write them on the items. Tabs: Stock levels (per product and store, with reorder levels), Stock IDs (where each ID is and what happened to it), Stores and products. Every item on the materials list is a product, and new materials become products automatically.

Stock leaves once per ID:
- the store admin: issue to a ticket, other issue (with a reason), move between stores, count;
- a ticket: "Use items from stock" with the IDs;
- an approved invoice: lines whose ID column holds stock IDs ("Add by stock ID" in the editor). IDs already used on a ticket are marked billed, not taken again. An ID with nothing left does not block approval; it is listed under "Needs checking";
- a cash sale recorded with stock IDs.
Cancelling an approved invoice or a cash sale puts its stock back. Automatic moves take from the main store first, then wherever the ID is. Access is the "stock" area of the groups; the new group "Stores and logistics" has write access. Each store can carry the person in charge, their email and phone, its location and opening hours (migration 019).
