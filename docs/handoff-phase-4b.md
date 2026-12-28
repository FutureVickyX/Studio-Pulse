# Phase 4B: integrations — handoff to Codex for the Phase 4C audit

Branch `feat/phase-4b-integrations`, based on `main` at `8b9fdfd`. Date: 27 December 2026.
Implemented by Claude Code and merged into `main` on 28 December 2026. Finished and reviewed, except
for the live checks in §9.

> **Status on `studio-pulse-dev`, 28 December 2026.** Migration 17 is applied, so its file is frozen:
> fixes go in a new migration. Both Edge functions are deployed (version 1), the first two secrets in
> §4 are set and the scheduler runs every minute. Webhooks can be used; none has been sent to a real
> receiver yet. Slack, Google Calendar and Figma wait for the owner's apps, and every provider answer
> in the tests is made up. §9 lists the live checks still to do.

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
| Web | `apps/web/src/views/settings/integrations/` (new, 5 files), `lib/integrations.ts`, `lib/integrationReturn.ts` (new), `main.tsx`, `app/workspace.tsx`, `lib/router.ts`, `lib/errors.ts`, `lib/format.ts`, `views/settings/SettingsView.tsx`, `views/project/ResourcesTab.tsx`, `styles/settings.css` |
| Build | `scripts/build-automation-worker.mjs` (builds three functions), `scripts/supabase/secret-scan.mjs` (allows the two new server bundles the same known mentions), `tsconfig.json`, `.gitignore` |
| Tests | `tests/integration/supabase/integration-{connections,webhooks,slack,calendar}.test.ts`, `tests/integration/support/integrations.ts`, `tests/unit/integrations/` (4 files), `tests/unit/web/integrations.test.ts` (new); `privileges.test.ts`, `anon.test.ts`, `secret-scan.test.ts`, `analytics-api.test.ts`, `getting-started.test.ts`, `sidebar-view.test.ts` (extended) |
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
  SQLSTATE. It can wait for a role change or a removal in the same workspace, for at most half a
  second.
- The worker is a separate function with a separate cron job. Its parts run side by side and report
  on their own.
- Claims last three minutes. A run that dies leaves its work to the next one, except what was meant
  for a destination that was paused or disconnected since.
- Work is claimed only when it can start, and the workspace with the least under way comes first. A
  backlog, a slow address or a Slack workspace that asks to slow down holds up nobody else.
- The web app's other pages never call the `integrations` function.

## 7. Test results

Run locally on 27 December 2026 on the committed code, except Rust. Provider answers are made up;
nothing ran live.

| Check | Result |
| --- | --- |
| TypeScript, 8 projects | Clean |
| Full TypeScript suite, unit and integration | 108 files, 2,628 passed, none failed |
| Rust: `cargo clippy --all-targets -- -D warnings`, `cargo test` | Clean; 459 passed, 12 ignored. Run on 26 December; no Rust file differs from `main` |
| Production builds: web, desktop interface, 3 Edge functions; secret scans of the web and Edge bundles | Passed |
| Ten of the fixes in rounds 2 and 3 of §8, undone one at a time | Its test failed each time |
| Settings › Integrations in a browser, with a made-up server: light, dark, phone width, a lost connection | Works |

There is no ESLint in this repository. The desktop installer was not built.

## 8. Review and fixes

Three rounds, each by two reviewers and a second reader who tried to refute every finding, by running
the code where possible. **Everything that held up is fixed**, with a test unless the table says
otherwise.

**Round 1**

| # | Finding | Severity | Fix |
| --- | --- | --- | --- |
| SEC-1 | Endless interim (1xx) answers got past the 16 KB limit and used the worker's CPU | Medium | Every byte received counts |
| SEC-2, webhook-1 | One workspace's backlog delayed everyone's webhooks and Slack messages, and one webhook got 5 events a minute | Medium | Both claims rank by workspace; `drain` in `services.ts` claims what can start at once, until nothing is due or the run ends |
| cal-1 | One impossible date, set through the API, stopped the calendar sync of everyone who sees that item | Medium | `private.calendar_items` ignores dates outside 1900–9999. Slack messages show a date a calendar can't hold as it is stored |
| figma-1 | Someone without access to a file marked it unavailable for everyone | Medium | Only the member whose access the details came from can do that |
| SEC-3 | Nothing showed who added a webhook that goes on after they leave | Low | The page shows it, and says when that person left or isn't an admin any more. The guides say what goes on |
| SEC-4 | A project name could put its own link in a Google event's description | Low | Escaped |
| SEC-5 | A `Retry-After` in the year 9999 overflowed an integer and lost the result | Low | At most a day |
| web-1 | Old Figma details stayed under a link whose address changed | Low | The cached details are dropped with the change |
| cal-2 | A lost answer from Google, then an opposite change, left an event behind or left one out | Low | `calendar_sync_plan` marks each change before it is sent |
| cal-3 | One event Google always refuses slowed that calendar to hourly | Low | A 400 is remembered for that content, and not asked again |
| cal-4 | Ten calendars a run, idle ones included | Low | Claims until none is due |
| token-1 | Parallel requests competed for one token refresh; the losers waited a minute | Low | They share one refresh |
| delivery-1 | After a run died, its delivery could still go to a channel paused meanwhile | Low | `expire_integration_leases` ends it |
| events-1 | An event was lost without a warning while a member's role was being changed | Low | It waits for up to half a second. **No test:** needs two connections (§9) |
| web-2 | A failed connection wasn't shown when its page was left meanwhile | Low | A notice, and the next visit goes on. Checked in a browser |

