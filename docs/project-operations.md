# Studio Pulse — Project operations (Phase 4A)

Phase 4A turns a project page into a small delivery workspace: milestones, deliverables, resource
links, an activity feed and optional client reports. Everything is additive. The desktop app, time
tracking, roles and every earlier page work as before.

- Database: migration 15, `supabase/migrations/20261204090000_project_operations.sql`.
- Web: `apps/web/src/views/project/*`, `apps/web/src/lib/projectModel.ts` (pure rules),
  `apps/web/src/lib/projectOps.ts` (reads and writes), `apps/web/src/app/projectData.ts` (hooks).
- Tests: `tests/integration/supabase/project-operations.test.ts` (PGlite, the real migrations),
  the privileges, anon and schema suites, and the web unit tests.

## 1. The project page

The header (name, status, lead, dates; Edit, Archive, Delete) stays on top. Below it, tabs with
their own addresses, so each can be bookmarked or shared with a teammate:

| Tab | Address | Contents |
| --- | --- | --- |
| Overview | `#/projects/<id>` | Status and due date, task progress, the current milestone, the next deadline (and how many dates have passed), who is responsible for what, recent activity, open milestones, latest notes, latest links |
| Tasks | `…/tasks` | The project's tasks (the card the page had before), with a quick add |
| Milestones | `…/milestones` | The plan in order: status, target date, responsible member, progress, description; internal notes and linked tasks in the dialog; move up/down; archive and restore |
| Resources | `…/resources` | Figma, Framer, Google Drive, GitHub, reference and other links |
| Deliverables | `…/deliverables` | Five statuses, optional milestone, responsible member, due date, delivery link, linked tasks, internal checklist, history |
| Time and analytics | `…/time` | Project Insights (Phase 3A), unchanged |
| Activity | `…/activity` | What happened, newest first, 50 at a time |
| Client reports | `…/reports` | Compose, preview, approve and publish; export; share links |

Older `#/projects/<id>` links still open the overview. Switching tabs keeps the scroll position
(it is the same page); opening another page starts at the top.

Every tab has loading, empty and error states (with Retry). Archiving, removing a link and revoking
a share link ask for confirmation. Saves are version-checked: if a teammate saved meanwhile, the
dialog shows their values and offers "Use their version" or "Save over their changes". Saving over
keeps their version and applies only the fields you changed since opening (or last saving) the
dialog. Task links work the same way: a save applies only your own ticks and unticks, so links a
teammate added or removed meanwhile stay as they are, and a task moved out of the project meanwhile
is skipped. If a new milestone or deliverable was added but its tasks couldn't be linked, the
dialog stays open on the added item, and trying again updates it rather than adding it twice.

## 2. Who may do what

"Project editors" are the workspace's owners and admins and the project's lead (the same rule as
editing the project; `private.can_edit_project`).

| | Read | Create | Change | Archive / remove |
| --- | --- | --- | --- | --- |
| Milestones and their task links | members | editors | editors | editors (archive) |
| Deliverables | members | editors | editors; the responsible member, except reassigning, moving to another milestone or archiving | editors (archive) |
| Deliverable task links and checklist | members | editors and the responsible member | the same | the same |
| Resource links | members | any member | the creator or an editor | the creator or an editor (delete) |
| Activity | members | database only | never | never |
| Client reports | members | editors (publish) | never (immutable) | never |
| Share links | members see expiry and view counts, never the token | editors | — | editors (revoke) |

- **Archived projects are read-only** for milestones, deliverables, task links, checklists and
  resources (`22023`: "this project is archived; restore it to make changes"). Their reports stay
  readable and their live share links keep working; editors can still publish a report of an
  archived project (a final report).
- **Archived milestones and deliverables** are read-only until an editor restores them (`22023`):
  their fields, their task links and a deliverable's checklist. They open read-only, drop out of
  progress, deadlines and the overview, can't be added to new client reports, and a report doesn't
  name an archived milestone even when one of its deliverables is included.
- **Tasks and archived projects.** A task linked to the milestones or deliverables of an archived
  project can't be moved to another project, lose its project, or be deleted until the project is
  restored (`22023`), so the archived plan keeps its links. Unlinked tasks move and delete as
  before. On active projects, moving a task to another project removes its links; whoever may edit
  the task may move it.
