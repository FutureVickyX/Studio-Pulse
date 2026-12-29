# Studio Pulse — Supabase backend (Phases 2A, 2B, 3A, 3B, 4A and 4B)

Phase 2A adds team identity, a workspace-scoped Postgres schema protected by Row Level Security,
and reliable upload of the intervals the desktop tracker records locally. The tracker, idle
detection and startup behaviour from Phase 1 are unchanged: everything still works offline, and
the local SQLite database stays the source of truth until the server confirms an upload.

Phase 2B adds the team workspace (`apps/web`, see [workspace.md](workspace.md)) on the same
schema: project leads, dates and statuses, task checklists and comments, shared notes that members
edit, version-based conflict detection, and attribution of synced time to projects and tasks. It
is one additive migration. Nothing from Phase 2A was replaced, and no access to data that was
protected before was widened.

Phase 3A adds one read-only reporting function for the workspace's Analytics page and project
Insights (migration 10, [§5](#analytics-phase-3a-migration-10)). It runs as the caller under RLS;
nothing else changes.

Phase 4A adds project operations (migration 15, [§5](#project-operations-phase-4a-migration-15)):
milestones, deliverables, resource links, a project activity feed and optional client reports with
expiring, revocable share links. It is additive; the desktop's tables and roles are untouched.
See [project-operations.md](project-operations.md).

Phase 4B adds integrations (migration 17, [§5](#integrations-phase-4b-migration-17)): webhooks, Slack,
Google Calendar and Figma. It is additive too. See [integrations.md](integrations.md).

## 1. Set up a project

1. Create a **new, dedicated** Supabase project for development (free tier is fine).
2. **Authentication › Sign In / Providers › Email**: keep *Email* enabled and **turn on
   *Confirm email* for any project real people use**. An invitation belongs to an email address.
   Without confirmation, someone could register an address they don't own and join with an
   invitation made for it. New accounts then click the emailed link before their first
   sign-in. In the Auth password settings, also set the **minimum password length** to 8, turn on
   **secure password change** (a stolen session then can't change the password by itself) and, where
   your plan offers it, **leaked password protection** (it refuses passwords found in known
   breaches). The security advisor reports the last one while it is off.
3. Copy `supabase/.env.example` to `supabase/.env.local` (gitignored) and fill in:

| Variable | Where | Used by |
| --- | --- | --- |
| `SUPABASE_URL` | Project Settings › API › Project URL | desktop build, scripts |
| `SUPABASE_PUBLISHABLE_KEY` | Project Settings › API › Publishable key (or legacy `anon`) | desktop build, scripts |
| `SUPABASE_SECRET_KEY` | Project Settings › API › Secret key (or legacy `service_role`) | **local admin scripts only** |
| `SUPABASE_DB_URL` | Project Settings › Database › Connection string › *Session pooler* | migration script only |

Only the first two are needed to build the app. `npm run supabase:verify` also needs the secret
key, and `npm run supabase:migrate` the database URL. Without them on disk, apply the migrations
another way (§2) and run the same checks with users you provision yourself (§3).

The secret key and database URL **never** go into the desktop app, the frontend, the repository
or logs.
- `build.rs` refuses to compile if the configured key is a secret or service-role key.
- `npm run check:secrets` scans the built bundle and sources for leaked secrets.

## 2. Apply the migrations

Migrations live in `supabase/migrations/` and run in filename order:

| File | Contents |
| --- | --- |
| `20261017090000_identity_and_workspaces.sql` | `profiles` (created by a trigger on `auth.users`), `workspaces`, `workspace_members`, `workspace_invitations`, the authorization helpers and the privileged RPCs |
| `20261017090100_projects_tasks_notes.sql` | `projects`, `tasks`, `notes` (ready for Phase 2B) |
| `20261017090200_time_entries.sql` | `time_entries` and the idempotent `sync_time_entries` RPC |
| `20261017090300_membership_hardening.sql` | Fixes found by the RLS suite. Removal revokes the member's pending invitations. Membership changes lock the workspace row and refuse to demote or remove the last owner. Trigger functions are not executable by clients |
| `20261017090400_advisor_hardening.sql` | Fixes from Supabase's database advisors. The four RLS helpers move to a `private` schema that the API does not expose. Policies evaluate `auth.uid()` once per statement. Every foreign key gets a covering index. No behaviour changes |
| `20261017090500_owner_succession.sql` | Deleting the last owner's account no longer leaves an unmanageable workspace: the longest-standing active admin (else member) becomes owner |
| `20261017090600_text_bounds.sql` | Names, titles and uploaded application names are stored trimmed, so their length limits bound the stored value; invitation emails are capped at 320 characters |
| `20261024090000_workspace_collaboration.sql` | Phase 2B. Project statuses (planning, on hold, completed), lead, start and due dates; `version` on projects and tasks; `task_subtasks` and `task_comments`; shared notes editable by members (sharing, project, pin and archive stay owner-only); `archived_at` on notes; time attribution (`set_time_entry_attribution`); deletion guards that keep history; client-supplied ids for idempotent creates; the shared tables join `supabase_realtime` |
| `20261029090000_collaboration_fixes.sql` | Phase 2B review fixes. A project's lead and a task's assignee are validated when they change, so a project or task that still names a former member stays editable by those allowed to edit it. Moving a task to another project moves its tracked time with it (refused into an archived project) |
| `20261112090000_analytics.sql` | Phase 3A. The read-only `analytics_time_summary` RPC: time totals by day, week or month, member, project, task and application, added up on the server. `SECURITY INVOKER`, so RLS decides whose time counts. No table, policy, index or grant on data changes |
| `20261112120000_automation_foundation.sql` | Phase 3B. Recipient-private notifications/preferences, administrator workspace switches, private jobs/leases/attempts, task event triggers and service-only worker operations |
| `20261112120100_automation_scheduling.sql` | Phase 3B. Calendar planner, quiet hours, date-only deadlines, digest occurrences, comment activity and notification Realtime |
| `20261112120200_automation_scheduler_extensions.sql` | Phase 3B. Enables available hosting extensions (`pg_cron`, `pg_net`) and restricts HTTP queue access; creates no schedule or credential |
| `20261204090000_project_operations.sql` | Phase 4A. `project_milestones`, `project_deliverables` (with `project_deliverable_items` checklists), task links for both, `project_resources` (http(s) links only), the trigger-written `project_activity` feed, immutable `project_reports` snapshots and `project_report_links` (sha256 of the token only). Archived projects become read-only for these; the project delete guard counts them. RPCs: `reorder_project_milestones`, `preview_project_report`, `publish_project_report`, `create_project_report_link`, `revoke_project_report_link`, and `read_shared_project_report`, the one function `anon` may execute |
| `20261119090000_automation_hardening.sql` | Phase 3C integration fixes. Preferences stored canonically (integer settings as integers, tz-database zone spelling) and read defensively; the planner isolates each membership, so one unusable schedule cannot stop planning for every workspace; a reminder hour inside quiet hours is planned when quiet hours end; a time-zone change retires pending calendar jobs from the old zone; claiming tolerates a requeued job; administrator outcomes no longer reveal members' private preferences. Redefines functions only: no table, policy or grant changes |
| `20261222190000_live_activity.sql` | What each device is recording right now: `live_activity` (read under the same rule as time entries, for 90 seconds after its last write) and `set_live_activity`, its only way in. Joins `supabase_realtime` |
| `20261226090000_integrations.sql` | Phase 4B. Connections, webhooks, Slack channels and links, calendar choices and Figma file details, each under RLS; encrypted tokens, OAuth states, the event outbox and its deliveries in `private`; event triggers on projects, tasks and the activity feed; service-only functions for the two Edge functions |
| `20261228150000_invitation_codes.sql` | 6-digit invitation codes, entered with `enter_invitation_code` and answered by `join_workspace`. Apply it **before** the web app and the desktop version that use it: older ones can't enter the new codes |

Phase 3B hosting is a separate explicit step: [automation.md](automation.md). The client needs
no new key. The Edge worker uses its built-in server credential; cron uses a limited key generated
inside Vault. Applying migrations alone does not install the scheduler.

```bash
npm run supabase:migrate:status
```
```bash
npm run supabase:migrate
```

The runner applies each pending file in its own transaction. It records versions in
`supabase_migrations.schema_migrations`, the same table the Supabase CLI uses, so
`supabase db push` stays compatible. It prints file names only, never the connection string.

Other tools (the dashboard's SQL editor, the Supabase MCP `apply_migration`) record their own
timestamp as the version. After applying a file that way, record the file's version instead, so
that the runner and `supabase db push` see it as applied:

```sql
update supabase_migrations.schema_migrations set version = '20261017090400'
where name = 'advisor_hardening';
```

## 3. Verify against the real project

```bash
npm run supabase:verify
```

The script creates three throwaway confirmed users with the secret key, locally. It then acts
**only** as those users, through the publishable key and their own sessions, and checks that:

- sign-in works, and anonymous access is denied;
- workspace isolation holds;
- nobody can escalate their own role;
- invitations work;
- time-entry privacy is enforced;
- sync is idempotent, with no duplicates after a retry;
- invalid entries are rejected individually.

It deletes everything it created, even when a check fails.

`--keep-user` keeps one dedicated live-test user and workspace for the Rust live test
(`cargo test --test supabase_live -- --ignored`). Its credentials are written to the gitignored
`supabase/.live-test.local`; delete them later with `--delete-live-user`. If the database
certificate doesn't verify against the system CAs, set `SUPABASE_DB_SSL_CA` to Supabase's CA
certificate (Database settings). `--ssl-no-verify` is an explicit, warned opt-in. Details are in
[scripts/supabase/README.md](../scripts/supabase/README.md). Each check prints PASS or FAIL, and
any failure gives a non-zero exit code.

### Without the secret key on disk

`verify.mjs` exports `runChecks`, which takes a `provision(email, displayName)` function. An
operator can create confirmed users some other way (for example with SQL in the dashboard,
inserting `auth.users` and `auth.identities` rows with an argon2id or bcrypt password hash), hand
them to `runChecks`, and delete them afterwards. The checks themselves are the same: they act only
through the publishable key, as those users.

### Results on the dev project (`studio-pulse-dev`, 18–19 October 2026)

- `runChecks`, with three users provisioned by SQL: **35 of 35 PASS** (auth, workspaces,
  invitations, roles, sync, isolation, privacy, anon, removal).
- `cargo test --test supabase_live -- --ignored`: **2 of 2 pass**. One is the HTTP contract. The
  other is the full desktop pipeline (SQLite outbox, account manager, sync engine): claim,
  upload, a lost-response retry without duplicates, session restore from the stored refresh token,
  open intervals never uploaded, and sign-out stopping uploads.
- `cargo test --test cloud_credentials -- --ignored` (real Credential Manager): **pass**.
- Supabase security advisor: only lint 0029 for the eight RPCs in §5, which are the intended API.
  Performance advisor: only "unused index", as expected on an empty database.

### Results after the Phase 2B migration (24 October 2026)

- Migration 8 applied with the same contents as the file (only its header comment was corrected
  afterwards).
- `runChecks`, with three users provisioned by SQL: **35 of 35 PASS**. The notes check now also
  asserts that members edit shared notes, that only the owner changes sharing, and that a stale
  version saves nothing.
- `tests/live/workspace.live.test.ts`, the workspace's own data layer as three real users through
  the publishable key: **7 of 7 pass**. It covers membership listing, projects, tasks with
  idempotent creates, checklists and comments, notes, time attribution, and realtime: teammates
  received workspace changes, and a private note was never delivered to anyone but its owner. See
  [tests/live/README.md](../tests/live/README.md).
- Security advisor: still only lint 0029 for the same eight RPCs (`set_time_entry_attribution` is
  `SECURITY INVOKER`, so it isn't flagged). Performance advisor: only "unused index".

### Results after the review fixes (migration 9, 29 October – 3 November 2026)

- Migration 9 applied with exactly the file's contents (checksums match), recorded as
  `20261029090000`. The PGlite suite covers it (`collaboration.test.ts` › "former members and
  moved tasks", and the reassignment test in `tasks.test.ts`).
- `runChecks`, with three users provisioned by SQL: **35 of 35 PASS**.
- `tests/live/workspace.live.test.ts`, with the web data layer's paged list reads: **7 of 7 pass**,
  including realtime (teammates receive workspace changes, nobody receives another user's private
  note).
- Security advisor: still only lint 0029 for the same eight RPCs, plus "leaked password protection
  disabled", an Auth setting to turn on in the dashboard (§1). `tasks_move_time` is
  `SECURITY DEFINER` but not executable by clients, so it isn't flagged. Performance advisor: only
  "unused index".
- Every throwaway user, workspace and row was deleted afterwards; the project was left empty.

### Results after the live-activity migration (23 December 2026)

- `20261222190000_live_activity.sql` applied with exactly the file's contents (a checksum of the
  text was checked before anything ran) and recorded under that version. It is frozen now.
- Rolled-back check with three throwaway users: a member reads their own row; the owner reads it only
  under 'admins' visibility; members don't read the owner's; outsiders and `anon` read nothing and
  can't write; nobody writes the table directly; a row is gone 91 seconds after its last write.
- `live_activity` is in the Realtime publication and `time_entries` isn't. Delivery to open pages has
  not been tested against the hosted project.
- Security advisor: `set_live_activity` joins the RPCs listed under lint 0029, as intended.

## 4. Build the desktop app against the project

The desktop app needs only the two public values, and the address of the website, where signing in
happens ([workspace.md §3.3](workspace.md#33-link-the-desktop-app-to-it)), embedded at build time:

```powershell
$env:STUDIO_PULSE_SUPABASE_URL = "https://<project-ref>.supabase.co"
```
```powershell
$env:STUDIO_PULSE_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_…"
```
```powershell
$env:STUDIO_PULSE_WORKSPACE_URL = "https://workspace.example.com"
```
```bash
npm run build
```

Without them the app still builds and tracks normally. **Settings › Profile** then says signing in
isn't available in this build. Debug builds also read the variables at runtime.

## 5. Security model

- **Row Level Security on every table.** Clients send the publishable key plus the user's JWT,
  so every query is evaluated as `authenticated` for that user. `anon` has no table privileges at
  all, and may execute exactly one function: `read_shared_project_report(token)` (Phase 4A, below).
- **Least privilege.** Grants start from nothing: `select`/`delete` where a policy allows it,
  and column-level `insert`/`update` grants. A client cannot set `completed_at`, `version`,
  `owner_id` on update, `time_entry_visibility`, `token_hash`, and so on.
- **Membership is never client-written.** `workspace_members` and `workspace_invitations` have no
  insert, update or delete policies. Changes go through `SECURITY DEFINER` functions that check
  the caller's role first. Supabase's security advisor flags them (lint 0029, "callable by
  signed-in users"); that is intended, because they are the API:

| Function | Who |
| --- | --- |
| `create_workspace(name)` | any signed-in user (becomes owner) |
| `create_invitation(ws, email, role)` | owner (admin/member) or admin (member). Returns a 6-digit code once; only a hash is stored. Replaces the invitation still waiting for that address in this workspace. At most five can wait for one address from one account (`54000`) |
| `enter_invitation_code(code)` | the invitee. Saves the code on the invitations waiting for the caller's own **confirmed** address (read from the account, not from the token) and counts a try on each; after ten they stop working and a new invitation is needed. It answers nothing: whether the code was right can't be learned from a request that could still undo the count |
| `join_workspace()` | the invitee, in a request of its own afterwards. The workspace the saved code leads to, or `null`. It ignores a code saved in the same transaction. A code that fits two waiting invitations joins neither |
| `accept_invitation(token)` | the invitee, for the 64-character codes made before the 6-digit ones. It refuses anything else, so a 6-digit code can't be guessed there uncounted. The token must match, be unexpired, unrevoked and unused, **and** be addressed to the caller's confirmed address |
| `revoke_invitation(id)` | owner/admin |
| `set_member_role(ws, user, role)` | owner, never for themselves |
| `remove_member(ws, user)` | owner (anyone but the last owner), admin (members), anyone (leave, unless last owner) |
| `set_time_entry_visibility(ws, v)` | owner |
| `my_workspaces()` | the caller's active memberships |
| `automation_outcomes(ws)` | owner/admin. Phase 3B job metadata without recipients, titles, payloads or private timing ([automation.md](automation.md)) |

- **RLS helpers are not API.** `is_workspace_member`, `has_workspace_role`, `is_active_member` and
  `shares_workspace_with` live in a `private` schema. Policies call them, but PostgREST serves only
  `public`, so they have no `/rest/v1/rpc` endpoint. `authenticated` may execute them; `anon` has
  no access to the schema.
- **Same-workspace integrity is structural.** Composite foreign keys `(project_id, workspace_id)`
  and `(task_id, workspace_id)` make a cross-workspace reference impossible. Triggers forbid
  changing `workspace_id`, or a note's owner, after insert.
- **Projects and tasks (Phase 2B).** Members read both. Owners and admins create projects. A
  project's lead may edit it, but only owners and admins change the lead. A new lead, like a new
  assignee, must be an active member; the check runs when the lead or assignee changes
  (migration 9), so a project or task that still names a former member stays editable. Members create tasks as themselves and assign only active members. The creator, the
  assignee or an owner/admin edits a task, and anyone who may edit a task edits its checklist.
  Members comment as themselves; authors edit their own comments; authors and owners/admins
  delete them.
- **Versions.** Every update to a project, task or note bumps `version`. Clients save with
  `version = <the version they showed>` and treat zero updated rows as a conflict, so nothing is
  overwritten.
- **Notes.** `private` notes are visible to their owner only. `workspace` (shared) notes are
  visible to members, and members may edit their title and text. Only the owner changes a note's
  sharing, project, pin or archive state (a trigger refuses it with `42501`), so a teammate can't
  hide a shared note from the team.
- **History is kept.** A project with tasks, notes or tracked time can't be deleted, and nor can a
  task with tracked time (`23503`, "archive it instead"). Deleting a whole workspace still
  cascades.
- **Idempotent creates.** Clients may supply the id of a new project, task, note, checklist item
  or comment. A create retried after a lost response then fails with `23505` instead of
  creating a duplicate, and the client reads back the row that landed.
- **Time entries are private by default.** Only the member who recorded them can read them. An
  owner may set the workspace's visibility to `admins`, which lets owners and admins read
  members' entries. Everything measured is immutable. Since Phase 2B, the owner of an entry may
  update only `project_id` and `task_id` (attribution), directly or with
  `set_time_entry_attribution(entry_ids, project, task)`. That function is `SECURITY INVOKER`
  and updates at most 1,000 of the caller's own entries per call. A trigger sets the project from
  the task and refuses new time on archived projects and tasks. When a task moves to another
  project, a `SECURITY DEFINER` trigger moves every entry attributed to it along (migration 9),
  so time always counts on the task's project. Members can delete their own entries.
- **Tokens stay out of the webview.** Signing in happens on the website, which hands the app a session of
  its own ([architecture.md §7](architecture.md)). The app's Rust side takes it. The refresh token is stored
  in **Windows Credential Manager** (`Studio Pulse/supabase/<project-ref>`); the access token stays
  in memory. The UI only receives status snapshots.

### Analytics (Phase 3A, migration 10)

`analytics_time_summary(ws, to, time_zone, from, bucket, user_ids, project_id, unattributed,
application_id)` returns one `total` row, then `period`, `member`, `project`, `task` and
`application` rows. It reads `time_entries` as the caller (`SECURITY INVOKER`, no
`SECURITY DEFINER`), so it can never show more than a plain `select` would:

- Members count only their own time. Owners and admins count teammates' time (former members'
  too) only while the workspace's visibility is `admins`; `teammates_visible` on the total row
  says which applies. Asking for other people's ids without that visibility gives a zero total.
- The caller must be an active member (`P0002` "workspace not found" otherwise, also for removed
  members); without a signed-in user it raises `28000`; `anon` cannot execute it.
- Days are local calendar days in the IANA zone given (POSIX strings and abbreviations are
  refused). The zone comes with each request and is never stored. Days run from 1 January 2020
  to 31 December 2099. A report covers at most 366 days, or with a project 366 days by day, 1,100
  by week and 3,660 by month, and at most 500 people. Without a first day, it starts on the local
  day of the first entry in scope. Refused arguments raise `22023` with a plain sentence.
- Overlapping entries (several devices, idle under active) are counted once, and filters apply
  afterwards; `overlap_ms` on the total row is the duplicate time left out. The rules are in
  `docs/analytics.md`.
- Until it is applied, the web app's Analytics page says the database needs migration 10 (§10).

### Project operations (Phase 4A, migration 15)

Rules in full: [project-operations.md](project-operations.md). The security-relevant points:

- **Same conventions.** Every table has RLS, `(x_id, workspace_id)` composite foreign keys,
  column-level `insert`/`update` grants (`completed_at`, `delivered_at`, `version`, `created_by` on
  update, `token_hash`… are not client-writable), `version` bumps, trimmed bounded text and a
  covering index per foreign key. Helpers `private.can_edit_project`, `can_edit_milestone` and
  `can_edit_deliverable` are `SECURITY DEFINER` in `private`; trigger functions are not executable
  by clients.
- **Who writes.** Project editors (owners, admins, the project's lead) plan milestones and
  deliverables. A deliverable's responsible member updates it, its checklist and task links, but a
  trigger refuses reassigning, moving or archiving it (`42501`). Any member adds resource links;
  the creator or an editor changes or deletes them. `project_activity`, `project_reports` and
  `project_report_links` have no client write grants at all: triggers and these functions write
  them.
- **Archived projects** refuse writes to their milestones, deliverables, links, checklists and
  resources (`22023`), including deleting link rows, and refuse moving, un-projecting or deleting a
  task that is linked to them (`tasks_guard_archived_links`); deleting the project's workspace
  still cascades.
- **Archived milestones and deliverables** are read-only until an editor restores them (`22023`),
  including their task links and checklist items.
- **`SECURITY DEFINER` functions** (all with `search_path = ''`, each checking the caller first):

| Function | Who |
| --- | --- |
| `reorder_project_milestones(project, ids)` | project editors. `ids` must be exactly the active milestones (`40001` otherwise) |
| `preview_project_report(project, options)` | project editors. Returns the snapshot publishing would store |
| `publish_project_report(project, options, expected, report_id)` | project editors. Stores the rebuilt snapshot only if it equals `expected` (`40001`). `report_id` is chosen by the client per approved preview: a repeat by the same editor returns that report without publishing it again; an id already used otherwise is refused (`22023`) |
| `create_project_report_link(report, expires_at)` | project editors. Expiry more than 5 minutes and at most 90 days ahead (up to 91 days is accepted and clamped to 90, for client clock skew); at most 10 active links (`54000`), counted under a row lock on the report. Returns the token once; stores its SHA-256 |
| `revoke_project_report_link(link)` | project editors. Idempotent |
| `read_shared_project_report(token)` | **`anon` and `authenticated`**. Returns `{report, publishedAt, expiresAt}` for a live link, else `null` (unknown, malformed, expired and revoked look the same); counts the view (the count saturates at the `integer` maximum) |

- **The `anon` exception is deliberate and tested.** `anon` still has no table privileges and no
  other function (`tests/integration/supabase/anon.test.ts`, `privileges.test.ts`). The function
  reads no table on the caller's behalf beyond the one matching link and its report.
- **Realtime.** The new tables join `supabase_realtime`, except `project_report_links`, so token
  hashes are never broadcast.

### Integrations (Phase 4B, migration 17)

How it works and is set up: [integrations.md](integrations.md). The security-relevant points:

- **Secrets are out of reach.** Tokens, OAuth states, signing secrets, events and deliveries are in
  `private`, without a grant for `anon` or `authenticated`. The first three are also encrypted with a
  key the database doesn't have (OAuth states are hashed).
- **Who reads and writes** the public tables:

| Table | Select | Write |
| --- | --- | --- |
| `integration_connections` | Slack: members. Google and Figma: that member | nobody directly |
| `webhook_endpoints` | owners/admins | owners/admins change and delete; only the Edge function creates, with the secret |
| `slack_routes` | owners/admins | owners/admins |
| `slack_links` | that member | that member changes `kinds` and deletes; only the Edge function creates, after Slack proved the account |
| `calendar_sync_settings` | that member | that member |
| `figma_files` | members | nobody directly |

- **Two functions for members:** `integration_delivery_history` and `resend_webhook_delivery`, both for
  owners and admins.
- **The rest are for `service_role` only.** The Edge function passes the member it verified, and the
  function checks that member's role again.
- **Triggers can't stop a save.** Recording an event catches its own errors. It can wait for a role
  change or a removal in the same workspace, for at most half a second; the event is then left out,
  with a warning in the log.
- None of these tables join `supabase_realtime`.

### Signing the team workspace in from the desktop app (`workspace-session`)

The desktop shows the team workspace signed in as its own account
([workspace.md §4](workspace.md#4-security-model)) without sharing its tokens. It asks the
`workspace-session` Edge function (`server/session/`), which answers with the hash of a one-time sign-in
link that is never e-mailed. The page exchanges that for a session of its own.

- The pass is always for the account asking. Nothing in the request can name another one.
- Auth is asked about the session each time, so one that was signed out gets nothing, even before its
  token expires. Only a session that began with the password gets a pass: a pass can't make more.
- The function answers no website (no CORS headers), and nothing logs or stores a pass.
- Deploy it with entrypoint `index.ts` and `verify_jwt: true`. Build it with
  `node scripts/build-automation-worker.mjs --connector`. It uses the server's own key, like the other
  functions, and needs no secrets of its own.

Without the function the app says it couldn't open the workspace. Everything else keeps working.

## 6. Sync semantics

| Rule | How |
| --- | --- |
| Local writes never wait for the network | The tracker writes SQLite exactly as in Phase 1. Closed intervals are the outbox (`sync_status = 'pending'`). |
| Only the owner's data is uploaded | While signed in, new intervals are stamped with the account's user id. Intervals recorded while signed out have no owner; the first pass that can upload (signed in, workspace chosen) gives them to its account and uploads them. Another account's intervals are never uploaded. |
| Never marked synced without confirmation | `sync_time_entries` returns a result per entry. Only `synced` results are marked locally. |
| No duplicates after retries | The primary key is the tracker's stable UUIDv7. Re-sending an entry the server already has (e.g. after a lost response) returns `synced` / `already present`. |
| Partial failures | Invalid entries come back `rejected`. They are kept locally (`sync_status = 'failed'`) and never retried automatically; valid siblings still sync. |
| Offline / server errors | The whole batch stays pending, and retries back off exponentially from 5 s to 15 min with ±20 % jitter. |
| One job at a time | A single sync thread, so batches never overlap. |
| Expired session | Entries stay pending, the status shows "sign in again", and nothing is deleted. |
| Started offline | The saved session restores as signed in. Memberships load on the first sync pass that reaches Supabase, without needing Refresh. |
| Workspace changed during an upload | Every request re-reads the selection first. Choosing another workspace, choosing none or signing out stops the pass; the next pass uses the new selection. Only a batch already in flight (at most 100 intervals) can still land in the previous workspace. |
| History deleted during an upload | Once the server confirms a batch, intervals deleted on this device meanwhile are deleted from Supabase too (best effort; a failure is logged). |
| Signing out | The saved sign-in, the sync workspace and the account stamp are cleared first. If one of them can't be, you stay signed in and the error is shown; the app never looks signed out while the saved sign-in survives. |
| Removed from the workspace | The upload is refused (`42501`). Entries stay pending until another workspace is chosen. |

### Live activity

`live_activity` has one row per device: the interval being recorded now, or nothing. It is written only
by `set_live_activity(workspace, device, interval, uploaded)`, which acts for the signed-in user alone.

| Rule | How |
| --- | --- |
| Shown at once | The desktop sends a row about a quarter of a second after the application changes, once the interval that ended is uploaded. |
| Every second | The row says when the interval began, and each screen counts from there. Nothing is sent per second. |
| Gone when the computer is | The desktop repeats the row every 30 seconds. The read policy hides a row 90 seconds after its last write. Pausing, signing out and quitting empty it. |
| Same readers as time entries | Yourself, plus owners and admins under 'admins' visibility. Only an interval that was started while signed in to the same account is sent. |
| New time without a feed of it | `time_entries` stays out of Realtime. `uploaded_at` on this row changes when time was uploaded, and open pages then read what is new. |
| Never in the way of uploads | A failed live call is dropped, not queued. A refusal (no access, or the migration isn't applied) pauses it for 10 minutes. |

## 7. Time zones

Every instant is stored as a UTC `timestamptz` remotely and as UTC epoch milliseconds locally. A
time entry's duration is `ended_at − started_at`, and the database enforces
`active_ms + idle_ms = duration`. Days, weeks and labels are computed in the viewer's local time
zone at display time, using `@studio-pulse/time-engine`, which is DST-safe. Analytics (§5,
migration 10) groups time into days in the IANA zone each request names, which the web app takes
from the viewer's reporting time zone and the server does not store. Since Phase 3B the automation
planner and the daily/weekly summaries also group by local day, in the zone stored in each
member's `notification_preferences.config` ([automation.md](automation.md)). The planner uses
Postgres's time zone data; the summary worker uses the Edge runtime's, which can disagree with
Postgres for zones whose rules changed recently ([analytics.md](analytics.md) lists known cases).

## 8. What is uploaded

Each closed interval uploads these fields:
- `id`, `device_id`
- application id and name
- `kind`
- start and end
- active and idle milliseconds
- end reason
- local revision and recorded-at time
- workspace id and user id (both assigned by the server, from the session)

The interval that is open sends its `id`, application id and name, `kind` and start, with the device,
to `live_activity` (§6). The next one replaces it.

Never uploaded: window titles, executable paths, keystrokes, screenshots, clipboard, file names or
contents. This is the Phase 1 privacy boundary, unchanged.

The tracker never uploads `project_id` or `task_id`. They stay empty until the entry's owner
attributes it in the team workspace. Nothing assigns them automatically.

## 9. Behaviour worth knowing

These are asserted by `tests/integration/supabase`:

- **Removing a member revokes their pending invitations** in that workspace, and so does
  leaving. Re-invite after removing, not before.
- **Accepting an invitation while already a member keeps your current role.** Use
  `set_member_role` to promote someone.
- **A 6-digit code is worth nothing on its own.** Another account can't use it or use up its
  tries: only the invited address can. Unknown, expired, cancelled and used codes all answer the
  same.
- **A removed member keeps their own time entries** in that workspace and can still read or
  delete them, but cannot add new ones.
- **A removed assignee or lead stays named until someone changes it.** Since migration 9 the
  task or project stays editable by those allowed to edit it; a new assignee or lead must be an
  active member. (Before migration 9, any edit of such a task or project failed until the
  assignee or lead was changed.)
- **Deleting an account keeps every workspace managed.** Deleting a user in Authentication ›
  Users cascades to their memberships. If they were a workspace's last active owner, the
  longest-standing active admin becomes owner, or else the longest-standing active member. Removed
  members are never promoted. A workspace left with no active members keeps its rows.
- **Names and titles are stored without leading or trailing spaces.** Display names, workspace
  and project names, task titles and uploaded application names are trimmed on write.
- **Invitations stay valid after their inviter is removed or demoted.** Authority is checked when
  an invitation is created, not when it is accepted. Before removing an admin, owners can check
  the invitation list (`invited_by`) and revoke what they no longer want.
- **Webhooks and Slack channels stay too**, because they belong to the workspace. Settings ›
  Integrations shows who added each webhook and whether that person has left or isn't an admin any
  more. Check them when you remove an admin: a webhook's address may be theirs.
- **`workspace_invitations` has column-level SELECT without `token_hash`.** List the columns
  explicitly; `select=*` is refused.
- **A retry can name a different workspace from the original upload.** That happens if the sync
  workspace is switched after a lost response. The entry stays where it was first uploaded and
  is reported `synced` (`already present`). Nothing is duplicated or moved.

Phase 2B (`tests/integration/supabase/collaboration.test.ts` and the updated suites):

- **Choosing a task decides the project.** Attributing an entry to a task sets its project to
  the task's project, whatever the client sent. Moving the task later moves its entries too; a
  move into an archived project is refused (`22023`).
- **Archived projects and tasks keep their time but take no new time.** Restore one to attribute
  more.
- **Attribution only ever touches your own entries in the target's workspace.** That holds even for
  an owner who can read members' entries. Other ids are ignored, and the function returns how
  many rows changed. A project or task you can't see is reported as not found (`P0002`).
- **A removed member can no longer attribute.** They keep reading and deleting their own
  entries, as before. They lose task threads too, including their own comments.
- **Comments record `edited_at`** when their text changes.

## 10. Troubleshooting

| Symptom | Cause |
| --- | --- |
| "Signing in isn't available in this build" | Build without `STUDIO_PULSE_SUPABASE_URL` / `…_PUBLISHABLE_KEY` or `STUDIO_PULSE_WORKSPACE_URL`, or the key was rejected (the app's log says why) |
| "Confirm your email address first: open the link in the email we sent you." on the website | The project requires email confirmation |
| "That code isn't valid" with the right code | Signed in with another address than the invited one, or the invitation expired, was cancelled or had ten tries. Sign in with the invited address, or make a new invitation |
| "You're offline" or "The server isn't accepting uploads" on the Profile page | Offline or project paused; retries continue automatically |
| "Couldn't finish signing out" | Windows Credential Manager or the local database refused a change. You are still signed in; try again |
| Entries marked rejected | The server judged the entry invalid. It is kept locally with the reason (`sync_error`); Settings › Profile says how many |
| "This project has tasks, notes or tracked time; archive it instead" | Deleting a project with work attached is refused, to keep history. Archive it |
| "Archived projects take no new time" | Restore the project (or task) before attributing time to it |
| "Only the note's owner can change its sharing, project, pin or archive state" | Ask the owner to change it |
| "Analytics needs the latest database update…" | Migration 10 isn't applied (`PGRST202`, function not found). Apply it (§2) |
| "Notifications need the latest database migrations…" | The Phase 3B automation migrations aren't applied (`PGRST205`/`PGRST202`). Apply them (§2), then deploy the scheduler ([automation.md](automation.md)) |
| "This report took too long. Choose a shorter range or add a filter." | The statement timed out (`57014`). Owner and admin reports over long ranges are the slowest, because RLS checks every row |
