# Integrations (Phase 4B)

Studio Pulse can send signed webhooks, post in Slack, keep a Google calendar of deadlines and read
the details of linked Figma files. Everything is managed in the team workspace under
**Settings › Integrations**. The desktop app is unchanged.

Nothing here works until an operator has done [the setup](#set-it-up). Until then the page says so,
and the rest of Studio Pulse behaves as before.

| Integration | Belongs to | Who sets it up | What it does |
| --- | --- | --- | --- |
| Webhooks | The workspace | Owners and admins | Sends chosen events to an address, signed, with retries |
| Slack channels | The workspace | Owners and admins | Posts chosen events in public channels |
| Slack messages | One member | That member | Sends their own Studio Pulse notifications as direct messages |
| Google Calendar | One member | That member | Keeps deadlines in a calendar of its own |
| Figma | One member | That member | Reads the name, type and last edit of linked files |

## How it is built

```text
web app ── tables under RLS ───────────────► Postgres
   │                                            │ triggers write events and deliveries
   └─ integrations (Edge function) ────────────►│
        connect, webhook secrets, tests         │
                                                ▼
pg_cron, each minute ─► integration-worker (Edge function) ─► webhooks, Slack, Google, Figma
```

- **`integrations`** is called by signed-in members, for whatever needs a secret. It asks Supabase
  Auth who the caller is, and the database checks their role again.
- **`integration-worker`** is called each minute with the same limited key as the reminder worker.
  It has its own cron job, so a slow provider can't hold up reminders.
- **A failure stays here.** Recording an event can't make a member's save fail. The worker's parts
  (webhooks, Slack, calendars, Figma) run separately: one failing doesn't stop the others.
- The source is `server/integrations`. The database part is migration 17,
  `supabase/migrations/20261226090000_integrations.sql`.

## Set it up

Do these in order. Only steps 1–4 are needed for webhooks. Add the providers you want afterwards,
one at a time.

### 1. Before you start

- The reminder worker is installed as in [automation.md](automation.md#deployment): the integration
  scheduler uses its Vault secrets.
- You know the web app's address, for example `https://workspace.example.com/`.

### 2. Apply migration 17

As in [supabase.md §2](supabase.md#2-apply-the-migrations). Applying it changes nothing that
members see except that Settings › Integrations opens.

### 3. Set the secrets and deploy

Set these as **Edge function secrets** (Supabase dashboard › Edge Functions › Secrets, or
`supabase secrets set`). Never put them in the web app's or desktop app's build variables, in a
`VITE_` variable or in the repository.

| Name | Needed for | Value |
| --- | --- | --- |
| `STUDIO_PULSE_WEB_URL` | Everything | The web app's address. `https`, or `http://localhost` for development. A missing slash at the end is added |
| `INTEGRATIONS_ENCRYPTION_KEY` | Everything | 32 random bytes in base64. Encrypts every stored token and signing secret |
| `INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS` | [Changing the key](#change-the-encryption-key) | The key before it. Normally unset |
| `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` | Slack | From your Slack app |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google Calendar | From your Google Cloud OAuth client |
| `FIGMA_CLIENT_ID`, `FIGMA_CLIENT_SECRET` | Figma | From your Figma OAuth app |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided by Supabase.

This makes an encryption key and puts it on the clipboard without showing it:

```powershell
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b) | Set-Clipboard
```

Keep a copy in a password manager. If the key is lost, every connection has to be made again and
every webhook needs a new signing secret.

Build and deploy the two functions. `supabase/config.toml` holds their authentication modes:
`integrations` checks the caller's sign-in, `integration-worker` checks the scheduler's key itself.

```powershell
npm run build:automation
```
```powershell
npm run check:secrets -- supabase/functions/integrations supabase/functions/integration-worker
```
```powershell
supabase functions deploy integrations --project-ref <project-ref>
```
```powershell
supabase functions deploy integration-worker --project-ref <project-ref> --no-verify-jwt
```

Without the CLI, build with `-- --connector` and deploy through the Supabase connector, as
[automation.md](automation.md#deployment) describes. Set `verify_jwt` to true for `integrations` and
to false for `integration-worker`.

### 4. Start the schedule

Run [`supabase/integrations/install-scheduler.sql`](../supabase/integrations/install-scheduler.sql)
in the SQL editor. After two minutes run
[`verify-scheduler.sql`](../supabase/integrations/verify-scheduler.sql): the newest responses should
have status 200.

Then add a webhook under Settings › Integrations and choose **Send a test**.

### 5. Slack

1. Create an app at [api.slack.com/apps](https://api.slack.com/apps), from scratch, in your Slack
   workspace.
2. **OAuth & Permissions › Redirect URLs:** add the web app's address exactly, with the slash at the
   end.
3. **Bot token scopes:** `chat:write`, `chat:write.public`, `channels:read`.
4. **User token scopes:** `openid`. Members use it to link their own account.
5. Leave **token rotation** and **PKCE** off. Neither can be turned off again. PKCE would make the
   app a public client. With rotation, two Studio Pulse workspaces connected to one Slack workspace
   would invalidate each other's token.
6. Set `SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET`.
7. To connect Slack workspaces other than the one the app was made in, turn on public distribution.

### 6. Google Calendar

1. In a Google Cloud project, enable the **Google Calendar API**.
2. Set up the OAuth consent screen with the one scope
   `https://www.googleapis.com/auth/calendar.app.created`. The Cloud Console shows whether Google
   treats it as sensitive, in which case an app for external users needs verification.
3. Create an OAuth client of type **Web application**. Add the web app's address as an authorised
   redirect URI, with the slash at the end.
4. **Publish the app.** While it is in *Testing*, Google ends every connection after seven days.
5. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

### 7. Figma

1. Create an OAuth app in Figma's developer settings, owned by your team or organisation.
2. Add the web app's address as a redirect URL, with the slash at the end.
3. Choose the one scope `file_metadata:read`.
4. Publish it as **private** for your own organisation. A public app has to be reviewed by Figma.
5. Set `FIGMA_CLIENT_ID` and `FIGMA_CLIENT_SECRET`.

## Webhooks

An owner or admin gives each webhook a name, an address, the events it wants and, if they like, one
project. A workspace can have 20.

### The request

```http
POST /studio-pulse HTTP/1.1
Host: example.com
Content-Type: application/json; charset=utf-8
User-Agent: Studio-Pulse-Webhooks/1.0
webhook-id: 6f0c0d0e-5a53-4d0c-9f0b-3f3f0c0a2b11
webhook-timestamp: 1798286400
webhook-signature: v1,K5oZfzN95Z9UVu1EsfQmfVNQhnkZ2pj9o9NDN/H/pI4=
```
```json
{
  "type": "task.status_changed",
  "timestamp": "2026-12-26T12:00:00.000Z",
  "workspaceId": "…",
  "data": {
    "task": {
      "id": "…", "title": "Homepage draft", "status": "in_review", "priority": "high",
      "dueDate": "2027-01-08", "assignee": { "id": "…", "name": "Ana" }
    },
    "change": { "from": "in_progress", "to": "in_review" },
    "project": { "id": "…", "name": "Fable rebrand", "status": "active" },
    "actor": { "id": "…", "name": "Ben" }
  }
}
```

- `data` has `task`, `milestone`, `deliverable` or only `project`, by the kind of event.
- `project`, `assignee`, `actor` and the dates can be `null`.
- `change` holds the value before and after, in `*.status_changed`, `*.rescheduled` and
  `task.due_date_changed`. `task.completed` and `task.assigned` don't have it.
- Values are as they were when it happened, not when it was sent.
- Descriptions, notes, comments, e-mail addresses and tracked time are never included.
- Ignore fields you don't know: new ones may be added.

| Events | When |
| --- | --- |
| `project.created`, `project.status_changed` | |
| `task.created`, `task.assigned`, `task.status_changed`, `task.completed`, `task.due_date_changed`, `task.deleted` | A move to Done sends `task.completed` only |
| `milestone.created`, `.status_changed`, `.rescheduled`, `.archived`, `.restored` | |
| `deliverable.created`, `.status_changed`, `.rescheduled`, `.archived`, `.restored` | |
| `webhook.test` | Someone chose **Send a test**. `data` holds only `actor` |

### Check the signature

Requests follow [Standard Webhooks](https://www.standardwebhooks.com/), which has libraries for most
languages. By hand:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

/** `body` is the raw request text, before any JSON parsing. */
export function isFromStudioPulse(secret, headers, body) {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false; // an old request, sent again
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest();
  return headers['webhook-signature'].split(' ').some((part) => {
    const [version, value = ''] = part.split(',');
    const given = Buffer.from(value, 'base64');
    return version === 'v1' && given.length === expected.length && timingSafeEqual(given, expected);
  });
}
```

The secret is shown once, when the webhook is made. **New signing secret** replaces it. For 24 hours
requests then carry two signatures, one for each secret, so nothing is refused while you change it.
Only the secret before the current one is kept: another new secret within those 24 hours ends the
older one at once.

### Answer, retries and repeats

- Answer with any `2xx` within 10 seconds, and do slow work afterwards. The answer's body is ignored
  and never stored.
- Anything else is tried again after 1 minute, 5 minutes, 30 minutes, 2, 6 and 12 hours: seven tries
  in all. A longer `Retry-After` is respected, up to 12 hours.
- **The same event can arrive twice**, for example when your answer was lost. Its `webhook-id` is the
  same each time, so remember the ones you have handled.
- Events can arrive out of order. Use `timestamp`.
- `410 Gone` pauses the webhook. So do three events in a row that failed every try. The page says
  why, and **Resume** starts it again. Events from while it was paused aren't sent, and neither is
  what was still waiting for a try when it was paused. Those can be sent again one by one under
  **Deliveries**.
- **Deliveries** lists the last 50 with their result, kept for 30 days. A finished one can be sent
  again.
- A webhook gets at most five requests at the same time, not counting a test you send. Several
  webhooks with the same address add up, to at most ten.
- **A webhook belongs to the workspace, not to who added it.** It keeps sending when that person
  leaves or stops being an admin. The page then says so. Pause it, change its address or give it a
  new signing secret if they could still read what arrives or knew the secret.

### Where a webhook may point

Only at `https` on port 443, at a public DNS name. Not at an IP address, a port, a name such as
`localhost` or `*.internal`, or an address with a user name in it. The worker looks the name up
itself, refuses it when any answer isn't a public address, and connects to the very address it
checked, so changing the DNS record afterwards doesn't help. It doesn't follow redirects.

An event refused because the address isn't public isn't tried again, and it counts towards the three
failures that pause the webhook.

## Slack

**Channels.** Each one gets chosen events from one project or all of them. Only public channels can
be chosen, so everyone in that Slack workspace can read what is posted. A message names the person,
the item, its project and what changed, with a link that needs a Studio Pulse sign-in.

**Direct messages.** A member links their account through Sign in with Slack, which proves it is
theirs: nobody can send another person's reminders somewhere else. They then choose kinds of
notices. Messages are made from the notifications that already exist, so the rules, times, quiet
hours and summaries of [automation.md](automation.md) apply without a second set.

**When something goes wrong.**
- Slack asking to slow down delays only the messages for that Slack workspace.
- A channel that was archived, deleted or made private is stopped, with the reason on the page.
- Withdrawn access marks the connection **Connect again**. Channels and links are kept, and used
  again if the same Slack workspace is connected.
- Messages wait for a day at most. Newer ones go out once Slack is connected again. Older ones are
  never sent, and a channel's **Deliveries** shows that.
- Slack has no way to recognise a repeated message. If its answer is lost, a message can appear
  twice.

## Google Calendar

- Studio Pulse makes one calendar, "Studio Pulse – *workspace*", and has no access to any other.
- Nothing is added until the member saves what they want: their tasks, every task or none;
  milestones or not; all projects or some (up to 200).
- Open tasks with a deadline and unfinished milestones with a date become **all-day events**. Studio
  Pulse's dates have no time, so an event is on the same day in every time zone.
- Something more than 30 days overdue isn't added. An event that is already there stays while its
  task or milestone is open.
- A date before 1900 or after 9999 is ignored, because a calendar can't show it.
- A changed date moves the event. Finishing, deleting, archiving or unassigning removes it. Changes
  show up within a few minutes.
- Each event's ID is worked out from the task or milestone, and each change is noted before it is
  sent. A run that is repeated after a crash or a lost answer finds the event it already made,
  doesn't add another, and removes it if it isn't wanted any more.
- A new event that Google won't accept is left out, and one that is already there stays as it was,
  until its task or milestone changes. The others go on.
- It goes one way. An event moved in Google moves back the next time its task changes. One deleted
  in Google stays away until then. A calendar deleted in Google is made again within a day, with
  everything in it; to stop that, disconnect, or choose no tasks and no milestones.
- Disconnecting, or leaving the workspace, stops the updates and withdraws Studio Pulse's access.
  The calendar stays in Google for the member to keep or delete.
- The exception: someone who also connected Google Calendar in another Studio Pulse workspace. The
  access is then only deleted here, because withdrawing it could end the other connection too. If
  that was a different Google account, they should remove Studio Pulse in this account's Google
  settings. Slack is the same when two Studio Pulse workspaces use one Slack workspace.

## Figma

A project's Resources tab already holds Figma links. Someone who connected Figma can ask for a
linked file's details: its name, what kind of file it is and when it was last edited. Everyone who
can see the project then sees them. They are read again about every six hours, with the same
person's access.

Studio Pulse asks only for `file_metadata:read`. It can't read what is in a file, comment on it or
change it. Disconnecting removes the details that were read with that member's access; the links
stay. Figma offers apps no way to withdraw access, so members do that in their Figma settings.

## Security

- **Tokens and signing secrets** are encrypted in the Edge function (AES-256-GCM) before they are
  stored in tables no client can read. The database never has the key. Each ciphertext is bound to
  its owner and purpose, so one copied to another row can't be opened.
- **Connecting** uses a random state that works once, for ten minutes, for the member who started
  it, plus PKCE at Google and Figma. The code is taken out of the address bar before anything else
  runs.
- **Roles.** Only owners and admins see or change webhooks and Slack channels. A personal connection
  is visible to its member alone. All of it is enforced by RLS and in each function.
- **Leaving.** A member who leaves gets no more direct messages or calendar changes, and their
  connections are removed. Webhooks and Slack channels belong to the workspace and go on, whoever
  added them.
- **Logs** hold counts and fixed error codes. No address, title, token, name or answer from a
  provider.

What leaves Studio Pulse, and for whom, is in
[privacy.md](privacy.md#integrations-phase-4b).

## Operate it

### Change the encryption key

1. Set `INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS` to the current key and `INTEGRATIONS_ENCRYPTION_KEY`
   to a new one.
2. Everything still opens. Each secret is encrypted again with the new key when it is next used.
3. Secrets that aren't used keep the old key, for example those of a paused webhook. This counts the
   secrets by key, naming each key by a fingerprint. Once one row is left in each table, remove the
   previous key. To move a webhook that isn't used, choose **Send a test**, which works while it is
   paused too.

```sql
select 'tokens' as what, split_part(secret, '.', 2) as key, count(*) from private.integration_tokens group by 2
union all
select 'webhooks', split_part(secret, '.', 2), count(*) from private.webhook_secrets group by 2;
```

### Stop it

- Everything: `select cron.unschedule('studio-pulse-integrations');`. Reminders go on. Events keep
  collecting, so members should pause webhooks and channels if it will be long. Slack messages older
  than a day are dropped when the schedule runs again.
- One provider: remove its two secrets, so nobody can connect it, and set its connections aside.
  Removing the secrets alone doesn't stop a connection whose token still works, and Slack's doesn't
  expire. Afterwards each has to be connected again; choices and channels are kept.

```sql
-- 'slack', 'google_calendar' or 'figma'
update public.integration_connections set status = 'needs_reconnect' where provider = 'slack' and status = 'active';
```

### When something doesn't work

| What you see | Why |
| --- | --- |
| "Integrations need the latest database update" | Migration 17 isn't applied |
| "Studio Pulse couldn’t reach its integrations service" | Offline, or the `integrations` function isn't deployed. A browser can't tell the two apart |
| "Integrations aren’t set up on this server yet" | `STUDIO_PULSE_WEB_URL` or `INTEGRATIONS_ENCRYPTION_KEY` is missing or malformed. The function's log says which |
| A provider says **Not set up** | Its client ID or secret is missing |
| The provider shows a redirect error | Its redirect URL isn't exactly `STUDIO_PULSE_WEB_URL` with the slash at the end |
| Webhooks stay **Waiting** | The schedule isn't running: `verify-scheduler.sql` |
| Google asks to connect again every week | The Google app is still in *Testing* |

## Known limits

- Only public Slack channels, and about the first 5,000 of them. Slack installs for a whole
  Enterprise organisation are refused.
- A link in a Slack message opens the workspace last chosen in that browser.
- Connecting Google again with another account makes a new calendar there. The old one stays.
- Figma gives an app one access token per person. Someone who connects Figma in two Studio Pulse
  workspaces may have to connect one of them again.
- A run handles at most about 200 webhook and 200 Slack deliveries, for all workspaces together,
  because an Edge function gets little processor time. The rest goes out a minute later.
- There is no desktop interface, no incoming webhook and no Slack command.
