# Phase 4B implementation plan: external integrations

Branch: `feat/phase-4b-integrations`, worktree `studio-pulse-phase4b`.
Base: `main` at `8b9fdfd`, which includes Phases 1–4A. Written 26 December 2026, before any code
changed.

The scope is the Phase 4B handoff brief. The brief also refers to a longer "previously established"
Phase 4B specification. That document is not in the repository or on the build machine, so every
decision that goes beyond the brief is written down here and can be reconciled with it later.

## Audit: what exists and is reused

- **Phase 4A is committed** and contained in `main`. The 16 migrations are applied and are not edited.
- **No provider integration exists.** `project_resources` stores links with a kind (`figma`,
  `github`, …). Nothing is fetched from them.
- **Scheduler.** `pg_cron` and `pg_net` call an Edge Function each minute with a limited key kept in
  Vault. `public.authorize_automation_worker` checks its hash. The integration worker is a second
  function with its own cron job and the same key check, so a slow provider cannot delay reminders.
- **Outbox.** `private.automation_jobs` has claims, leases, attempts, capped backoff and fixed error
  codes. The integration queue follows the same pattern in its own tables: its retry schedule is
  longer, and one event fans out to several destinations.
- **Notifications.** Reminders, assignments and summaries already become rows in
  `public.notifications` after preferences and quiet hours. Slack direct messages are sent from
  those rows. No reminder or summary logic is written twice.
- **Events.** `public.project_activity` already records project status, milestone and deliverable
  changes. It is the source of those events. Tasks need their own trigger, because a task can have
  no project and the feed only records completions.
- **Authorization.** `private.has_workspace_role`, `private.is_workspace_member` and the rule for
  who may edit a resource.

## Data model: one additive migration, `20261226090000_integrations.sql`

| Table | Holds | Who reads | Who writes |
|---|---|---|---|
| `public.integration_connections` | One row per workspace (Slack) or per member (Google Calendar, Figma): status, error code, label | Slack: members. Personal: that member | Edge functions |
| `private.integration_tokens` | Encrypted provider tokens | Nobody | Edge functions |
| `private.integration_authorizations` | OAuth states: hash, encrypted PKCE verifier or nonce, ten-minute expiry | Nobody | Edge functions |
| `private.integration_revocations` | Encrypted tokens waiting to be revoked at the provider | Nobody | A trigger |
| `public.webhook_endpoints` | Name, address, events, optional project, paused state | Owners and admins | Created by an Edge function; owners and admins edit and delete |
| `private.webhook_secrets` | Encrypted signing secrets: current, and previous for 24 hours | Nobody | Edge functions |
| `public.slack_routes` | Channel, events, optional project | Owners and admins | Owners and admins |
| `public.slack_links` | A member's verified Slack user and the notices to send them | That member | Edge function creates; the member edits and deletes |
| `public.calendar_sync_settings` | What a member puts in their calendar | That member | That member |
| `private.calendar_syncs`, `private.calendar_links` | The calendar ID, and one row per event | Nobody | Edge functions |
| `public.figma_files` | File name, type and last edit of a linked file | Members | Edge functions |
| `private.integration_events`, `…_deliveries`, `…_attempts` | The outbox | Owners and admins, through a function | Triggers and Edge functions |

## Events

Eighteen event types cover projects (created, status), tasks (created, assigned, status, completed,
due date, deleted), milestones and deliverables (created, status, rescheduled, archived, restored).

- An event is stored only when an active webhook or Slack channel wants it.
- It holds a snapshot: IDs, titles, statuses, dates and display names. It never holds descriptions,
  notes, comments, email addresses or tracked time.
- A move to Done sends `task.completed`, not `task.status_changed` as well.
- A failure while recording an event never fails the member's own save. It becomes a warning that
  holds only the SQLSTATE.

## Security decisions

- **Tokens** are encrypted in the Edge functions with AES-256-GCM. The key is an Edge secret that
  the database never sees. The associated data ties a ciphertext to its owner and purpose, so
  copying it to another row makes it unreadable.
- **OAuth states** are random and single-use. They expire after ten minutes, are stored only as a
  hash, and are tied to the member who started. The callback must be completed by the same
  signed-in member, which prevents a connection being planted in someone else's account.
- **PKCE** (S256) is used for Google and Figma. It is not used for Slack: turning it on there makes
  the app a public client, and that cannot be undone.
- **Webhook destinations** must be `https` on port 443 with a public DNS name. The worker resolves
  the name itself, refuses the destination if any address is not public, and connects to the address
  it checked, so a DNS answer that changes afterwards has no effect. Redirects are not followed.
- **Signatures** follow Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature`).
  The same ID is sent on every retry.
- **Response bodies** are never stored, logged or shown.

## Provider decisions

- **Slack** is connected once per workspace, by an owner or admin, with `chat:write`,
  `chat:write.public` and `channels:read`. Only public channels are listed. A member links their own
  Slack account through Sign in with Slack, so nobody can direct another person's reminders.
  Personal notices are sent as direct messages, never to a channel.
- **Google Calendar** is personal and uses only `calendar.app.created`. Studio Pulse sees no
  calendar except the one it creates. Deadlines are all-day events, because Studio Pulse dates have
  no time, so they cannot move between time zones. The sync compares what should be there with what
  it last wrote, and gives each event an ID derived from the task or milestone, so a repeated run
  cannot create a second event.
- **Figma** is personal and uses only `file_metadata:read`. Details are fetched when a member asks,
  with that member's own access. Only the name, type and last edit are stored.

## Order of work

1. Migration, typed schema, database tests.
2. Edge code: encryption, address checks, signing, providers, the `integrations` function and the
   `integration-worker` function, tested against the real migrations with mocked providers.
3. Web app: Settings › Integrations, and Figma details in a project's Resources.
4. Adversarial review, full regression, documentation and the Phase 4C handoff.

## Not in this phase

A desktop interface, incoming webhooks or Slack commands, private Slack channels, two-way calendar
sync, Figma thumbnails, comments or webhooks, and Phase 5.
