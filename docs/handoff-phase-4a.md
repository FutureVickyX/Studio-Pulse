# Phase 4A: project delivery, studio operations and client reporting

Branch `feat/phase-4a-project-operations`, based on `main` at `411c622`. Date: 4 December 2026.
Implemented by Claude Code; this document is the handoff to Codex.

Phase 4B (external integrations) has **not** been started.

## 1. Summary

- **Database:** one additive migration (15), `supabase/migrations/20261204090000_project_operations.sql`.
  - Adds milestones, deliverables (with checklists), task links for both, resource links, a
    trigger-written activity feed, immutable client report snapshots and share links.
  - Nothing existing is replaced or relaxed, and the desktop's tables and roles are untouched.
- **Web:** the project page gets eight tabs, each with its own address:
  - overview, tasks, milestones, resources, deliverables, time and analytics, activity, client reports.
- **Client reports:** composed and previewed in the database, then approved and published as
  immutable snapshots.
  - Exported as JSON, Markdown or print/PDF.
  - Optionally shared through expiring, revocable links read by a session-less page.
- **Share links are shipped** because every property the brief requires is enforced in the database
  and covered by tests (§6). Their remaining limits are listed in §9.
- **Not applied anywhere hosted.** Migration 15 is not applied to `studio-pulse-dev`, and the web
  app is not deployed. Both wait for the user's go-ahead (§10).

The plan written before any code changed is [phase-4a-plan.md](phase-4a-plan.md).

## 2. Changed files

| Area | Files |
| --- | --- |
| Migration | `supabase/migrations/20261204090000_project_operations.sql` (new) |
| Typed client | `packages/database/src/types.ts` (tables, enums, RPCs, `ProjectActivityKind`), `schema.ts` (catalogue cross-checked against the migrations), `index.ts` |
| Web data layer | `apps/web/src/lib/projectModel.ts` (new, pure rules), `projectOps.ts` (new, Supabase calls), `app/projectData.ts` (new, query hooks), `app/workspace.tsx` (keys, `refreshTable`, `RefreshScope`), `lib/realtime.ts` (eight more tables, `deletedRowId`), `lib/store.ts` (`holdsRow` looks one level into cached objects), `lib/api.ts` (exports helpers), `lib/errors.ts` (`40001` → conflict), `lib/download.ts` (Markdown), `lib/format.ts` (long dates), `lib/supabase.ts` (`setUpPublicClient`) |
| Web routing and shell | `lib/router.ts` (`PROJECT_TABS`, tab segment, `pageKey`, `useShareLink`), `app/Shell.tsx` (scroll kept across tabs), `app/App.tsx` (share route before the session gate; lazy clients; cache cleared on a share link or a change of user) |
| Web views | `views/ProjectDetailView.tsx` (header + tabs; Delete guard counts the new rows), `views/project/{common,OverviewTab,TasksTab,MilestonesTab,DeliverablesTab,ResourcesTab,ActivityTab,ReportsTab,ReportDocument,SharedReportPage}.tsx`, `views/project/print.ts`, `views/project/planEdit.ts` (pure save, link, paging and scroll decisions), `styles/web.css` (Phase 4A section and print stylesheet) |
| Tests | `tests/integration/supabase/project-operations.test.ts` (new), `privileges.test.ts`, `anon.test.ts`, `tests/unit/web/project-ops.test.ts`, `project-reports.test.ts`, `project-plan.test.ts`, `project-views.test.ts` (new), `tests/unit/web/analytics-api.test.ts` (expectation for the new task invalidations) |
| Docs | `docs/project-operations.md` (new), this file, `docs/phase-4a-plan.md`, `docs/supabase.md`, `docs/workspace.md`, `docs/privacy.md`, `docs/testing.md`, `README.md` |

## 3. Schema

Every table has the following:

- `workspace_id`, a composite foreign key to `projects (id, workspace_id)` (and to its parent row);
- RLS for active members;
- column-level insert/update grants;
- `prevent_workspace_change`, trimmed and bounded text, and an index for every foreign key.

