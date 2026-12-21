# Phase 4A implementation plan: project operations

Branch: `feat/phase-4a-project-operations`, worktree `studio-pulse-phase4a`.
Base: `main` at `411c622`, which includes Phases 1–3C, the digest-dialog focus fix (#3) and the
Cloudflare pilot configuration. Written 4 December 2026, before any code changed.

## Audit: what exists and is reused

- **Projects.** `public.projects` already has a status (`planning`, `active`, `on_hold`,
  `completed`, `archived`), a lead, start and due dates, a version and a delete guard.
  - Owners and admins edit any project. The lead edits their own project.
  - There is no `can_edit_project` helper; the rule is written into the policy.
- **Tasks, checklists, comments and notes** are reused as they are: `tasks`, `task_subtasks`,
  `task_comments` and `notes`.
  - Shared notes have `visibility = 'workspace'`. Private notes are visible to their owner only.
- **Time.** `analytics_time_summary` and the Project Insights section are reused unchanged as the
  "Time and Analytics" tab.
- **Notifications** are per recipient and filtered by preferences: `notifications` plus the
  private job outbox.
  - They are not a project history, so they are not reused for the activity feed.
  - Phase 4A adds no notice kinds.
- **No existing equivalents.** Nothing exists for milestones, deliverables, resource links, an
  activity log, report snapshots or public links. A grep across the whole repository found none.
- **Web app.**
  - Hash routes, with the project at `#/projects/<id>`. The third path segment is ignored today.
  - The `useQuery` cache with `ws:<id>:…` keys and `refreshTable` invalidation.
  - One realtime channel per workspace.
  - Versioned saves (`Versioned`, `settleUnmatched`) and idempotent creates (`insertOnce`).
  - The `packages/ui` primitives: Card, Dialog, Menu, SegmentedControl, Field, Banner and
    EmptyState.
  - `ConfirmDialog`, `MemberSelect`, `DateInput`, `useAction`, the notices and `downloadFile`.
  - There is no tab component, so a project sub-navigation is added.
- **Unchanged:**
  - The desktop app, `time_entries`, `sync_time_entries` and the workspace roles. A new role would
    break the desktop's strict role enum.
  - The project and task enums, and the `#/projects` and `#/tasks` deep links.

## Data model: one additive migration, `20261204090000_project_operations.sql`

| Table | Purpose | Who writes |
|---|---|---|
| `project_milestones` | Title, description, internal notes, status (`planned`, `in_progress`, `completed`), target date, responsible member, position, `completed_at` (trigger-maintained), `archived_at` | Project editors (owner/admin or the project lead) |
| `project_milestone_tasks` | Links milestones to existing tasks of the same project | Project editors |
| `project_deliverables` | Title, description, optional milestone, responsible member, five statuses, due date, delivery link, `delivered_at` (trigger-maintained), `archived_at` | Project editors; the responsible member updates their own deliverable but cannot reassign, move or archive it |
| `project_deliverable_tasks` | Links deliverables to existing tasks of the same project | Project editors and the responsible member |
| `project_deliverable_items` | Internal delivery checklist | Project editors and the responsible member |
| `project_resources` | External links: Figma, Framer, Google Drive, GitHub, reference, other | Any member adds; the creator or a project editor edits or deletes |
| `project_activity` | Append-only feed | Triggers only; clients read |
| `project_reports` | Approved, immutable client report snapshots | RPC only |
| `project_report_links` | Share links: sha256 token hash (not readable by clients), required expiry (at most 90 days), revocation, access count | RPC only |

Rules:
- **Workspace scope.** Every row is scoped to a workspace, with a composite foreign key to
  `projects (id, workspace_id)`. Members read; writes go through RLS.
- **Existing conventions apply:**
  - `version` and `bump_version`; a reorder does not bump the milestone version.
  - `set_updated_at`, `prevent_workspace_change` and `trim_bounded_text`.
  - Column-level grants, `(select auth.uid())`, `search_path = ''` and an index for every
    foreign key.
- **Archiving, not deleting.** Milestones and deliverables are archived rather than deleted.
- **Archived projects are read-only.** Writes to their milestones, deliverables, checklists and
  resources are refused with `22023`.
- **Delete guard.** The project delete guard also counts milestones, deliverables, resources and
  reports: archive the project instead.
- **Deadlines never complete anything.** Nothing completes a milestone or deliverable when its
  date passes. Progress is counted from real rows: linked tasks done and deliverables delivered.
- **Activity kinds:**
  - project status changed
  - task completed
  - milestone created, status changed, rescheduled, archived or restored
  - deliverable created, status changed, rescheduled, archived or restored
  - resource added or removed
  - report published, link created or link revoked

  Edits to text, positions and checklists write nothing. Rows carry an id and a short title only:
  no time figures and no note content.

## Client reports

1. **Preview.** `preview_project_report(project, options)` builds a snapshot server-side
   (SECURITY DEFINER, project editors only) from the selected milestones and deliverables, an
   optional client message, and explicitly selected **shared** notes, clipped.
   - It never includes internal milestone notes, private notes, comments, people, time, tracking
     or applications.
2. **Publish.** `publish_project_report(project, options, expected)` rebuilds the snapshot.
   - If it differs from the preview the approver saw, it is refused (`40001`).
   - Otherwise it stores exactly that snapshot. The approved snapshot is immutable.
3. **Share.** `create_project_report_link(report, expires_at)` returns a random token once and
   stores only its hash. `revoke_project_report_link(link)` revokes it.
4. **Public read.** `read_shared_project_report(token)` returns only the snapshot plus its dates,
   or nothing for an unknown, expired or revoked token.
   - It is the **only** function anon may execute: a deliberate, tested exception to the "anon
     executes nothing" rule.
   - It reads no table directly for the caller.
5. **Viewer page.** The read-only page is `#/r/<token>`.
   - The fragment keeps the token out of server logs, and `no-referrer` is already set.
   - It renders before the session gate, with a client that never stores a session.
6. **Internal export.** JSON and Markdown downloads, plus a print stylesheet for saving as PDF.

## Web

- **Routes.** `#/projects/<id>/<tab>`. Overview omits the segment, so old links still work.
  Switching tabs does not reset scroll to the top of the page.
- **Tabs:**

  | Tab | Contents |
  |---|---|
  | Overview | Status, responsible people, current milestone, next deadline, task progress, recent activity, latest notes, latest resources |
  | Tasks | The existing card, moved |
  | Milestones | |
  | Resources | |
  | Deliverables | |
  | Time and Analytics | The existing Insights, moved |
  | Activity | |
  | Client reports | |

- **Header.** The project header and its Edit, Archive and Delete actions stay above the tabs.
- **New code:**
  - API functions: `lib/projectOps.ts`.
  - Pure rules: `lib/projectModel.ts`.
  - Tab views: `views/project/*`.
- **Wiring.** The new tables join the workspace realtime channel and the cache invalidation, except
  `project_report_links`, so its token hashes never travel over realtime.

## Verification

- **Database (PGlite).**
  - A new `project-operations.test.ts` covers:
    - CRUD, reorder and archive;
    - responsible-member and editor permissions;
    - cross-workspace and outsider access;
    - archived projects;
    - task links staying inside the project;
    - activity events and silence;
    - report privacy;
    - preview mismatch;
    - link expiry and revocation, with anon reads.
  - The catalog suites are updated: `privileges`, `anon` and `schema`.
- **Web.** Router, pure rules, API functions against the fake builder, and static rendering of
  the tabs and the public report.
- **Regression:**
  - TypeScript in all eight projects.
  - The full Vitest suite.
  - The web build and the bundle secret scan.
  - Rust tests and clippy (the desktop is unchanged).
- **Deployment.** Nothing is applied to the hosted project or deployed without the user's go-ahead.
