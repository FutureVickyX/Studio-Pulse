# Studio Pulse — Installation and build

The Studio Pulse desktop app targets **Windows 10 (1809+) and Windows 11, x64**. Other platforms
are not supported. The team workspace (`apps/web`, Phase 2B) is a static web app that runs in any
modern browser; building and hosting it is covered in [workspace.md](workspace.md).

## 1. Install a released build

For an upgrade, right-click the Studio Pulse tray icon and select **Quit Studio Pulse** first.
Run the new setup file over the existing installation. On the **Already Installed** page, choose
**Do not uninstall**. The other choice opens the old version's uninstaller, where **Delete the
application data** erases your history. The app ID and local database location are unchanged. Find
the installed version at the end of **Settings › General**. Settings is in the main navigation.
Choose Light, Dark or System under **Settings › Appearance**.

1. Run `Studio Pulse_<version>_x64-setup.exe`.
   - It installs **per user** into `%LOCALAPPDATA%\Studio Pulse` and needs no administrator rights.
   - WebView2 is preinstalled on Windows 11. On Windows 10 without it, the installer downloads the
     Evergreen bootstrapper from Microsoft.
   - The build is not code-signed yet. SmartScreen may show "Windows protected your PC". Choose
     **More info › Run anyway** only if you trust where the installer came from.
2. Launch **Studio Pulse** from the Start menu.
3. Complete onboarding. Nothing is recorded before this step.
   1. Read what is and isn't tracked.
   2. Choose the applications to monitor.
   3. Optionally turn on **Launch Studio Pulse when Windows starts**.
4. Tracking starts. The tray icon (bottom right, possibly behind the `^` overflow arrow) shows
   the state: coral means tracking, amber means idle, dimmed means on standby (no tracked app in
   focus), grey means paused or off.

Uninstall with **Settings › Apps › Installed apps › Studio Pulse › Uninstall**. Your local data
stays in `%APPDATA%\com.studiopulse.desktop` until you delete that folder. You can also use
**Settings › General › Clear history** before uninstalling.

## 2. Launch at Windows sign-in

**Settings › General › Launch at Windows startup** (or the onboarding step).

- Off by default.
- Turning it on writes a per-user entry (no admin rights):
  `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` → `Studio Pulse` =
  `"<install path>\Studio Pulse.exe" --autostart`. It also marks the entry as enabled under
  `HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run`.
- Studio Pulse reads both values back after writing them. The toggle only shows **on** if the read-back
  matches. Otherwise it shows the error and stays off.
- If you disable Studio Pulse in **Task Manager › Startup apps** (or **Settings › Apps ›
  Startup**), Studio Pulse shows "Windows has disabled Studio Pulse in Startup apps". Turning
  the toggle on again re-enables it.
- Turning it off deletes both values and verifies they are gone.
- With **Start minimized** on (the default), a sign-in launch shows only the tray icon. With it off,
  Studio Pulse opens the compact indicator, or the full window if **Launch full window on startup**
  is on.
- Only one instance runs. Launching again brings the existing window forward.
- Unfinished intervals from the previous session (power loss, crash) are closed at their last
  checkpoint on start. Sleep, shutdown and powered-off time are never counted.

Development builds register the development executable. Turn the setting off before deleting a dev
build.

## 3. Build from source

### Prerequisites

| Tool | Version | Notes |
| --- | --- | --- |
| Windows | 10 / 11 x64 | |
| Node.js | ≥ 22 (tested with 24) | npm ≥ 10 |
| Rust | stable (tested with 1.99), `x86_64-pc-windows-msvc` | `rustup default stable-msvc` |
| Visual Studio Build Tools | 2022 or 2026 | "Desktop development with C++" workload (MSVC + Windows 11 SDK) |
| WebView2 Runtime | Evergreen | preinstalled on Windows 11 |

### Commands

```bash
git clone https://github.com/FutureVickyX/Studio-Pulse.git
cd Studio-Pulse
npm install
npm run dev        # dev app: Vite on 127.0.0.1:1420 + debug Rust build
npm test           # vitest + cargo test
npm run build      # release build + NSIS installer
```

The installer is written to
`apps/desktop/src-tauri/target/release/bundle/nsis/Studio Pulse_<version>_x64-setup.exe`. If
`CARGO_TARGET_DIR` is set, look under `$CARGO_TARGET_DIR/release/bundle/nsis/` instead. The
first `npm run build` downloads the NSIS toolchain used by the Tauri bundler.

### Icons