| Table | Key columns | Notes |
| --- | --- | --- |
| `project_milestones` | `title`, `description` (≤4000), `internal_notes` (≤4000, never in reports), `status` (`planned`/`in_progress`/`completed`), `target_date`, `owner_id`, `position`, `completed_at` (trigger), `archived_at`, `version` | Reorder doesn't bump `version` |
| `project_milestone_tasks` | PK `(milestone_id, task_id)` | Same project only; removed when the task moves project |
| `project_deliverables` | `milestone_id` (same project), `title`, `description`, `status` (`planned`/`in_progress`/`internal_review`/`ready_for_delivery`/`delivered`), `owner_id`, `due_date`, `delivery_url` (http(s) rule), `delivered_at` (trigger), `archived_at`, `version` | `project_deliverables_guard_fields`: only editors change `owner_id`, `milestone_id`, `archived_at` |
| `project_deliverable_tasks` | PK `(deliverable_id, task_id)` | As milestone links |
| `project_deliverable_items` | `title` (≤200), `done`, `position` | Internal checklist |
| `project_resources` | `title`, `url` (≤2048, `^https?://` without credentials/space/control/backslash), `kind` (`figma`/`framer`/`google_drive`/`github`/`reference`/`other`), `description` (≤2000), `version` | Any member inserts as themselves |
| `project_activity` | `kind` (17 values), `subject_id`, `actor_id`, `payload` (≤2000 bytes) | No client write grants |
| `project_reports` | `title`, `snapshot` (format 1), `created_by` | Immutable; no client write grants |
| `project_report_links` | `report_id`, `token_hash` (not client-selectable), `expires_at`, `revoked_at`/`revoked_by`, `view_count`, `last_viewed_at` | No client write grants; not in Realtime |

Triggers:

- **Status timestamps:** `completed_at` and `delivered_at` follow the status.
- **Activity:** the activity triggers write the feed (§5).
- **Archived projects:** `project_records_guard_archived` refuses writes and link deletes on
  archived projects (`22023`). `tasks_guard_archived_links` (on `tasks`, before an update of
  `project_id` or a delete) refuses moving, un-projecting or deleting a task linked to an archived
  project's milestones or deliverables.
- **Archived records:** the same guard refuses any change to an archived milestone or deliverable
  except restoring it, and changes to their task links and checklist items (`22023`). All guards
  act only at `pg_trigger_depth() = 1`, so cascades (workspace deletion) and trigger-made deletes
  (`tasks_unlink_moved`) still work.
- **Moved tasks:** `tasks_unlink_moved` removes a task's links when it moves between active
  projects.
- **Delete guard:** the project delete guard also counts the new tables.

Enums:

- New: `milestone_status`, `deliverable_status`, `project_resource_kind` and `project_activity_kind`.
- Existing enums are unchanged.

## 4. Service interfaces

### RPCs (all `SECURITY DEFINER`, `search_path = ''`)

| Function | Returns | Errors |
| --- | --- | --- |
| `reorder_project_milestones(p_project_id, p_milestone_ids uuid[])` | void | `28000` signed out, `42501` not an editor, `22023` archived project, `40001` list isn't exactly the active milestones |
| `preview_project_report(p_project_id, p_options jsonb)` | snapshot `jsonb` | `42501`, `P0002`, `22023` bad option/selection, `54000` too many items or > 300 kB |
| `publish_project_report(p_project_id, p_options, p_expected jsonb, p_report_id uuid)` | `p_report_id` | as preview, plus `40001` when the rebuild differs from `p_expected` (or it is null), `22023` when `p_report_id` is null or already used by someone else or for another project. A repeat by the same editor for the same project returns the id without rebuilding or recording anything |
| `create_project_report_link(p_report_id, p_expires_at)` | `(link_id, token, expires_at)` | `P0002`, `42501`, `22023` expiry ≤ 5 min or > 91 days ahead (up to 91 days is stored as now + 90 days, for client clock skew; the stored value is returned), `54000` 10 active links (counted under a `for no key update` lock on the report) |
| `revoke_project_report_link(p_link_id)` | void | `P0002`, `42501`; idempotent |
| `read_shared_project_report(p_token)` | `{report, publishedAt, expiresAt}` or `null` | none: anything invalid is `null`. Executable by `anon` |