- The project's **Delete** stays available only for an empty project: the delete guard now also
  counts milestones, deliverables, resources and reports (`23503`, "archive it instead").
  Deleting a whole workspace still removes everything, including reports and links.

## 3. Progress and deadlines

Nothing is stored and nothing happens because a date passed.

- **Milestone progress** = linked tasks that are done, plus deliverables of the milestone that are
  delivered, out of linked tasks (archived ones left out) plus the milestone's active deliverables.
  A milestone is completed only when someone sets it to Completed; `completed_at` follows the status.
- **Deliverable completion**: `delivered_at` is set by the database when the status becomes
  Delivered, and cleared if it moves back. The checklist is internal and shows its own progress.
- **Current milestone**: the first active milestone, in the planned order, that is not completed.
- **Next deadline**: the earliest open date on or after today among milestone target dates,
  deliverable and task due dates and the project's due date. Open dates already past are counted
  as "past due"; finished, delivered and archived items are not.
- A task moved to another project leaves its milestone and deliverable links (`tasks_unlink_moved`);
  out of an archived project it can't move while linked (§2).

## 4. Resource links

- Only `http://` and `https://` addresses, without a user name or password, spaces, backslashes or
  control characters, at most 2,048 characters. The web form adds `https://` when no scheme is
  typed and refuses every other scheme (`javascript:`, `data:`, `file:`…); the database applies the
  same rule (a `check` constraint), so no client can store anything else. Delivery links on
  deliverables follow the same rule.
- The kind is guessed from the host (figma.com, framer.com/.website/.app, drive/docs.google.com,
  github.com) until it is chosen by hand.
- **The only preview is the host name and the kind.** Nothing is fetched, embedded or unfurled, no
  favicon is loaded and no file is uploaded. The exception is Phase 4B's: for a Figma link, someone who
  connected Figma can ask for the file's name, type and last edit ([integrations.md](integrations.md#figma)).
- Links open in a new tab with `rel="noopener noreferrer"`. Each stored address is checked again
  when rendered; one that no longer passes is shown as text, not as a link.

## 5. Activity feed

`project_activity` is append-only and written only by triggers and the report functions, as the
signed-in user (`actor_id`). Members read it; nobody can insert, change or delete a row.

Seventeen kinds:

| Area | Kinds |
| --- | --- |
| Project | `project_status_changed` |
| Tasks | `task_completed` |
| Milestones | `milestone_created`, `milestone_status_changed`, `milestone_rescheduled`, `milestone_archived`, `milestone_restored` |
| Deliverables | `deliverable_created`, `deliverable_status_changed`, `deliverable_rescheduled`, `deliverable_archived`, `deliverable_restored` |
| Resources | `resource_added`, `resource_removed` |
| Client reports | `report_published`, `report_link_created`, `report_link_revoked` |

Low noise on purpose: edits to text, descriptions, internal notes, owners, order and checklists
record nothing. A row holds the subject's id and a short payload (`title`, and `from`/`to`,
`kind` or `expiresAt` where relevant, at most 2,000 bytes): never note content, tracked time,
applications or e-mail addresses. A deliverable's history in its dialog is the same feed, filtered
to that deliverable.

## 6. Client reports

Optional, read-only summaries for a client. The web app never assembles a report itself: the
database builds it, so nothing outside the chosen fields can reach it.

1. **Compose** (project editors). A title, an optional message, and which active milestones,
   deliverables and **shared** notes of the project to include (at most 200 milestones, 200
   deliverables and 10 notes), and whether to include descriptions.
2. **Preview.** `preview_project_report(project, options)` returns exactly what publishing would
   store. Changing anything in the form withdraws the preview, and a preview that arrives after a
   change is dropped. Only items still listed are counted and sent: one a teammate archived or
   made private meanwhile drops out of the selection. Dates are in the browser's time zone; if the
   database doesn't know that zone, the report uses UTC and the preview says so.
3. **Approve and publish.** The approver ticks "I've checked this preview and approve it" and
   publishes. `publish_project_report(project, options, expected, report id)` rebuilds the
   snapshot and stores it only if it is identical to the previewed one; otherwise nothing is
   published (`40001`, or `22023` if a selected item is no longer available) and the page asks for a
   new preview. Each preview gets its own report id, so publishing again after a lost connection
   returns the same report instead of a copy. A published report never changes.
