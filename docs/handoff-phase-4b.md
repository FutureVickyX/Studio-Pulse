# Phase 4B: integrations — handoff to Codex for the Phase 4C audit

Branch `feat/phase-4b-integrations`, based on `main` at `8b9fdfd`. Date: 26 December 2026.
Implemented by Claude Code. Not pushed, not merged. **Not finished: 12 review findings are open (§8).**

> **Nothing here has run against a real provider or the hosted project.** Migration 17 isn't applied,
> the two Edge functions aren't deployed, and no Slack, Google or Figma app exists. Every provider
> answer in the tests is made up. §9 lists the live checks still to do.

## 1. Summary

- **Settings › Integrations** in the web app: connect, reconnect and disconnect, with each
  integration's own choices, errors and recovery.
- **Webhooks:** 18 events, signed, with retries, history, tests and resending. Addresses are checked
  against server-side request forgery (SSRF).
- **Slack:** chosen events in public channels, and a member's own notifications as direct messages.
- **Google Calendar:** deadlines and milestones in a calendar Studio Pulse makes and keeps in step.
- **Figma:** the name, type and last edit of files already linked in a project.
- **Server:** one additive migration (17), a member-facing Edge function and a worker function with its
  own schedule. No npm dependency was added.
- **Unchanged:** the desktop app, the tracker, sync, the reminder worker and migrations 1–16.

**The specification.** The brief refers to a longer "previously established" Phase 4B specification.
It isn't in the repository or on the build machine. The brief itself was used, and every decision
beyond it is in [phase-4b-plan.md](phase-4b-plan.md). If the longer document turns up, compare the
two first.

How it works, setup and operation: [integrations.md](integrations.md).

## 2. Changed files

| Area | Files |
| --- | --- |
| Migration | `supabase/migrations/20261226090000_integrations.sql` (new) |
| Edge functions | `server/integrations/` (new, 19 files): `apiEntry`, `api` (members' requests); `workerEntry`, `worker`; `webhooks`, `slackDelivery`, `slackMessages`, `calendarSync`, `figmaFiles` (the worker's parts); `slack`, `google`, `figma` (provider calls); `tokens`, `crypto`, `destination`, `network`, `request`, `services`, `runtime` |
| Schedule and config | `supabase/integrations/install-scheduler.sql`, `verify-scheduler.sql` (new), `supabase/config.toml` |
| Typed client | `packages/database/src/`: `integrations.ts` (new: event names, webhook address rule), `types.ts`, `schema.ts`, `index.ts` |
| Web | `apps/web/src/views/settings/integrations/` (new, 5 files), `lib/integrations.ts`, `lib/integrationReturn.ts` (new), `main.tsx`, `lib/router.ts`, `lib/errors.ts`, `views/settings/SettingsView.tsx`, `views/project/ResourcesTab.tsx`, `styles/settings.css` |
| Build | `scripts/build-automation-worker.mjs` (builds three functions), `scripts/supabase/secret-scan.mjs` (allows the two new server bundles the same known mentions), `tsconfig.json`, `.gitignore` |
| Tests | `tests/integration/supabase/integration-{connections,webhooks,slack,calendar}.test.ts`, `tests/integration/support/integrations.ts`, `tests/unit/integrations/` (3 files), `tests/unit/web/integrations.test.ts` (new); `privileges.test.ts`, `anon.test.ts`, `secret-scan.test.ts` (extended) |
| Docs | `integrations.md`, `phase-4b-plan.md`, this file (new); `README.md`, `supabase/README.md`, `automation.md`, `supabase.md`, `workspace.md`, `privacy.md`, `project-operations.md`, `testing.md` |

## 3. Migration 17

`20261226090000_integrations.sql` only adds. It creates tables, functions and triggers, and changes no
existing table, policy, grant or function. Apply it before deploying the web app from this branch;
without it the Integrations tab says a database update is needed and the rest works.

