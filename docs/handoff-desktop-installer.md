# Desktop installer: handoff to Codex

Date: 23 December 2026, updated 24 December. Written by Claude Code for Codex.

**Update, 24 December:** two commits came after this was written: the last tracked app (`eb5b4b1`) and the
owner's Figma changes, on the branch `feat/figma-interface-updates`. If `origin/main` contains `eb5b4b1`
(`git merge-base --is-ancestor eb5b4b1 origin/main`), build from `origin/main`. If not, build from that
branch: it is `release/desktop-installer` plus those two. Where this document says `20ea9b5` or
`release/desktop-installer`, use the one you build from.

**Update, 28 December:** 0.3.0 was built and installed. It links to the site's old address and asks for a
second sign-in in the workspace window. That window is gone, too: the team pages now show inside the main
one.

**Update, 29 December, evening:** 0.3.5 is built, installed and in use, and the team pages signed in by
themselves. The steps below are done. The next installer brings one change, asked for by the owner: signing
in and creating an account happen on the website, in the browser, and the app has no form for it. The website
must have its part first, so build from `origin/main` once `feat/sign-in-window` is merged there, as **0.3.6**
unless the owner picks another number. Back up from 0.3.5 and run checks 16 to 18 of [testing.md §3](testing.md#3-manual-windows-verification-checklist). Leave check
18's sign-in to the owner.

**Update, 29 December:** steps 1 to 3 are done, with the owner's go-ahead. Don't repeat them. Start at step 4.

1. Done: `20261228150000_invitation_codes.sql` is applied to studio-pulse-dev and frozen. A fix needs a new
   migration.
2. Done: the Edge function `workspace-session` is deployed, with JWT verification on. It refuses callers who
   aren't signed in. No real sign-in has gone through it yet: check 16 (step 4) is the first.
3. Done: `fix/desktop-signed-out` is merged into `main` as `5e265b5`, and the site is live.
4. Build the installer from `origin/main` as version **0.3.5** (the owner's choice). `main` still says 0.2.1,
   because the 0.3.0 number was never merged: set it in `apps/desktop/package.json`,
   `apps/desktop/src-tauri/tauri.conf.json`, `Cargo.toml`, `Cargo.lock` and the root `package-lock.json`. Back up from 0.3.0 instead of
   0.2.1, and run checks 16 to 19 of
   [testing.md §3](testing.md#3-manual-windows-verification-checklist).
5. After installing over 0.3.0, have the owner use **Sign out everywhere else** on the website once
   (Settings › Security), then sign in to the desktop again. The old workspace window kept its own sign-in
   on this PC, and nothing in the new app can end it.

§1 below describes 0.3.0, also where it says that the database needs nothing.

**Task:** build a new Windows installer from `origin/main`, prove it holds the current app, install it over
0.2.1 and hand it to the owner. No new features.

## 1. Where things stand

- `origin/main` is `20ea9b5`. Everything is merged, and the web app is deployed from it. The local
  `main` branch is 7 commits behind, so don't build from it or compare with it.
- The installed app and the newest installer are **0.2.1**, built from `160a1ae`. The desktop work
  merged since then has never been in an installer.
- **None of it has run in the real Tauri app.** It was checked with tests, UI builds and a browser
  preview with sample data. Treat §6 as the first real run, not a formality.
- The database needs nothing: all 16 Supabase migrations are applied.

What the new installer brings:

| Area | Change since 0.2.1 |
| --- | --- |
| Sidebar | Redesigned, heatmap kept. Settings opens to list its pages. The profile menu holds Notifications, Account and Log out |
| Activities | "Tools over time" area chart in shades of one colour |
| Settings | Rebuilt. Sync, About and Privacy are gone: signing in and choosing a workspace are on Profile, "Clear history" and the version number are on General |
| Setup | New onboarding, with "Show more" under the applications, and "Getting started" on Home |
| Look | The accent is peach in the dark theme and brown in the light one. The heatmap stays orange |
| Tracking | With Studio Pulse in front, it names the last tracked app instead of "An untracked app". AI tools and Terminal can be tracked. Detecting AI tools inside a terminal is a separate switch, off by default |
| Team | The app reports what is being recorded now, so the web app's "Right now" can show it |
| Local database | Schema 2 → 3 on first start. **0.2.1 cannot open the file afterwards** (§5) |

## 2. Start from the right place

Work in the `studio-pulse-phase4a` worktree, on the branch `release/desktop-installer`. It is
`origin/main` plus this document and small fixes in `docs/testing.md` and `docs/installation.md`. Its dependencies are installed, and Claude is
finished there.

- **Don't build from `studio-pulse-integration`.** It is still on `160a1ae`, so it would produce
  0.2.1 again.
- **Don't commit the 55 uncommitted files there.** Each one matches the snapshot `29078c8`, which is
  already in `origin/main`, which has moved on since. Committing them would undo later work.
- **Don't run `npm install`, `npm ci` or `npx`.** npm's own installation on this PC is damaged and
  they fail. `npm run …` works.

## 3. Set the version to 0.3.0

It has to change: the owner tells builds apart by this number, and a second 0.2.1 looks like nothing
happened. 0.3.0 is a suggestion that fits the size of the change; the owner can pick another.

Change it in these five places:

- `apps/desktop/package.json`
- `apps/desktop/src-tauri/tauri.conf.json`
- `apps/desktop/src-tauri/Cargo.toml`
- `apps/desktop/src-tauri/Cargo.lock`, only under `name = "studio-pulse"`. Five other packages in
  that file are also at 0.2.1, so don't find and replace.
- `package-lock.json`, only under `"apps/desktop"`

This prints all five:

```powershell
node -e "const f=p=>require('fs').readFileSync(p,'utf8');const d='apps/desktop/';console.log(JSON.parse(f(d+'package.json')).version, JSON.parse(f(d+'src-tauri/tauri.conf.json')).version, f(d+'src-tauri/Cargo.toml').match(/^version = .(.+?).\r?$/m)[1], f(d+'src-tauri/Cargo.lock').match(/name = .studio-pulse.\r?\nversion = .(.+?).\r?\n/)[1], JSON.parse(f('package-lock.json')).packages['apps/desktop'].version)"
```

## 4. Test, build and check

Run every block in this document whole, in one PowerShell session and from the root of the worktree:
variables set at the top of a block are needed further down. Run the blocks one after another.
The Rust tests, the TypeScript tests and a build running together have exhausted this PC before.

**Until the backup in §5 exists, don't start the built program or `npm run dev`.** Both open the
owner's real history and upgrade it, and 0.2.1 can't read it afterwards. For a development run, set
`$env:STUDIO_PULSE_DATA_DIR` to an empty folder outside OneDrive first; release builds ignore it.

**Tests:**

```powershell
npm run typecheck
npm run test:ts
```

```powershell
$env:CARGO_TARGET_DIR = "$env:LOCALAPPDATA\studio-pulse-build\target"
npm run test:rust
npm run lint:rust
```

Expected: no type errors, 2,200 TypeScript tests and 450 Rust tests passed (12 ignored), clippy clean.
The first two were run on this code on 23 December. The Rust results are from `e99683d`; no Rust file
has changed since.

**Build.** Nothing sets these variables for you, and without them the build still succeeds but goes
wrong quietly:

| Variable | If it is missing |
| --- | --- |
| `STUDIO_PULSE_WORKSPACE_URL` | From 0.3.6, signing in isn't available: it happens on that website |
| `STUDIO_PULSE_SUPABASE_URL`, `STUDIO_PULSE_SUPABASE_PUBLISHABLE_KEY` | Signing in isn't available |
| `CARGO_TARGET_DIR` | Several GB are written into the OneDrive folder |

The workspace address is the site's own domain. Don't take it from an installed app: 0.3.0 and earlier hold
the old one. The block prints no keys. All three values are public ones; never use the secret or service-role key.

```powershell
$site = 'https://pulse.wehmutstudio.com'
$public = @{}
foreach ($line in Get-Content '..\studio-pulse\apps\web\.env.local') {
  if ($line -match '^\s*(VITE_SUPABASE_URL|VITE_SUPABASE_PUBLISHABLE_KEY)\s*=\s*"?([^"]+?)"?\s*$') { $public[$Matches[1]] = $Matches[2] }
}
if (-not $public['VITE_SUPABASE_URL']) { throw 'No Supabase address in the env file.' }
if ($public['VITE_SUPABASE_PUBLISHABLE_KEY'] -notlike 'sb_publishable_*') { throw 'That is not a publishable key.' }

$env:CARGO_TARGET_DIR = "$env:LOCALAPPDATA\studio-pulse-build\target"
$env:STUDIO_PULSE_WORKSPACE_URL = $site
$env:STUDIO_PULSE_SUPABASE_URL = $public['VITE_SUPABASE_URL']
$env:STUDIO_PULSE_SUPABASE_PUBLISHABLE_KEY = $public['VITE_SUPABASE_PUBLISHABLE_KEY']
npm run build
if ($LASTEXITCODE) { throw 'The build failed.' }
npm run check:secrets
if ($LASTEXITCODE) { throw 'The secret scan failed.' }
```

The scan says that the secret key and database URL are "not set". That is expected: they aren't stored
on this PC, so it looks for the general patterns only.

**Prove the build holds the current app.** The owner has opened new installers before and not found
the current app in them, so check the program itself and not only the file name:

```powershell
function Show-Build($exe) {
  $text = [Text.Encoding]::GetEncoding(28591).GetString([IO.File]::ReadAllBytes($exe))
  $ui = Get-ChildItem apps\desktop\dist\assets -File | Where-Object Extension -in '.js', '.css'
  [pscustomobject]@{
    Version   = (Get-Item $exe).VersionInfo.ProductVersion
    MissingUI = @($ui | Where-Object { -not $text.Contains("/assets/$($_.Name)") }).Count
    Workspace = [regex]::Match($text, 'https://pulse\.wehmutstudio\.com').Value
    OldAddress = $text.Contains('.workers.dev')
    Supabase  = [regex]::Match($text, 'https://[a-z0-9]+\.supabase\.co').Value
  }
}
Show-Build "$env:LOCALAPPDATA\studio-pulse-build\target\release\studio-pulse.exe" | Format-List
```

Expected: `Version` is the one you set, `MissingUI` 0, both addresses filled in and `OldAddress` False. Any other `MissingUI` means
the program holds an older interface than the one just built.

## 5. Back up, install, hand over

**Back up first.** The new version upgrades the owner's local history, and 0.2.1 refuses the upgraded
file. Quit the app from its tray icon, then copy the folder. Keep the copy out of OneDrive, because it
is private activity data, and don't open it.

```powershell
if (Get-Process studio-pulse -ErrorAction SilentlyContinue) { throw 'Quit Studio Pulse from the tray first.' }
$backup = "$env:USERPROFILE\studio-pulse-backup-0.2.1"
if (Test-Path $backup) { throw 'A backup already exists; keep it.' }
Copy-Item "$env:APPDATA\com.studiopulse.desktop" $backup -Recurse
Get-ChildItem $backup | Select-Object Name, Length
```

To go back: quit the app, install 0.2.1 again (its setup file is still in the build folder's
`release\bundle\nsis`; choose "Do not uninstall" there too), delete the three
`studio-pulse.sqlite3*` files in `%APPDATA%\com.studiopulse.desktop` and copy the backed-up ones in.
Anything tracked in between is lost, so ask the owner first.

**Install** `Studio Pulse_0.3.0_x64-setup.exe` from
`%LOCALAPPDATA%\studio-pulse-build\target\release\bundle\nsis`. Older setup files are in the same
folder, so pick it by its full name. The build isn't signed, so SmartScreen may warn.

> **On the "Already Installed" page, choose "Do not uninstall".** The preselected choice is "Uninstall
> before installing". It opens the old version's uninstaller, which has a **"Delete the application
> data"** checkbox that erases the owner's history. That route also removes the shortcuts and turns off
> launch at startup. If the uninstaller opens anyway, cancel it.

Tick "Create desktop shortcut" on the last page if the desktop doesn't already have one.

Then check the installed program. In a new session, run the `Show-Build` block from §4 again first,
because it defines the function. Don't compare file hashes: the installer changes three bytes in the
program, so the installed file never matches the built one.

```powershell
Show-Build "$env:LOCALAPPDATA\Studio Pulse\studio-pulse.exe" | Format-List
```

**Hand over.** After §6 passes, copy the setup file into the owner's installer folder. That folder
only has 0.2.0 in it, which has confused the owner before. Leave the old file unless they say to
remove it.

```powershell
$setup = "$env:LOCALAPPDATA\studio-pulse-build\target\release\bundle\nsis\Studio Pulse_0.3.0_x64-setup.exe"
Copy-Item $setup ..\studio-pulse-installers\
Get-FileHash $setup, '..\studio-pulse-installers\Studio Pulse_0.3.0_x64-setup.exe' | Format-List Hash, Path
```

## 6. First real run

This is the owner's real profile, so put back every setting you change. Codex can check these without
signing in:

1. The app starts and earlier history is still on Activities. The log
   (`%LOCALAPPDATA%\com.studiopulse.desktop\logs\studio-pulse.log`) shows no errors.
2. Settings › General ends with "Studio Pulse 0.3.0".
3. The sidebar shows the heatmap, Settings opens to list its pages, and the menu still works collapsed.
4. Settings › Appearance: Light, Dark and System each change the whole window, its frame and the
   compact tracker.
5. Activities shows "Tools over time" at the top, whatever range the page is on. The chart's own menu
   switches between the last 3 months, 30 days and 7 days, and pointing at it shows the values.
6. Settings › Applications lists the AI tools and Terminal, all off, with no program file names in the
   list. Turn on Terminal, keep a terminal window in front for 30 seconds, check that it appears on Home
   and Activities, then turn it off again. Tell the owner about that test entry. Claude Code, Codex
   CLI, Copilot CLI and Grok Build CLI record nothing unless terminal detection is on too.
7. Signed out, the sidebar has no team pages and shows **Sign in** where the profile would be.
8. Closing the window leaves the app tracking in the tray, and starting it again brings the same
   window back.

These need the owner's account, so leave them to the owner and never ask for the password:

9. Signing in (**Sign in** at the bottom of the sidebar; it opens the website in the browser), then choosing the workspace on Settings › Profile.
10. Tasks, Notes and Projects (Ctrl+2, 3 and 4) show the live site inside the app's window, and the
    profile menu's Notifications opens the panel over it, all without a second sign-in or window.
11. While a tracked app is in front, the web app's Overview shows it under "Right now", with the
    seconds counting.

New onboarding only appears on a fresh profile. Don't delete the owner's data to see it. The full
Windows checklist is in [testing.md §3](testing.md#3-manual-windows-verification-checklist).

## 7. Finish

- Fix what you find on `release/desktop-installer`, with tests, and build again. If a fixed build goes
  to the owner after 0.3.0 did, give it a new version.
- Commit the version change there. **Ask the owner before pushing anything or merging into `main`**:
  the repository is public, and every push to `main` also deploys the web app.
- Don't add Supabase migrations or edit applied ones.
- Tell the owner the version, the setup file's name and folder, which checks in §6 passed, which are
  left for them, and anything you didn't run.
