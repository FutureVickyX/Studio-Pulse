# Studio Pulse — Privacy

Studio Pulse measures **which of the apps you choose is in the foreground and for how long**, so
designers can see where their time goes. It is not employee monitoring. This page lists exactly
what it records, what it never records, and how you stay in control.

## What is recorded

For each stretch of time a tracked application is in the foreground, one record holds:

| Field | Example | Why |
| --- | --- | --- |
| Application id and display name | `adobe-photoshop`, "Adobe Photoshop" | Which tool |
| Start and end time (UTC) | `2026-10-13T09:15:00Z` | When |
| Active or idle | `active` | Separates working time from time away |
| Active and idle milliseconds | `2 400 000` | Totals |
| Device id | random UUID created on first launch | Distinguishes your computers |
| End reason | `appSwitch`, `becameIdle`, `sessionAway`… | Lets you audit how an interval ended |
| Project / task | empty until you attribute the session in the team workspace | Optional attribution, always manual |
| Sync status, revision | `pending`, `1` | Reliable upload when sync is on |
| Row created / last updated (UTC) | `2026-10-13T09:15:02Z` | Bookkeeping for checkpoints and sync |

Idle detection reads one number from Windows: **the time of your last keyboard or mouse input**
(`GetLastInputInfo`). It never sees which key you pressed or where you clicked.

Only applications you enable are recorded. When any other application is in the foreground,
nothing is stored. Not even its name. Applications added to the built-in list by a later update
arrive switched off: you opt in to them in Settings › Applications.

**Terminal detection (off by default).** An AI coding tool such as Claude Code runs inside a
terminal and owns no window, so by default the terminal's time is the terminal's. If you turn on
**Settings › Applications › Detect AI coding tools in terminals** and switch on one of those tools,
then while a terminal is in front (a terminal app such as Windows Terminal, or a console program
named like an enabled tool, running in its own console window) Studio Pulse reads the list of
running programs (process ids, parent links and program names, from one Windows process snapshot,
at most once every 3 seconds for each terminal in front) and keeps only those started from that
terminal. It reads the start time of the terminal and of each program started from it, to rule
out reused process ids. For a program whose name could be an enabled tool it also reads the
program's path, and the header of its program file to tell a console program from a windowed app,
to make sure it is the right program. A program in front on its own is checked this way, by its
file header, before anything else is read, so a windowed app that merely shares a tool's name
never causes the list to be read. Programs started by a desktop app or an IDE that was itself
started from the terminal are skipped. Names and paths are used in memory only. The record then
holds the matched tool's id and name, exactly as for any application, and nothing about the other
programs. It never reads command lines, window titles or what the tool is doing. Turning the
setting off stops all of this at once.

## Never recorded

- Screenshots or screen recordings
- Keystrokes, key counts, mouse clicks or movement
- Clipboard contents
- File names, file paths or file contents
- **Window titles** (they often contain file and client names)
- Browser URLs or page contents
- Messages, emails or chats
- Microphone, camera or location

The executable path of the foreground process is read **in memory** to work out which
application it is (for example to tell Affinity's `Designer.exe` apart from another program with
the same file name). It is never written to disk with tracking records. With terminal detection on,
the same holds for the programs started from the terminal in front: their names and paths stay in
memory, and only the matched tool's name is stored.

## Where the data lives

Everything is recorded on your computer first, in a SQLite database at:

```
%APPDATA%\com.studiopulse.desktop\studio-pulse.sqlite3
```

The **Team workspace** pages in the app come from the hosted site, loaded when you open one. They cannot
read the tracker database or the tracker's Windows credentials. When you are signed in to the desktop
app, it gives them a one-time pass to sign in as you. That sign-in is never written to disk, and logging
out of the desktop app ends it. Unsaved note text and page preferences stay on this computer, as they do
in a browser. A browser where you opened the site is separate: log out there too. So is the workspace
window of version 0.3.0 and earlier, which kept its own sign-in on this computer. If you used it, choose
**Sign out everywhere else** on the website (**Settings › Security**) once after updating.

Tracking records stay local until you sign in and a workspace is chosen in **Settings › Profile**. If your
only workspace is your own, signing in chooses it. One that belongs to somebody else is never chosen for you.
From then on:

- Each interval is uploaded to that workspace's Supabase project as soon as it ends.
- While one is open, the workspace also holds what you are working in **right now**: the
  application's name, when you switched to it and whether you are idle. It is one row per computer,
  replaced on every switch and emptied when you pause, sign out or quit. Nobody can read it once your
  computer has been silent for 90 seconds.