- **Public tables, under RLS:** `integration_connections`, `webhook_endpoints`, `slack_routes`,
  `slack_links`, `calendar_sync_settings`, `figma_files`. Who may do what:
  [supabase.md §5](supabase.md#integrations-phase-4b-migration-17).
- **Private tables, no client access:** `integration_tokens`, `integration_revocations`,
  `integration_authorizations`, `webhook_secrets`, `calendar_syncs`, `calendar_links`,
  `integration_events`, `integration_deliveries`, `integration_attempts`.
- **Triggers on existing tables:** after changes to `tasks`, `projects`, `project_activity`,
  `notifications`, `workspace_members` and `project_resources`. The first four are what a member's own
  save runs through, so they catch every error.
- **Functions:** 32 in `public`. Two are for signed-in owners and admins
  (`integration_delivery_history`, `resend_webhook_delivery`), 30 for `service_role` only.

## 4. Environment variables

Edge function secrets only. None is set yet, and none belongs in a `VITE_` variable.

| Name | Needed for |
| --- | --- |
| `STUDIO_PULSE_WEB_URL` | Everything |
| `INTEGRATIONS_ENCRYPTION_KEY` | Everything (32 bytes, base64) |
| `INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS` | Changing the key |
| `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` | Slack |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google Calendar |
| `FIGMA_CLIENT_ID`, `FIGMA_CLIENT_SECRET` | Figma |

The scheduler reuses the Vault secrets of `supabase/automation/install-scheduler.sql`.

## 5. What each provider can do

| | Slack | Google Calendar | Figma | Webhooks |
| --- | --- | --- | --- | --- |
| Belongs to | Workspace, plus each member's own link | Member | Member | Workspace |
| Access asked for | `chat:write`, `chat:write.public`, `channels:read`; `openid` to link a member | `calendar.app.created` | `file_metadata:read` | — |
| PKCE | No (it would make the Slack app public, for good) | Yes | Yes | — |
| Does | Posts in public channels; direct messages from existing notifications; test message | Makes one calendar; adds, moves and removes all-day events | Reads a linked file's name, type and last edit; reads again every six hours | Sends 18 events; test, history, resend, new secret |
| Doesn't | Private channels, commands, reading messages | Read other calendars, take changes back from Google | Read, comment on or change a file | Follow redirects, use other ports |
| Repeats | At least once: Slack has no way to recognise a repeat | None: event IDs are worked out from the item | Harmless | At least once, same `webhook-id` |
| Disconnecting | Withdraws the token | Withdraws access; the calendar stays | Deletes the token; Figma has no withdrawal | Deletes the webhook |

## 6. Failure isolation

- Recording an event never fails a save: the trigger turns any error into a warning with only the
  SQLSTATE, and takes no lock a member's write could wait for.
- The worker is a separate function with a separate cron job. Its parts run side by side and report
  on their own.
- Claims last three minutes. A run that dies leaves its work to the next one.
- The web app's other pages never call the `integrations` function.

## 7. Test results

Run locally on 26 December 2026. Provider answers are made up.

| Check | Result |
| --- | --- |
| TypeScript, 8 projects | Clean |
| Rust: `cargo clippy --all-targets -- -D warnings`, `cargo test` | Clean; 459 passed, 12 ignored |
| Production builds: web, desktop interface, 3 Edge functions; secret scans of the web and Edge bundles | Passed |
| Full TypeScript suite | 2,564 passed **before** the web part was added. **Not run since** |

There is no ESLint in this repository. The desktop installer was not built.

## 8. Review and fixes

Two reviewers (security, correctness), each checked by a second one that tried to refute the
findings. All 16 held up. **4 are fixed, 12 are open.** Migration 17 isn't applied anywhere, so the
open ones can be fixed in place. Do that before applying it.

| # | Finding | Severity | State |
| --- | --- | --- | --- |
| SEC-1 | Endless interim (1xx) answers got past the 16 KB limit and used the worker's CPU | Medium | Fixed: every byte received counts |
| SEC-5 | A `Retry-After` in the year 9999 overflowed an integer and lost the result | Low | Fixed: at most a day |
| SEC-4 | A project name could put its own link in a Google event's description | Low | Fixed: escaped. No test yet |
| web-1 | Old Figma details stayed under a link whose address changed | Low | Fixed. No test yet |
| SEC-2, webhook-1 | Webhooks are claimed once a run, 5 per address and 40 in all, oldest first. One workspace's backlog delays everyone's, and one webhook gets 5 events a minute. Slack's queue is unfair the same way | Medium | **Open.** Rank by workspace in both claim functions; claim again, no more than can start at once, until the deadline, which `deliverWebhooks` must be given |
| cal-1 | One date outside the years 1000–9999, set through the API, stops the calendar sync of everyone who sees that item | Medium | **Open.** Limit `i.day` in `private.calendar_items` to 1900-01-01 – 9999-12-30, for linked items too |
| figma-1 | Someone without access to a file marks it unavailable for everyone | Medium | **Open.** `mark_figma_file_unavailable` must only act for the connection the details came from |
| SEC-3 | A removed admin's webhook keeps sending, and nothing shows who added it. `integrations.md` wrongly says a member who leaves gets nothing more | Low | **Open.** Don't pause it by itself. Show who added it, mention it when removing an admin, correct the guide |
| cal-2 | A lost answer from Google followed by an opposite change leaves an event behind, or leaves one out | Low | **Open.** Let `calendar_sync_plan` mark what it hands out as pending, and keep "being added" apart from "being changed" |
| cal-3 | One event Google always refuses slows that calendar to hourly | Low | **Open.** Remember the refused hash, only for a 400 |
| cal-4 | Ten calendars a run, idle ones included | Low | **Open.** Claim until none is due or the deadline passes |
| token-1 | Parallel requests compete for one token refresh; the losers wait a minute | Low | **Open.** Share one refresh per `useConnection` |
| delivery-1 | After a run dies, its delivery can still go to a channel paused meanwhile | Low | **Open.** End lapsed rows of paused or disconnected destinations in `expire_integration_leases`; require an active route when claiming |
| events-1 | An event is lost without a warning while a member's role is being changed | Low | **Open.** Plain `for key share` with a 500 ms `lock_timeout` |
| web-2 | A failed connection isn't shown when its page was left meanwhile | Low | **Open.** Use `notifyProblem`, and put the answer back after a network failure |

## 9. Limits and what still needs doing

**Live checks, none done yet.** They need the owner's provider apps and secrets, and the go-ahead to
change the hosted project:

1. Migration 17 on `studio-pulse-dev`; then Supabase's security and performance advisors.
2. The Edge runtime: that `Deno.resolveDns`, `Deno.connect` and `Deno.startTls` work in deployed
   functions. The webhook sender depends on them and has only run against a fake network.
3. A real cron run with status 200, and the reminder worker still running beside it.
4. A webhook to a real receiver: signature, a retry after a 500, a refused private address.
5. Slack: install, a channel message, linking a member, a direct message, removing the app in Slack.
6. Google: consent, calendar, events added, moved and removed, a refresh after an hour, disconnecting.
7. Figma: connect within its 30-second code lifetime, file details, and **the token refresh address**:
   Figma's reference and changelog disagree (`/v1/oauth/refresh`, used here, or `/v1/oauth/token`).
8. Two requests at once on real PostgreSQL. PGlite runs one query at a time, so claims, token
   refreshes and the limits have only been tested in sequence.

**Known limits** are in [integrations.md](integrations.md#known-limits).

**Left out on purpose:** a desktop interface, incoming webhooks, Slack commands, private channels,
two-way calendar sync, Figma thumbnails and comments.

## 10. Security-sensitive code to review independently

| What | Where | Look for |
| --- | --- | --- |
| Where webhooks may go | `packages/database/src/integrations.ts` (`normalizeWebhookUrl`), `server/integrations/destination.ts`, `network.ts` | An address that reaches something internal; a gap between the check and the connection; header injection |
| Encryption | `server/integrations/crypto.ts`, `tokenContext` in `tokens.ts`, `webhookContext` in `webhooks.ts` | A ciphertext that opens in another row; a repeated nonce; a wrong key accepted |
| OAuth | `connect` and `complete` in `api.ts`, `begin_`/`take_integration_authorization`, `apps/web/src/lib/integrationReturn.ts` | A state used twice, late or by someone else; a code left in the address or a log |
| Tokens | `tokens.ts`, `read_`/`store_integration_token`, `integration_revocations` | Two refreshes at once; a token used after disconnecting; one that is never withdrawn |
| The member behind a request | `createIntegrationApi` in `api.ts`, `private.require_member` | Trust in anything the browser sends |
| The worker's caller | `worker.ts`, `authorize_automation_worker` | A way in without the scheduler's key |
| Grants and policies | Migration 17, lines from `create policy` and from `revoke execute` | A client that reads a secret, or a function that isn't `service_role` only |
| Slack identity | `exchangeSlackSignIn` in `slack.ts`, `link_slack_member` | Linking someone else's account, or one from another Slack workspace |
| What is sent out | `private.record_integration_event`, `webhookBody`, `slackMessages.ts`, `calendar_items` | Descriptions, notes, e-mail addresses, private notes or another person's time |

## 11. Phase 4C audit checklist

**Database**
- [ ] Migration 17 applies to a copy of `studio-pulse-dev` with real data, and 1–16 are untouched.
- [ ] As `anon`, a member, an admin, a removed member and an owner of *another* workspace: each public
      table and all 32 functions. Only the documented access works.
- [ ] No client role can read anything in `private`.
- [ ] A save of a task, project, milestone, deliverable and notification still works when the outbox
      fails (for example with an insert on `private.integration_events` made to raise).
- [ ] Bulk changes of a few hundred tasks: the time the triggers add is acceptable.
- [ ] Two real connections claim deliveries, refresh one token and add the last allowed webhook at the
      same time. Nothing is done twice.

**Webhooks**
- [ ] Try the address rule with your own list: decimal, octal and hexadecimal IPs, trailing dots,
      punycode, IPv6 forms, names that resolve to internal addresses, DNS that changes its answer.
- [ ] A receiver that never answers, sends endless headers, redirects, or closes early.
- [ ] Verify a signature with a Standard Webhooks library, also during the 24 hours after a new secret.
- [ ] Seven tries at the documented times; `410` and three failed events pause; resending works.

**Connections**
- [ ] A state that is reused, expired, from another member or from another workspace is refused.
- [ ] Declining, closing the tab and pressing Back leave no half-made connection.
- [ ] After disconnecting, leaving, removal or a role change, nothing more is sent.
- [ ] Access withdrawn at the provider shows **Connect again**, and reconnecting keeps the choices.
- [ ] Changing the encryption key as documented loses nothing.

**Slack, Google and Figma, live**
- [ ] The seven provider checks in §9.
- [ ] Two members with different calendars and choices don't see each other's.
- [ ] A task whose date changes many times has one event, on the right day, in calendars set to
      `Pacific/Kiritimati` and `America/Los_Angeles`.

**Privacy**
- [ ] Capture one of each webhook, Slack message and calendar event, and compare them with
      [privacy.md](privacy.md#integrations-phase-4b).
- [ ] Function logs hold counts and codes only.
- [ ] The web and desktop bundles hold no provider secret (`npm run check:secrets`).

**Regression**
- [ ] The full test suites, and reminders and summaries still arriving with both jobs running.
- [ ] Tracking, sync, projects and client reports with the `integrations` function not deployed.
- [ ] Settings › Integrations with a keyboard, a screen reader, at 390 px and in both themes.

## 12. Deployment

In this order, each step with the owner's go-ahead: apply migration 17; create the provider apps
(owner); set the secrets (owner); deploy both functions; run the scheduler SQL; merge to `main`, which
deploys the web app. Commands and settings: [integrations.md](integrations.md#set-it-up).

To back out, unschedule `studio-pulse-integrations`. Reminders keep running, and the tables can stay.