The options for `preview_project_report` and `publish_project_report` are
`{ title, message?, milestoneIds?, deliverableIds?, noteIds?, includeDescriptions?, timeZone? }`.
Unknown keys are refused.

### Web modules

- `lib/projectOps.ts`:
  - **Milestones:** `listMilestones`, `createMilestone` (idempotent via a client id), `updateMilestone`
    (`Versioned`), `reorderMilestones`, `listMilestoneTasks`.
  - **Deliverables:** `listDeliverables`, `createDeliverable`, `updateDeliverable`,
    `listDeliverableTasks`, `listDeliverableItems`, `addDeliverableItem`, `updateDeliverableItem`,
    `deleteDeliverableItem`.
  - **Task links:** `setLinkedTasks(client, ws, {kind, id}, current, wanted)` applies the difference,
    tolerating concurrent duplicates.
  - **Resources:** `listResources`, `createResource`, `updateResource`, `deleteResource`.
  - **Activity:** `listActivity(limit)`, `listSubjectActivity`.
  - **Reports:** `listReports` (no snapshots), `getReportSnapshot`, `previewReport`,
    `previewReportInZone` (one retry in UTC when the database doesn't know the zone),
    `publishReport(client, projectId, options, expected, reportId)`.
  - **Share links:** `listReportLinks` (explicit columns, never `token_hash`), `createReportLink`,
    `revokeReportLink`, `readSharedReport`.
- `lib/projectModel.ts`:
  - **Permissions** mirrored for the UI.
  - **Links:** `normalizeUrl`, `urlHost`, `detectResourceKind`.
  - **Progress and deadlines:** `milestoneProgress`, `checklistProgress`, `currentMilestone`,
    `deadlines`, `responsiblePeople`, `moveMilestone`.
  - **Activity:** `describeActivity`, `deliverableHistory`.
  - **Reports:** `parseReportSnapshot`, `validateReportDraft`, `listedDraft` (the selection
    limited to what is listed), `reportOptions`, `reportToMarkdown`, `reportFileName`, and the
    composer's decisions `arrivedPreview` (drop a stale preview), `publishFailure` (withdraw or
    keep the preview), `pickReport` (no fallback to the previous report).
  - **Share links:** `linkState`, `linkExpiry`, `shareUrl`, `parseShareLink` (any `#/r/` hash;
    `{token: null}` when malformed).
- `views/project/planEdit.ts`: `latestRow`, `changedFields`, `milestonePatch`, `deliverablePatch`,
  `tasksOfProject`, `linkChanges`, `activityPage`, `tabBarAboveView`.
  Also `reassignsWithoutRight` (a save that would need the editor role the user lost),
  `afterLinkStep` (which links are uncertain after a failed link step) and `withPlanRow` (write a
  saved row into the cached plan).
- `lib/projectModel.ts` also has `previewReportId` (reuse an unconfirmed report id for an
  identical preview); `pickReport` returns the report to pin; `publishFailure` says whether the
  report may have been stored (`maybeStored`).
- `views/project/SharedReportPage.tsx`: `sharedPageStart(token)` and `loadSharedReport(client,
  token, show)` (no request for a malformed token).