- The same people see both. That is only you, unless the workspace's owner lets owners and admins see
  tracked time.

What was recorded while signed out uploads as well, as soon as somebody is signed in and a workspace is
chosen. It goes to **that** account, whoever was using the computer at the time. On a shared computer,
use **Clear history** in Settings › General before signing in if the history isn't yours. The uploaded fields are listed in the
[Supabase guide](supabase.md#8-what-is-uploaded); nothing under "Never recorded" is among them.

**No telemetry.** Studio Pulse sends no usage statistics, crash reports or other data about how
you use the app, to us or anyone else. The **Analytics** page in the team workspace is something
different: when you open it, it adds up the synced time entries you are allowed to read (see
[Analytics in the team workspace](#analytics-in-the-team-workspace)). It reads only what the
workspace already shows you: those entries, projects, tasks and members' names. It never reads
notes.

A small diagnostic log is kept at `%LOCALAPPDATA%\com.studiopulse.desktop\logs\studio-pulse.log`
(2 MB, replaced when full). At its default level it records when Studio Pulse starts, recovery
counts after a crash, warnings and errors. It never contains window titles, file names, executable
paths, the names of running programs or which application you used, including with terminal
detection on. History deletion doesn't touch this file. Delete it yourself if
you want it gone.

## You stay in control

| Control | Where |
| --- | --- |
| See whether tracking is on | Tray icon colour and tooltip, the sidebar status pill, the compact indicator |
| Pause for 15 minutes, 1 hour, or until resumed | Tray menu, sidebar, indicator, `Ctrl+Shift+P`. A pause survives restarts: "until resumed" means exactly that. |
| Turn tracking off entirely | Settings › Tracking › Enable tracking |
| Choose which applications are tracked | Onboarding, Settings › Applications |
| Credit AI coding tools running in a terminal, or stop reading the running-program list | Settings › Applications › Detect AI coding tools in terminals (off by default) |
| Hide an application from reports without deleting it | Settings › Applications › "In reports". This device's reports only. Synced time still appears in web Analytics (yours, and owners/admins under 'admins' visibility). To keep an application's time off the server, stop tracking it. |
| See how much is recorded, and export it (JSON or CSV) | Settings › Export |
| Delete history older than 30 or 90 days, or everything | Settings › General › Clear history, then choose which. Deleted rows are overwritten in the database file and purged from its write-ahead log, so they can't be recovered with file tools. This deletes the copy on this computer: time already synced to a workspace stays there. |

Tracking never starts until you finish onboarding, where these points are explained.

## Analytics in the team workspace

The workspace's **Analytics** page and each project's **Insights** add up synced time on the
server. They follow the same rules as every other read of time entries, enforced by the database:

- **Your time is private by default.** Members only ever see their own time, in every view, chart
  and export.
- **Owners and admins see teammates' time only when the workspace owner chose 'admins'
  visibility.** Then they see everyone's synced time in that workspace, including former members'.
  The page says which case applies; it never decides this itself, and where the server's answer
  differs from what the page expected, the note follows the server. The summary function runs as
  the signed-in user under Row Level Security, so it can't show more than a plain read would.
- **No scores, no rankings, no judgements.** Members are listed alphabetically. The previous
  period's total is shown as a plain reference (never a change or a trend), and never for one
  teammate's time.
- **Exports** (CSV or JSON) are built in your browser from the same data the page reads. A
  "My sessions" export holds only your own sessions; no export holds another member's sessions.
- **Time zone.** Each analytics request sends the reporting time zone you chose (by default your
  browser's), so days start at your midnight. The server uses it for that request and doesn't
  store it.
- **Preferences** (view, range, filters, time zone and saved view names) are kept in this
  browser's `localStorage`, per account and workspace, and survive sign-out on that browser. The
  person picked under "Time of" is never saved, and no filter or member id goes in the address.
- Applications hidden in a device's reports still appear here (see the table above), and today's
  figures leave out the session still open on your computer until it ends and syncs.

## Notifications and personal summaries

Notifications are addressed to one person and require their active workspace membership to read.
Workspace administrators cannot browse another person's notification inbox. Personal preferences
are stored per workspace. The administrator outcome report omits recipients, titles and private
payloads; since migration 14 it also folds preference skips into "completed" and quiet-hours
deferrals into "pending", returns no next-eligible or completion time, and dates jobs by day only,
so it does not reveal a member's opt-outs or quiet hours. Rows can still be matched to events an administrator caused (for example
an assignment they made that day), and daily/weekly rows show that someone in the workspace opted
in to summaries.

A delivered notice keeps the task title and project name as they were at delivery, even after the
task or project is renamed or deleted. Only you can read it while you are an active member; it is
removed with the workspace or your account. Neither you nor an administrator can delete a single
notice from the app yet, and notices, job records and scheduler run logs have no automatic
retention limit: pruning is an operator task (see [automation.md](automation.md)).

Opt-in daily/weekly summaries read only your own assigned tasks and recorded time in that
workspace. They use Analytics' reconciliation rules and label application measurements separately
from manual or billable time. The completed-task figure counts your tasks that are still done and
still assigned to you when the summary is generated. Private notes are never included. Received summaries are snapshots;
late offline uploads appear in later reports.
See [automation.md](automation.md) for scheduling, quiet hours and data retention.
Someone who linked their Slack account can also get them there ([Integrations](#integrations-phase-4b)).

## Project activity and client reports (Phase 4A)

- **Project activity** records who changed a project's status, completed a task, changed a
  milestone's or deliverable's status or date, archived or restored one, added or removed a link,
  or published or shared a client report, with the item's title. It never records note content,
  tracked time, applications or e-mail addresses, and skips text edits and checklist ticks. Every
  member of the workspace can read a project's activity, as they can read the project itself.
- **Client reports contain only what a project editor chose and approved**: the project's name,
  status and dates; the selected milestones and deliverables (titles, statuses, dates, and
  descriptions only if chosen); and selected **shared** notes. They never contain internal
  milestone notes, private notes, comments, checklists, task titles, anyone's name or e-mail
  address, tracked time, applications, analytics or financial figures, nor the title of an archived
  milestone. The database builds the report, so the page can't add anything else, and a published
  report never changes: a shared note it included stays in it even if the note is later made
  private.
- **Share links** are read-only, expire within 90 days and can be revoked. Only a fingerprint
  (SHA-256) of a link is stored; the link itself is shown once to the person who creates it.
  Opening one needs no account and gives no access to the workspace. The page counts how many
  times each link was opened and when last; it records no address, browser or other detail about
  the viewer. Anyone who has an active link can read that report, so share it like the document.
  Opening a share link in a browser tab clears that tab's cached workspace data.
- **Resource links** are stored as typed. Nothing is fetched from them, so linking a file tells the
  linked service nothing; opening one is an ordinary visit from your browser, without a referrer. The
  one exception is a Figma link whose details someone asked for (below).

## Integrations (Phase 4B)

Nothing is sent to another service until someone connects it in Settings › Integrations and chooses
what it gets.

| To | What it gets | Who decides |
| --- | --- | --- |
| A webhook's address | For the chosen events: IDs, titles, statuses, dates and priority of the project, task, milestone or deliverable, and the names of the person who did it and the assignee | Owners and admins |
| A Slack channel | The same, as a sentence with a link. Everyone in that Slack workspace can read a public channel | Owners and admins |
| Slack, as a direct message | Your own Studio Pulse notifications, of the kinds you chose. A daily or weekly summary includes your own recorded time | You |
| Google Calendar | Titles, project names and dates of the tasks and milestones you chose, each with a link that holds its ID, plus the workspace's name and your time zone, in a calendar only you control | You |
| Figma | The ID of the linked file, when someone who connected Figma asks for its details | That person |

- **Never sent:** descriptions, notes, comments, e-mail addresses, applications, or anyone else's
  recorded time.
- **Read from them:** Slack's public channel names and your Slack user ID; nothing from your other
  calendars; from Figma, a linked file's name, type and last edit, which everyone who can see the
  project then sees.
- **Access tokens** are stored encrypted on the server and never reach a browser or the desktop app.
  Disconnecting deletes them and asks Slack or Google to withdraw them, unless the same service is
  still connected in another Studio Pulse workspace
  ([when exactly](integrations.md#google-calendar)). Figma has no such request: remove Studio Pulse
  in your Figma settings.
- **What was already sent stays there:** Slack messages, webhook requests and the calendar.
- **Kept here:** what was sent, and whether it arrived, for 30 days. What an address answered is not
  stored, only its status number.

## Principles

- **No hidden monitoring.** Tracking is always visible and can always be paused.
- **Automatic measurements are labelled as such.** Foreground time isn't billable time, and
  long hours aren't productive hours. Studio Pulse doesn't score or rank people.
- **Minimum data.** If a field isn't needed for reliable time totals, it isn't collected.