**Round 2**, on the fixes of round 1

| Finding | Severity | Fix |
| --- | --- | --- |
| Claiming took 4 to 15 seconds with 1,000 to 2,000 deliveries due, when the table's statistics were old | High | The ranking is worked out once (`materialized`). Measured since, in PGlite: 0.3 s with 8,000 due. No permanent test |
| After Slack asked to slow down, the same run kept posting | Medium | The workspace's messages wait until the refused ones are due |
| A long Slack backlog had no limit per run | Medium | `RUN_LIMIT` |
| `drain` could stop early when a claim was slower than the work | Low | It stops only when nothing was under way before the claim |
| A message on its way while Slack was disconnected could be sent after reconnecting | Low | Skipped |
| A channel chosen twice got two messages at a time | Low | One message, each event once |
| People without a linked account made the worker ask for a negative number of messages | Low | Grouped as one |
| Two Slack claims at the same moment could mix up a channel's order | Low | One claim at a time. **No test:** needs two connections (§9) |
| A calendar that couldn't be made could appear later, empty | Low | Marks are dropped while there is no calendar |
| A network failure while the page was open was forgotten when leaving it; the list of members could be old | Low | Kept for the next visit; read again. Checked in a browser |
| "Five requests at a time" didn't mention tests | Low | Guide corrected |

**Round 3**, on the fixes of round 2 and on whether the guides match the code

| Finding | Severity | Fix |
| --- | --- | --- |
| After the encryption key was lost or changed, making a new signing secret as documented stopped the webhook for a day | Medium | A previous secret that can't be read is left out |
| The guide's way to stop one provider didn't stop it | Medium | Guide corrected, with the SQL |
| Slack messages were given up after seven requests to slow down | Low | Being told to wait costs no try |
| An event for a channel chosen twice could be split over two messages | Low | Both stay in one |
| Eleven statements in `integrations.md` and `privacy.md` were incomplete or wrong, and one promise had no test | Low | Corrected, tested |

## 9. Limits and what still needs doing

**Live checks.** The first and third are done. 2 and 4 need a signed-in owner and a webhook receiver,
and 5 to 7 need the provider apps:

1. **Done.** Migration 17 on `studio-pulse-dev`. The policies and functions that were there before are
   unchanged, and every table has RLS. The advisors list nothing unexpected: private tables without a
   policy (intended), the two functions meant for signed-in owners and admins, and unused indexes. In a
   transaction that was undone, an owner's project and task changes were recorded as events, and
   another account saw neither the webhook nor its history.
2. The Edge runtime: that `Deno.resolveDns`, `Deno.connect` and `Deno.startTls` work in deployed
   functions. The webhook sender depends on them and has only run against a fake network.
3. **Done.** Real cron runs answered with status 200, every part of the worker ran, and the reminder
   worker kept running beside it. There was nothing to send at the time.
4. A webhook to a real receiver: signature, a retry after a 500, a refused private address.
5. Slack: install, a channel message, linking a member, a direct message, removing the app in Slack.
6. Google: consent, calendar, events added, moved and removed, a refresh after an hour, disconnecting.
7. Figma: connect within its 30-second code lifetime, file details, and **the token refresh address**:
   Figma's reference and changelog disagree (`/v1/oauth/refresh`, used here, or `/v1/oauth/token`).
8. Two requests at once on real PostgreSQL. PGlite runs one query at a time, so claims, token
   refreshes, the limits and the half-second wait have only been tested in sequence.
9. A run with a few hundred deliveries in the deployed function. `RUN_LIMIT` in `services.ts` (200
   webhook and 200 Slack deliveries) is an estimate from Supabase's processor-time limit of about two
   seconds a request, which nobody has measured with this code.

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
- [ ] Time a claim with several thousand deliveries waiting and a month of finished ones, right after
      a bulk import (before autovacuum has analyzed the table).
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
- [ ] After disconnecting, leaving or being removed, nothing more goes to that member or their
      calendar. Webhooks and channels they added go on, and the page says who added each webhook.
- [ ] Access withdrawn at the provider shows **Connect again**, and reconnecting keeps the choices.
- [ ] Changing the encryption key as documented loses nothing.

**Slack, Google and Figma, live**
- [ ] The live checks in §9.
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

Done: migration 17, both functions, the first two secrets in §4, the scheduler, and the merge to
`main`, which deploys the web app. Still to do: the provider apps and their secrets (owner), one at a
time. The return address for every provider app is `https://pulse.wehmutstudio.com/`. Commands and
settings: [integrations.md](integrations.md#set-it-up).

To back out, unschedule `studio-pulse-integrations`. Reminders keep running, and the tables can stay.