The app, installer and tray icons and the workspace favicons are generated from the SVG sources in
`apps/desktop/src-tauri/icons/source`. They copy the Figma "Icon" frame (design file
`hYoXpJlZnbPSFuXDmvn1D6`, node `2356:7711`): the lens mark in `#F6B89A` on a `#200925` tile with a
40/163 corner radius. After changing a source, run `node scripts/generate-icons.mjs` and commit the
regenerated PNG and ICO files. The tray icons use the same tile with the mark in the state colours:
coral, amber, faded coral and grey. `apple-touch-icon` is square, because iOS and macOS round it.

`icon.ico` is used in two places. Tauri compiles it into the `.exe`, which is the icon on
shortcuts, the taskbar and the Apps list. `bundle.windows.nsis.installerIcon` makes it the
installer's icon as well. Tauri's own build step does not watch the icon files, so `build.rs` asks
Cargo to rebuild whenever anything under `icons/` changes. Without that, a release build keeps the
previous icon in the `.exe`, while the tray, which compiles its PNGs in directly, shows the new
one. After reinstalling, Windows can keep showing a cached old icon on a shortcut. Running
`ie4uinit.exe -show` refreshes it, and so does signing out.

### Repositories inside OneDrive or Dropbox

The Rust `target` directory grows to several GB with tens of thousands of files. Syncing it slows
builds down and can cause "Access is denied" errors while files are locked. Point Cargo outside
the synced folder:

```powershell
setx CARGO_TARGET_DIR "%LOCALAPPDATA%\studio-pulse-build\target"
```

Then open a new terminal.

### Manual verification tools

```bash
npm run probe                  # foreground app, registry match, idle seconds, session state, every second
npm run probe -- --list        # running apps with visible windows and their registry match
npm run test:windows-live      # live Win32 tests (interactive desktop session required)
```

See [testing.md](testing.md) for the full manual checklist.

### Building with team sync (Phase 2A)

Sync needs a Supabase project and the website, where signing in happens. Set `STUDIO_PULSE_SUPABASE_URL`,
`STUDIO_PULSE_SUPABASE_PUBLISHABLE_KEY` and `STUDIO_PULSE_WORKSPACE_URL` (below) before `npm run build`. Without them the app tracks
locally and Settings › Profile says that signing in isn't available. Setup, migrations and
verification are in [supabase.md](supabase.md).

### Linking to the team workspace (Phase 2B)

Set `STUDIO_PULSE_WORKSPACE_URL` to the deployed workspace's address before `npm run build`:

```powershell
$env:STUDIO_PULSE_WORKSPACE_URL = "https://workspace.example.com"
```

Use HTTPS in a release. Local development can use HTTP on `localhost` or `127.0.0.1`.
Debug builds can also read this address at runtime. A linked build shows a **Team workspace**
section in the tracker once you are signed in. Its pages open in the same window, beside the
sidebar. **Ctrl+2**, **Ctrl+3** and **Ctrl+4** go directly to Tasks, Notes and Projects. The profile at the bottom leads to notifications, the account and logging out.
The heatmap and **Activities** (Ctrl+5) open device history. **Team workspace › Time**
opens synced sessions for the workspace. Ctrl+K still finds pages and settings.
Signing in to the desktop app signs you in to the team workspace there too. A browser has its own
sign-in. Workspace settings, integrations and automation are on the website.

A website deployment updates the team pages in the app as well. Changes to the tracker,
native sidebar or shared controls bundled with Windows require a new installer. Build it from
the intended Git revision with `npm run build`, then run `npm run check:secrets`.

### Building the team workspace

```bash
npm run build:web
```

This writes a static site to `apps/web/dist` from the public values in `apps/web/.env.local` (or
`.env.production.local`, or `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY` in the
environment). The build refuses a secret or service-role key. Run `npm run check:secrets:web`
afterwards to scan the workspace bundle on its own (`npm run check:secrets` includes it too, but
also needs the desktop release build). Hosting and Supabase Auth settings are in
[workspace.md §3](workspace.md#3-build-and-deploy).

## 4. Where things live

| What | Where |
| --- | --- |
| Database | `%APPDATA%\com.studiopulse.desktop\studio-pulse.sqlite3` (WAL mode; `-wal`/`-shm` side files) |
| Logs | `%LOCALAPPDATA%\com.studiopulse.desktop\logs\studio-pulse.log` (rotated at 2 MB; no titles, paths or file names) |
| Startup entry | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` → `Studio Pulse` (only when enabled) |
| Sync session (Phase 2A) | Windows Credential Manager → `Studio Pulse/supabase/<project-ref>` (refresh token only; removed on sign-out) |