- `lib/store.ts`: `setQueryData` now leaves alone a key that holds no data (an in-flight save
  can't recreate a cleared entry); `seedQueryData` fills the cache in tests.
- Named exports for tests: `reloadQueries` (`views/project/ReportsTab.tsx`, the composer's Retry)
  and `keepsCache` (`app/App.tsx`, whether the query cache may outlive a session change).
- `app/projectData.ts`: `useMilestonePlan`, `useDeliverablePlan`, `useResources`,
  `useProjectActivity`, `useSubjectActivity`, `useReports`, `useReportSnapshot`, `useReportLinks`.
- **Cache keys** live under `ws:<id>:ops:` (`milestones`, `deliverables`, `resources`, `activity`,
  `reports`, `report`, `links`). `refreshTable` also refreshes them after task, project and report
  changes.

## 5. Events (activity kinds)

Seventeen kinds, written by triggers or the report RPCs as the acting user:

- **Project:** `project_status_changed`.
- **Tasks:** `task_completed`.
- **Milestones:** `milestone_created`, `milestone_status_changed`, `milestone_rescheduled`,
  `milestone_archived`, `milestone_restored`.
- **Deliverables:** `deliverable_created`, `deliverable_status_changed`, `deliverable_rescheduled`,
  `deliverable_archived`, `deliverable_restored`.
- **Resources:** `resource_added`, `resource_removed`.
- **Client reports:** `report_published`, `report_link_created`, `report_link_revoked`.

Payload: `{ title, from?, to?, kind?, expiresAt? }`.

- Text edits, owner changes, reordering and checklist changes record nothing.
- No note content, time, application or e-mail address ever appears in a payload.
- Phase 4A adds no notification kinds; the Phase 3B automation is unchanged.

## 6. Share links: why they ship

Each property the brief requires, and where it is enforced and tested:

| Requirement | Enforcement | Test |
| --- | --- | --- |
| Scoped | the function returns one report's snapshot only | `project-operations.test.ts` "share links" |
| Expiring | `expires_at` required, more than 5 min and at most 90 days ahead (clamped from up to 91); checked on every read | expiry, bounds and clamp tests |
| Revocable | `revoked_at`; checked on every read; idempotent revoke | revoke tests |
| Read-only | `anon`: no table grants, one function | `anon.test.ts`, `privileges.test.ts` |
| Approved snapshot only | links reference `project_reports`, written only by `publish_project_report` after the preview check | publish/`40001`/idempotency tests |
| No workspace access | session-less public client; the function returns nothing else | `anon.test.ts`; `SharedReportPage` |
| Non-guessable | 2 × `gen_random_uuid()` (≈244 random bits); 64 hex characters | token format test |
| Server-side authorization | `SECURITY DEFINER` function compares `sha256(token)` | hash = sha256(token) test |
| No direct table access | `token_hash` not selectable; no client writes; not in Realtime | `privileges.test.ts` |

## 7. Test results (only what was run)

Final run on 20 December 2026, on the uncommitted tree that became the fix commit, one suite at
a time, on this Windows machine:

| Check | Command | Result |
| --- | --- | --- |
| Typecheck (8 projects) | `node node_modules/typescript/bin/tsc -p <tsconfig> --noEmit` for the root (tests), `apps/desktop`, `apps/web` and `packages/{database,shared-types,time-engine,ui,validation}` | all exit 0 |
| All TypeScript tests | `node node_modules/vitest/vitest.mjs run` | 69 files, **1836 passed**, 0 failed |
| — of which Phase 4A database | `tests/integration/supabase/project-operations.test.ts` (PGlite, the real migrations) | 64 passed |
| — privileges, anon, schema | `privileges.test.ts`, `anon.test.ts`, `tests/unit/database/schema.test.ts` | 19, 81 and 72 passed |
| — Phase 4A web unit | `tests/unit/web/project-ops.test.ts`, `project-reports.test.ts`, `project-plan.test.ts`, `project-views.test.ts` | 75, 25, 38 and 32 passed (170 new) |
| Web build | `node node_modules/vite/bin/vite.js build apps/web` | built; only the existing > 500 kB chunk warning |
| Bundle secret scan | `node scripts/check-bundle-secrets.mjs apps/web/dist` | no secrets in 7 files; the two allowed matches are the client's key-rejection rule |
| Rust tests | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` | 365 passed, 12 ignored, 0 failed |
| Lint | `cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings` | clean |

There is no ESLint or other JavaScript linter in the repository; `lint:rust` (clippy) is the only
lint script. Global npm is broken on this machine, so every tool ran through `node` directly.

Not run: anything against the hosted project (migration 15 isn't applied there), the browser UI
(no dev-server preview here; see §10), and real multi-connection concurrency (PGlite has one
connection).

## 8. Review and fixes

Two independent read-only reviews (security: migration and share links; correctness: the web UI)
ran on the first implementation, plus 79 new unit tests that exposed two bugs. Every finding was
checked against the code; all were real. All are fixed in this branch, with tests, except where
the table says otherwise.

| # | Finding | Severity | Resolution |
| --- | --- | --- | --- |
| S0 | Moving or deleting a task dropped its links on an archived project (trigger deletes at depth 2 skipped the guard) | low | `tasks_guard_archived_links` refuses it (`22023`); moving between active projects still unlinks (documented) |
| S1 | An archived milestone's title reached a report through a selected deliverable | low | joins require `m.archived_at is null` |
| S2 | `view_count` could overflow `int4` and break the link | low | saturates at the maximum |
| S3 | Concurrent link creation could exceed the 10-link cap | low | report row locked `for no key update` before counting (PGlite can't test concurrency) |
| — | Archived deliverables were editable although documented read-only (review note) | low | guard refuses changes to archived milestones/deliverables, their links and checklists |
| — | Selection arrays were expanded before the length limit (review note) | low | lengths checked first (`54000`) |
| U0 | Task-link saves diffed against live links: reverted teammates' links; a moved task made every save fail | medium | `linkChanges` against the dialog's initial links; moved tasks skipped |
| U1 | "Save over their changes" rewrote untouched fields; a responsible member hit `42501` | medium | only changed fields are sent (`deliverablePatch`, `milestonePatch`) |
| U2 | Composer kept selections no longer listed: preview/publish failed with `22023` | medium | `listedDraft`; a `22023` on publish withdraws the preview |
| U3 | Sign-out while a share link was open never cleared the cache | medium | cache cleared on entering a share link and when the session's user changes (`keepsCache`) |
| U4 | Partial failure (row saved, links failed): retry dropped edits or showed a false conflict | low | the dialog adopts the created/saved row before linking |
| U5 | Returning from a share link showed outdated workspace data | low | covered by U3's clear |
| U6 | Composer had no Retry after a failed load | low | Retry reloads the failed queries |
| U7 | Publishing was not idempotent after a lost response | low | `p_report_id` per approved preview |
| U8 | A preview finishing after an edit was still shown | low | `arrivedPreview` drops it |
| U9 | After publishing, the previous report (and its Create link) showed briefly | low | `pickReport` shows loading instead |
| U10 | "Show older" vanished while loading (focus lost) | low | `activityPage` keeps it, pending |
| U11 | The 90-day expiry allowed only 60 s of client clock skew | low | the database accepts up to 91 days and clamps to 90 |
| U12 | No fallback when the database doesn't know the browser's time zone | low | one retry in UTC, noted in the preview |
| U13 | Tab links low on the Overview opened the next tab part-way down | low | tab bar scrolled into view when above the viewport |
| U14 | Task picker said "no tasks" while loading or after a failure | low | loading and error states with Retry |
| U15 | A share link with trailing punctuation opened the workspace sign-in | low | any `#/r/` hash is a share route; malformed tokens show "isn't available" without a request |
| T0 | `label()` matched `Object.prototype` names (`constructor`, `toString`) | low | own-property check; unknown resource kinds read "the link" |
| T1 | Markdown export escaped `1.` as `\1.` (visible backslash) | low | escapes the delimiter (`1\.`) |

A second round of three read-only reviews checked those fixes. It confirmed them (including that
every new database test would fail on the earlier code) and found the following, also fixed:

| # | Finding | Severity | Resolution |
| --- | --- | --- | --- |
| D0 | A milestone archived between the reorder's check and its update made the reorder fail with `22023` instead of applying | low | the update skips rows archived meanwhile |
| R0 | With no report clicked, a teammate's new report replaced the shown one and lost the one-time share URL | medium | the shown report is pinned |
| R1 | After a lost publish response, a new preview got a new report id, so publishing again could duplicate | low | the form is locked while publishing; an unconfirmed id is reused for an identical preview |
| R2 | Two tests passed without exercising the behaviour they named | low | decisions moved into pure helpers and tested; tests renamed |
| R3 | Indented list markers, `~~~` fences, `===` lines and indented code changed the Markdown export's structure | low | escaped or neutralised |
| R4 | Malformed percent-encoding in an address blanked the app (older code) | low | segments decoded safely |
| R5 | An in-flight save could recreate a just-cleared cache entry as fresh but partial | low | `setQueryData` does nothing for an entry that holds no data |
| P0 | A half-applied link change was forgotten, so a later untick wasn't sent | low | ids of a failed link step are sent explicitly next time |
| P1 | Losing the editor role mid-dialog silently dropped reassign/move edits | low | the save stops with a notice |
| P2 | Read-only dialogs showed the local draft, not the stored row | low | read-only dialogs show the stored row |
| P3 | The "N linked" hint counted tasks the picker no longer offered | low | counts offered tasks only |
| P4 | Reopening an item right after saving it reported a conflict with one's own save | low | the saved row is written into the cached plan |
| P5 | A stored title with a tab or newline at an end always counted as changed | low | both sides compared trimmed |
| P6 | A create retry that found the row already stored replaced the user's later edits | low | the difference is saved before linking |
| P7 | A baseline test passed for any input | low | replaced by tests of the real transitions |

Accepted and documented rather than changed: Realtime DELETE events carry primary keys across
workspaces (existing Supabase behaviour, as for earlier tables); the activity feed has no rate
limit; reports can be previewed, published and shared on an archived project (a final report);
a published snapshot keeps a shared note's text after the note is made private.

## 9. Limitations and follow-ups

- **Realtime DELETE:** like every earlier published table, deletes of the new tables are
  broadcast with their primary keys to subscribers in other workspaces (Supabase skips RLS for
  DELETE payloads): ids and timing only. `project_report_links` is not published at all, so link
  changes made elsewhere appear on the next refresh.
- **Share links:** anyone holding an active link can read that one report until it expires or is
  revoked; there is no per-viewer sign-in, password, watermark or rate limit beyond Supabase's. The
  view count counts page loads, not people.
- **Immutable snapshots:** a report keeps what it was published with, including a shared note's
  text after the note is made private, archived or deleted.
- **Activity:** no rate limit; a member can add noise (for example by adding and removing links),
  but cannot remove or change rows.
- **Concurrency:** PGlite runs one connection, so the link-cap lock and the publish
  `on conflict` path are reviewed, not tested under real concurrency. The new inserts take only
  `FOR KEY SHARE` locks on `workspaces` and `projects` through their foreign keys, and the link cap
  adds one `FOR NO KEY UPDATE` on the report row; nothing takes `FOR UPDATE` on shared rows, so the
  Phase 3C lock-order item H5 is not made worse. It is still open.
- **Phase 3C §5.6** recommended no new product features until its items 1–3 were done. Phase 4A
  was requested regardless; those items (H1–H7 in [handoff-phase-3c.md](handoff-phase-3c.md)) are
  still open and unaffected.
- **Cached task links:** after a save, the saved milestone or deliverable is written into the
  cached plan at once, but its task links are not; a dialog reopened before the refetch arrives
  can show the old ticks for a moment. Saves compare against what the dialog opened with, so no
  wrong request is sent.
- **UI checks still manual:** this environment has no dev-server preview and the hosted database
  doesn't have migration 15, so the tabs were checked by typecheck, unit tests and static
  rendering only, not in a browser (§10).

## 10. Deployment (not done; needs the user's go-ahead)

1. Apply migration 15 to `studio-pulse-dev` (`npm run supabase:migrate`, or the Supabase
   connector with the file's exact content). Then re-run the advisors.
2. Deploy the web build. It needs no new environment variable: the share page uses the same
   publishable key.
3. Manual check, signed in:
   - plan two milestones and reorder them;
   - add a deliverable and assign it to a member, then confirm the member can change its status but
     not reassign it;
   - add and open a Figma link; check that `javascript:` is refused;
   - archive the project and confirm the tabs go read-only, then restore it;
   - publish a report after its preview;
   - create a link, open it in a private window, then revoke it and reload (expect "This link
     isn't available").