4. **Export** inside the workspace: JSON (the stored snapshot), Markdown, or Print / save as PDF
   (a print stylesheet prints the report alone, dark on white). In the Markdown export,
   titles, the message and descriptions are escaped and lose their leading indentation, so they
   can't turn into lists, headings, code blocks or HTML; shared notes' text is included as
   written, since notes are Markdown already.
5. **Share** (optional): a link that expires in 7, 30 or 90 days and can be revoked (§7).

**What a report contains**: the title and message; the project's name, status, start and due
dates; for each chosen milestone its title, status, target date and completion date, and its
description only if descriptions are included (clipped to 1,000 characters); for each chosen
deliverable its title, status, due or delivery date and the title of its milestone (unless that
milestone is archived), and its description on the same terms; each chosen shared note's title and text (clipped to 4,000 characters). The
whole snapshot is limited to 300 kB (`54000`: select fewer items).

**What it never contains**: internal milestone notes, private notes, comments, checklists, task
titles, people (names, e-mail addresses, ids), tracked time, sessions, applications, analytics,
activity, invoices or any financial figure. The snapshot has no field for any of them.

## 7. Share links: how they are secured

A share link is offered because each property below is enforced by the database and tested
(`tests/integration/supabase/project-operations.test.ts`, `anon.test.ts`, `privileges.test.ts`):

| Property | How |
| --- | --- |
| Non-guessable | 256 bits from two `gen_random_uuid()` values (≈244 random bits), as invitation tokens |
| Not stored | Only `sha256(token)` is kept; `token_hash` has no client select grant, and the token is shown once, when the link is created |
| Scoped | A link opens exactly one approved, immutable snapshot, never the project, the workspace or other reports |
| Read-only | The page can only call `read_shared_project_report(token)`; `anon` has no table privileges and no other function |
| Authorized server-side | The function checks the hash, expiry and revocation on every request; an unknown, expired or revoked token all answer `null`, indistinguishably |
| Expiring | Every link has an expiry between 5 minutes and 90 days ahead. The page asks for exactly 7, 30 or 90 days; a browser clock up to a day fast is clamped to 90 days rather than refused |
| Revocable | `revoke_project_report_link` (editors) stops it at once; revocation is permanent |
| Bounded | At most 10 active links per report (`54000`), counted under a lock on the report so simultaneous requests can't exceed it |
| No workspace access | The page uses its own Supabase client with no session: it never reads, stores or sends a sign-in, even in a browser signed in to the workspace |
| Kept out of logs | The token is in the URL fragment (`#/r/<token>`), which browsers do not send to servers; the page sends no referrer and asks search engines not to index it |
| Robust to mangling | Any address under `#/r/` opens the share page, never the workspace sign-in. Trailing punctuation, quotes or brackets that a mail or chat app added are ignored; a cut-short or altered link shows "This link isn't available" without asking the database |
| Separate from the workspace | Opening a share link clears the tab's cached workspace data, so nothing from a signed-in session stays in memory behind the report, and returning to the workspace reads everything again |
| Off the wire | `project_report_links` is not in the Realtime publication |

The link list shows each link's expiry, state (active, expired, revoked), creator, how many times
it was opened and when last; never the token.

**Limits to know**:

- Anyone who has an active link can read that report until it expires or is revoked: treat the
  link like the document. Revoke it if it went to the wrong person.
- The view counter counts page loads (a reload counts again), not distinct people, and stops at
  its maximum (about 2.1 billion) instead of failing.
- There is no per-viewer sign-in, password or watermark, and no rate limit beyond Supabase's own.
- A published report keeps the text of the shared notes it included, even if a note is later made
  private, archived or deleted: the snapshot is immutable. Revoke its links if that matters.

## 8. Not in Phase 4A

No OAuth or account connections, no file storage or uploads, no fetching or embedding of linked
pages, no payments, invoices, quotes or contracts, no e-mail delivery of reports, no client
accounts or client comments, and no desktop changes. Phase 4B (external integrations) has not
started.
