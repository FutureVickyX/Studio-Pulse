# macOS desktop app: plan

Date: 21 December 2026. Written by Claude Code for the owner and for Codex, who will implement it.
Nothing here is built or tested. File references are to `feat/phase-4a-project-operations`. Every
estimate is marked as one. AI tools on macOS are item 23 (§3.2).

## 1. Summary

- **Same product as on Windows:** foreground-app tracking every second with idle split out,
  nothing credited during lock, sleep or user switching, a menu bar icon, sign-in and sync, and
  open at login. Same application ids, so Mac and Windows time add up in the workspace.
- **Not at first:** Mac App Store, auto-update (M4, optional), macOS 12 or older, App Sandbox.
  Window titles are never read.
- **Work:** 23 items (5 L, 9 M, 9 S; §3), mostly one Rust module per OS concern behind existing
  seams, plus copy, icons, packaging and CI. **Effort (estimate):** 4–6 weeks of elapsed time for
  M1–M3, paced by Mac testing and Apple enrollment more than by code.
- **Costs:** Apple Developer Program US$99 a year (public release only); GitHub Actions macOS
  minutes, free in a public repository, about US$1–2 a build in a private one (estimate); access
  to a Mac, not priced here.

## 2. Why the Windows installer can't simply be rebuilt

The installer is an NSIS `setup.exe` (`tauri.conf.json:33-35`), and Tauri builds `.app` and `.dmg`
bundles only on a Mac. A Mac build of today's code would compile but do little: every OS-facing part
is Win32-only, and the macOS branches are stubs.

| Part | On a Mac today |
| --- | --- |
| Foreground app, idle, lock (`platform/win32.rs`) | `UnsupportedProbe` (`platform/mod.rs:88-106`): no app, no idle, `Unknown` session, so nothing is tracked |
| Sign-in session (`cloud/credentials.rs`) | `WindowsCredentialStore` is chosen anyway (`lib.rs:130-136`) and always fails, so signing in fails outright: `establish_session` refuses a session it cannot save and revokes it (`account.rs:723-724, 776-778`); at startup the failed load reads as signed out (`account.rs:270-276`) |
| Launch at login (`startup.rs`), open the workspace (`workspace_link.rs:115-118`) | Both return "only … on Windows" errors |
| Fatal startup error (`lib.rs:270-302`) | `eprintln` only, invisible when the app is opened from Finder |
| Matchers (`registry/validation.rs`, `packages/validation/src/applications.ts`) | Every rule must end in `.exe`; no Mac app does |
| Icons, fonts, shortcuts | No `icon.icns`; a Windows-only monospace stack (Cascadia Mono, Consolas); Ctrl-only shortcuts |

**Already portable:** the tracker engine, matching, the SQLite store, settings, the cloud layer
(`native-tls` uses Security.framework on macOS), the `SystemProbe` and `CredentialStore` seams, the
React UI apart from copy and shortcuts, the `@studio-pulse/*` packages, the web workspace, Supabase,
the worker and every Tauri plugin in use. Data and log paths resolve to
`~/Library/Application Support/com.studiopulse.desktop` and `~/Library/Logs/com.studiopulse.desktop`.

## 3. Work breakdown

### 3.1 How the Rust platform layer splits

- **`platform/mod.rs`** keeps the `SystemProbe` trait, `create_probe`, `running_applications` and
  `process_info`; each gains a `#[cfg(target_os = "macos")]` branch (lines 43-79).
  `UnsupportedProbe` stays for Linux.
- **`platform/macos.rs`** (new) mirrors `win32.rs`: `MacProbe` implements the trait, next to
  `running_applications()` and `process_info()`. `ProcessInfo` gains `bundle_id: Option<String>`
  (`#[serde(skip_serializing_if = "Option::is_none")]`; `ProcessInfo` derives only `Serialize`,
  `platform/mod.rs:15`), mirrored in `RunningApplication` and `packages/shared-types`.
- **`platform/macos_events.rs`** (new): main-thread observers, started from `setup` by a new
  `platform::start_observers(&AppHandle)` (a no-op on Windows). They copy plain values (pid, bundle
  id, path; locked, screen-saver, on-console and asleep flags) into an `Arc` the probe reads on the
  tracker thread. AppKit objects are `!Send`, so only strings and atomics cross threads.
- **Same pattern elsewhere:** `startup/{mod.rs, windows.rs, macos.rs}`; `KeychainCredentialStore`
  plus an `OsCredentialStore` alias chosen by `cfg`; macOS branches in `workspace_link.rs` and the
  fatal dialog.
- **`Cargo.toml`:** a `[target.'cfg(target_os = "macos")'.dependencies]` table: `objc2`,
  `objc2-foundation`, `objc2-app-kit`, `block2`, `objc2-core-graphics`, `objc2-service-management`,
  `security-framework`, `plist`, `libc`. Fix the Schannel comments (`Cargo.toml:36`, `http.rs:2`).

### 3.2 Items

| # | Area | Windows code today | macOS approach | Size |
| --- | --- | --- | --- | --- |
| 1 | Foreground app | `win32.rs:123-171` (`GetForegroundWindow` → `QueryFullProcessImageNameW`), cache 225-271 | `NSWorkspace.frontmostApplication`, kept fresh by `DidActivateApplication` and `ActiveSpaceDidChange` observers on `NSWorkspace.notificationCenter` (no other centre receives them); the 1 s tick re-reads it as a fallback. Identity: bundle id, else executable path. Cache by pid + launch date. `com.studiopulse.desktop` is never matched; `com.apple.loginwindow` means locked | L |
| 2 | UWP host, hung-window ghost | `win32.rs:179-221, 447-562` | Not needed: no UWP host, and a beachballing app stays frontmost. One manual check (§8) | S |
| 3 | Idle | `win32.rs:282-295` (`GetLastInputInfo`) | `CGEventSourceSecondsSinceLastEventType(HIDSystemState, kCGAnyInputEventType)`, in ms. Never an event tap or global monitor (both need Input Monitoring) | S |
| 4 | Lock, screen saver, user switching | `win32.rs:297-310, 689-809` | Distributed `com.apple.screenIsLocked/Unlocked` and `com.apple.screensaver.didstart/didstop` (best effort, as in Chromium); `sessionDidResignActive/BecomeActive`; `willSleep/didWake`. At start, `CGSessionCopyCurrentDictionary` (`kCGSessionOnConsoleKey`, undocumented `CGSSessionScreenIsLocked`). Uncertain → `Unknown` | M |
| 5 | Clock across sleep | `tracker/service.rs:83-113`, `engine.rs:79-105` | `Instant` stops during sleep on macOS, so a 5–15 s sleep ends as `ClockChange`, not `TimeGap`; neither is credited. Accept and document, or read `clock_gettime(CLOCK_MONOTONIC)` in `SystemClock::mono_ms` on macOS. Apple's clock_gettime(3) says it "will continue to increment while the system is asleep". `Instant` uses `CLOCK_UPTIME_RAW`, which does not. Checkpoint on `NSSystemClockDidChange`; add an engine fixture | S |
| 6 | App Nap | `lib.rs:49-50, 231` (1 s poll) | `NSProcessInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep)` for the tracker's lifetime, so a menu-bar-only app isn't throttled past the 15 s gap. Never `.userInitiated`: it includes `idleSystemSleepDisabled` and would stop the Mac sleeping while Studio Pulse runs. Check `pmset -g assertions` in §8 check 9 | S |
| 7 | Credentials | `credentials.rs:42-182` (Credential Manager) | `KeychainCredentialStore`: one generic password in the login keychain (service `com.studiopulse.desktop`, account `supabase/<project-ref>`) via `security-framework`. A cancelled or impossible prompt means retry later, never signed out. The first read is `AccountManager::restore` on the `studio-pulse-account-restore` thread, started before the main window is shown (`lib.rs:178-182, 215, 248`; `account.rs:270`). Delay it until the UI is up, or a tester build's keychain prompt appears with no app window | M |
| 8 | Launch at login | `startup.rs` (Run + StartupApproved, read-back, `--autostart`) | `SMAppService.mainApp` register, unregister and status (macOS 13+), read back as on Windows. `requiresApproval` shows a button to `openSystemSettingsLoginItems()`. Register only when the user turns it on, never from the DMG or an `/AppTranslocation/` path. Login launches: §11. Rename `approvedByWindows` → `approvedByOs` in `startup.rs:45` (and its tests), `shared-types` (`index.ts:287`) and `shared.tsx:243` in one change, with no alias (`StartupStatus` is only serialized, `startup.rs:39-40`); replace the `startup.rs:703` test | L |
| 9 | Menu bar icon, indicator | `tray.rs:17-20, 98-186`; `window_manager.rs:108-208` | Monochrome template icons (`icon_as_template(true)` on Tauri 2.12), about 18 pt, state shown by glyph shape (optionally `set_title` text). Default indicator position top right under the menu bar (`window_manager.rs:203`); `set_visible_on_all_workspaces(true)` alone doesn't show it over another app's full-screen Space. It also needs `NSWindowCollectionBehaviorFullScreenAuxiliary` and a floating or status level. Showing it with `set_focus()` (`window_manager.rs:165-166`) activates Studio Pulse and can switch away from the full-screen Space. Use a non-activating `NSPanel` (e.g. `tauri-nspanel`), and test on a Mac early. Re-tune the blur/click race (`window_manager.rs:22-35`) | M |
| 10 | Dock, reopen, quit | `lib.rs:340-347, 398-406`; `window_manager.rs:210-235` | `ActivationPolicy::Accessory` while only the menu bar icon shows, `Regular` while the main window is open. Handle `RunEvent::Reopen`: a Dock click or Finder double-click never reaches the single-instance plugin. Check Cmd+Q, Dock › Quit and logout still quit and run `shutdown_tracker`. Keep the default app menu so Cmd+C/V work | M |
| 11 | Registry, matchers | `default-applications.json`; `registry/mod.rs:74-81, 161-185`; `validation.rs`; `applications.ts:29-58`; `ApplicationsSettings.tsx:47-57, 427-445` | An optional case-insensitive `bundleId` glob on `ProcessMatcher`, ranked above `exe`. `exe` becomes optional (`#[serde(default)]` / `exe?: string`); a matcher needs `exe` or `bundleId`. Windows ignores `bundleId` matchers. On macOS a matcher without `bundleId` matches the Mach-O executable name (no `.exe`) plus an optional `pathIncludes`; §4 (Substance 3D Painter) and ai-tools-plan §6 (Claude Code by path) need this. Same ids (§4). Both validators accept both kinds on every OS, identical in Rust and TS: `bundleId` is reverse-DNS characters plus `*`, not `*` alone; `.exe` is required only on Windows matchers (decide how a matcher declares its OS, e.g. an `os` field). `toInput` and the matcher drafts rebuild matchers as `{exe, pathIncludes}`, so toggling or renaming an app (line 263) or editing it (558) would silently strip `bundleId` and stop tracking on a Mac. The editor must show and keep `bundleId`. Seeding is `ON CONFLICT(id) DO NOTHING` (`store/applications.rs:33-34, 52-59`). An M1 tester's database keeps exe-only built-ins, and later bundle-id fixes (§11 "Bundle ids drift") never arrive. Depends on ai-tools-plan W1 and W5 (`matchers_customised`, matcher refresh on seed); otherwise ship the §4 `bundleId` matchers in M1's defaults. `matchers_json` isn't synced, so the server is unchanged | L |
| 12 | App picker, Browse | `win32.rs:313-358, 622-679`; `commands.rs:338-382` | `NSWorkspace.runningApplications` with `activationPolicy == regular`, minus our pid. Browse accepts `.app` bundles in `/Applications`, reads `Contents/Info.plist` and builds a `bundleId` matcher | M |
| 13 | Open the workspace | `workspace_link.rs:84-118` | `NSWorkspace.open(URL)` or `/usr/bin/open`; validation unchanged | S |
| 14 | Fatal error dialog | `lib.rs:270-302` | `NSAlert.runModal` on the main thread, not the dialog plugin's blocking call (deadlock risk); paths from `app_data_dir`/`app_log_dir` | S |
| 15 | Notifications | `lib.rs:84-95, 250-266` | Check or request permission first; correct app attribution needs a signed bundle | S |
| 16 | Webview, fonts | `vite.config.ts:19-20`; `tokens.css:23-26` | `build.target` adds `safari16` (macOS 13.0 ships Safari 16.1's WebKit). Eighteen `color-mix(in srgb, var(…) …)` declarations (e.g. `apps/desktop/src/styles/app.css:204`, `indicator.css:26`, `packages/ui/src/base.css:70`) need Safari 16.2 (macOS 13.1) and can't be transpiled. Set `minimumSystemVersion` to `"13.1"` (§6, §10) or add plain-colour fallbacks. `--sp-font-mono` adds `ui-monospace, 'SF Mono', Menlo`. The UI fonts are bundled and look the same on both. Test the clipboard fallback | S |
| 17 | Shortcuts | `keyboard.ts:51-91`; `Shell.tsx:199, 221`; `Onboarding.tsx:295` | Cmd as the main modifier when `AppInfo.platform` is `macos`; key caps ⌘ ⇧; Cmd+, opens Settings. Parameterise `keyboard.test.ts` | S |
| 18 | Copy, contract | About 30 strings: onboarding, settings (`shared.tsx:213-263`), `status.ts:81`, Rust errors, `shared-types` docs, two web strings | Wording per platform: "when you log in", Login Items (macOS 13–14) or Login Items & Extensions (macOS 15+), Keychain, menu bar, `.app`, ⌘ | M |
| 19 | Packaging config, icons | `tauri.conf.json:33-54`; `scripts/generate-icons.mjs:36-50` | `tauri.macos.conf.json` (§6). Keep the `icon.icns` that `tauri icon` writes. App icon on Apple's grid; menu-bar glyphs (§10) | M |
| 20 | Probe, live tests | `examples/probe.rs`; `tests/windows_live.rs`, `startup_registry.rs`, `cloud_credentials.rs` | The probe pumps a `CFRunLoop` (a CLI has no app run loop). Ignored `tests/macos_live.rs`: open TextEdit, check frontmost pid, idle, lock, running apps; a scratch Keychain round trip; a `test:live` script | M |
| 21 | Docs | README; `architecture.md:27` ("macOS / Linux (not claimed)"); `installation.md`, `testing.md`, `privacy.md` | macOS install, build, paths, checklist (§8), privacy note (§5) | M |
| 22 | Signing, notarization, CI | None (unsigned Windows, no `.github/`) | §6, §7. Run `npm run check:secrets` on the Mac build. `defaultTargets` (`scripts/supabase/secret-scan.mjs:289-312`) requires `target/release/studio-pulse.exe` (the NSIS installers are optional), so it fails on macOS as is. Add `target/universal-apple-darwin/release/studio-pulse` and the `.app`. Scan the app, not the DMG, which is compressed | L |
| 23 | AI tools | ai-tools-plan W1–W8 | The owner's scope (ai-tools-plan §8): Claude, ChatGPT, Grok Bot, Grok Build, Windsurf, Copilot, Gemini and Perplexity as `bundleId` built-ins (ids in ai-tools-plan §3), plus the terminal CLIs. The terminal is tracked as a window like any app: a `terminal` built-in with `bundleId` matchers for Terminal (`com.apple.Terminal`), iTerm2 (`com.googlecode.iterm2`) and the other hosts once probed. Opt-in CLI detection credits the AI CLI running inside the front terminal instead: a process walk with `proc_listallpids`, `proc_pidinfo(PROC_PIDTBSDINFO)`, `proc_pidpath` (iTerm2 `iTermServer` hop, tmux blind spot). Claude Code is matched by path (`~/.local/share/claude/versions/`, Caskroom, npm) or signing id | L |

## 4. The macOS app registry

Ids and categories are the same as on Windows. "Source found" means a Homebrew cask or per-version
Info.plist record, not a check on a Mac. M2 confirms every id on a real Mac with
`osascript -e 'id of app "<name>"'` or `mdls -name kMDItemCFBundleIdentifier <path>.app`.

| Id | Windows match | macOS `bundleId` | Status |
| --- | --- | --- | --- |
| `figma` | `Figma.exe`, `Figma Beta.exe` | `com.figma.Desktop`, `com.figma.DesktopBeta` | source found |
| `adobe-illustrator` | `Illustrator.exe` | `com.adobe.illustrator`, `com.adobe.Illustratorbeta` | source found |
| `adobe-photoshop` | `Photoshop.exe` | `com.adobe.Photoshop` (same id every year) | source found |
| `affinity-designer` | `Designer.exe` with path `Affinity`, `Affinity Designer*.exe` | `com.seriflabs.affinitydesigner`, `com.seriflabs.affinitydesigner2`; v3 app `com.canva.affinity` (§11) | source found |
| `coreldraw` | `CorelDRW.exe` | `com.corel.coreldrawsuite.*.coreldraw` (year in the id) | source found; App Store build to confirm on a Mac |
| `inkscape` | `inkscape.exe` | `org.inkscape.Inkscape` | source found |
| `adobe-after-effects` | `AfterFX.exe`, `AfterFX*.exe` | `com.adobe.AfterEffects` | source found |
| `adobe-premiere-pro` | `Adobe Premiere Pro.exe`, `Adobe Premiere Pro*.exe` | `com.adobe.PremierePro.*` (major version in the id) | source found |
| `davinci-resolve` | `Resolve.exe` | `com.blackmagic-design.DaVinciResolve` | source found; Studio and App Store builds to confirm on a Mac |
| `adobe-media-encoder` | `Adobe Media Encoder.exe`, `Adobe Media Encoder*.exe` | `com.adobe.ame.application.*` | source found |
| `blender` | `blender.exe` | `org.blenderfoundation.blender` | source found |
| `cinema-4d` | `Cinema 4D.exe`, `Cinema 4D*.exe` | `net.maxon.cinema4d` | source found (v25) |
| `houdini` | `houdini.exe`, `houdinifx.exe`, `houdinicore.exe`, `happrentice.exe`, `hindie.exe` | `com.sidefx.Houdini*` | Indie found; FX, Core, Apprentice to confirm on a Mac |
| `adobe-indesign` | `InDesign.exe` | `com.adobe.InDesign` | to confirm on a Mac (2009 source only) |
| `adobe-audition` | `Adobe Audition.exe`, `Adobe Audition*.exe` | `com.adobe.Audition` | source found (v14) |
| `adobe-lightroom` | `Lightroom.exe` | `com.adobe.lightroomCC`, `com.adobe.LightroomClassicCC7` | source found |
| `adobe-substance-3d-painter` | `Adobe Substance 3D Painter.exe`, `Substance Painter.exe` | unknown; match the executable `Adobe Substance 3D Painter` | to confirm on a Mac |
| `krita` | `krita.exe` | `org.krita` | source found |
| `gimp` | `gimp.exe`, `gimp-*.exe` | `org.gimp.gimp-*` (major.minor in the id) | source found |
| `framer` | `Framer.exe` | `com.framer.electron` | source found |
| `vscode` | `Code.exe` with path `Microsoft VS Code`, `Code - Insiders.exe` | `com.microsoft.VSCode`, `com.microsoft.VSCodeInsiders` | source found |

Not built-ins: `com.studiopulse.desktop` (never matched), `com.apple.loginwindow` (treated as
locked; to confirm on a Mac) and the Creative Cloud launcher `com.adobe.acc.AdobeCreativeCloud`.

## 5. Permissions and privacy

| What | macOS API | Prompt or setting |
| --- | --- | --- |
| Foreground and running apps; lock, screen saver, user switching, sleep | `NSWorkspace`, `NSRunningApplication`, workspace and distributed notifications, `CGSessionCopyCurrentDictionary` | None |
| Idle time | `CGEventSourceSecondsSinceLastEventType` | None expected; confirm the app never appears under Input Monitoring |
| Sign-in session | Login keychain | None; a keychain "allow access" dialog for unsigned builds and after a signing-identity change |
| Open at login | `SMAppService` | Nothing to grant; macOS shows a "login item added" notice, and the user can turn it off in System Settings › General › Login Items (macOS 13–14) or Login Items & Extensions (macOS 15+) |
| Notifications | Notification Center | The standard allow prompt, once |

- **Never requested:** Screen Recording, Accessibility, Input Monitoring, Automation, Full Disk
  Access, camera, microphone, location. Window titles would need Screen Recording or Accessibility,
  and Studio Pulse never reads them, so [privacy.md](privacy.md) holds: bundle ids and paths are
  used in memory to match the app, and only the application id and name are stored and synced.
- **Users can check:** Studio Pulse appears in no Privacy & Security list. It appears only in
  System Settings › Notifications and, when on, General › Login Items (macOS 13–14) or Login Items
  & Extensions (macOS 15+). No App Sandbox: not needed outside the App Store, and it would block the
  single-instance socket in `/tmp`. That socket is one fixed path for every user
  (`/tmp/com_studiopulse_desktop_si.sock`, umask permissions, nothing per user). A second logged-in
  user's launch either gets EACCES, and the plugin then runs without single-instance protection, or
  connects and hands its launch to the first user's instance and exits. On macOS, add a guard with
  `NSRunningApplication.runningApplicationsWithBundleIdentifier` (it lists only this session), or
  patch the plugin to use a per-user path.
- **No privacy manifest:** no `PrivacyInfo.xcprivacy` is needed. Apple enforces required-reason
  declarations when an app is uploaded to App Store Connect, and a Developer ID app isn't. Revisit
  only for the Mac App Store.
- **`privacy.md` edits:** the idle API per OS, the Mac paths, a bundle-id example next to `Designer.exe`.

## 6. Packaging, signing and notarization

| | Testers (M1, M2) | Public release (M3) |
| --- | --- | --- |
| Signature | Ad hoc (`signingIdentity` `-`); Apple silicon won't run arm64 code with no signature at all | Developer ID Application, hardened runtime, secure timestamp |
| Notarization | None | `notarytool`: Tauri notarizes the `.app`; the `.dmg` is an extra step. Both stapled |
| First open | Blocked. Since macOS 15 Control-click › Open no longer bypasses it: try to open, then within about an hour System Settings › Privacy & Security › **Open Anyway** and the password. Testers may instead run `xattr -dr com.apple.quarantine "/Applications/Studio Pulse.app"` | The usual "downloaded from the internet" confirmation only |
| Keychain | An "allow access" prompt after every new build | No prompt across updates (same Team ID and bundle id) |
| Open at login | May report "not found" after each new build | Reliable |
| Cost | None | US$99 a year |

- **Ship to users only with the final Developer ID.** Keychain access, the login item and updates
  are tied to it, so a later change makes every user approve again.
- **Enrollment:** as an organisation you need a legal entity (Apple accepts no DBAs or trade
  names), its D-U-N-S number (free; up to 5 business days), authority to sign, and a public website
  on the domain of your email. Apple shows the entity's legal name, so users see "Studio Pulse" only
  if the entity is called that. As an individual, Apple shows the owner's legal name. It may take
  days to weeks (estimate).
- **Certificate:** only the Account Holder can create the Developer ID Application certificate.
  Without a Mac, make the CSR and `.p12` with `openssl` (common practice, not in Tauri's docs). Keep
  them safe: a lost key means a new certificate. **Notarization:** an App Store Connect API key
  (Developer access); its `.p8` downloads once.
- **Config:** a new `src-tauri/tauri.macos.conf.json`, merged by Tauri on macOS: `bundle.targets`
  `["app", "dmg"]`, `bundle.icon` restated in full with `icons/icon.icns` (JSON Merge Patch replaces
  arrays), or simpler: `icons/icon.icns` added to the base list in `tauri.conf.json:40-45`, which
  Windows ignores (`generate-icons.mjs:37-45` must copy it), and `bundle.macOS` with
  `minimumSystemVersion` `"13.0"` (`"13.1"` if `color-mix()` stays without fallbacks, item 16) and
  `hardenedRuntime` `true`. No entitlements file unless a signed
  build fails (then only `allow-jit` or `disable-library-validation`).
- **DMG:** `xcrun notarytool submit <dmg> --wait`, then `xcrun stapler staple <dmg>`. Verify the app with
  `codesign -dv --verbose=4` and `spctl -a -vvv -t exec`; the DMG with
  `spctl -a -vvv -t open --context context:primary-signature`; both with `xcrun stapler validate`. The signing
  and notarization variables are listed in §7.

## 7. Building

Tauri can't cross-compile Mac bundles from Windows, and the repository has no CI yet.

- **Workflow:** a new `.github/workflows/macos.yml` on GitHub's arm64 `macos-15` runner (pinned,
  not `macos-latest`), run on `workflow_dispatch` and `v*` tags, not every push, plus a test-only
  job on `macos-15-intel`, because the arm64 runner runs only the arm64 slice.
- **Steps:** Node 24; Rust stable with `aarch64-apple-darwin` and `x86_64-apple-darwin`; cargo
  cache (`Swatinem/rust-cache`); `npm ci` and the portable test suites; a new `build:mac` script
  (`tauri build --target universal-apple-darwin`); `npm run check:secrets` on the `.app` (item 22);
  from M3, notarize and staple the DMG; upload it as an artifact or draft release.
- **Output:** one universal DMG for Apple silicon and Intel (about twice the size and build time),
  in `apps/desktop/src-tauri/target/universal-apple-darwin/release/bundle/dmg/`. Estimate: 15–30
  minutes cold; free in a public repository, US$0.062 a minute (about US$1–2 a build) in a private
  one. On CI (`CI=true`), Tauri passes `--skip-jenkins` and skips the Finder layout.
  `TAURI_BUNDLER_DMG_IGNORE_CI=true` turns it back on, though Finder automation may fail on a
  hosted runner. Notarization can stall: give
  the step a timeout and one retry.

The owner adds, under Settings › Secrets and variables › Actions (M1 and M2 need only the variables):

| Name | Kind | What |
| --- | --- | --- |
| `STUDIO_PULSE_SUPABASE_URL`, `STUDIO_PULSE_SUPABASE_PUBLISHABLE_KEY`, `STUDIO_PULSE_WORKSPACE_URL` | Variables | The same public values as the Windows build; never a secret or service-role key (`build.rs` refuses one) |
| `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `KEYCHAIN_PASSWORD` | Secrets (M3) | The `.p12` in base64, its password, the identity name, a password for the runner's temporary keychain |
| `APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_P8` | Secrets (M3) | Notarization key; the workflow writes the `.p8` to a file for `APPLE_API_KEY_PATH` |
| `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Secrets (M4) | Updater signing key |

## 8. Testing on a real Mac

These mirror [testing.md](testing.md) §3. Use the CI build on macOS 13+, on Apple silicon and on
Intel if supported (§10). Developers can run `npm run probe` alongside.

| # | Check | Steps | Expected |
| --- | --- | --- | --- |
| 1 | First open | Download the DMG, drag to Applications, open | Tester build: blocked, then Open Anyway works. Signed: one standard confirmation. Then onboarding and the menu bar icon |
| 2 | No extra permissions | After onboarding, open Privacy & Security | Not listed under Screen Recording, Accessibility, Input Monitoring or Automation |
| 3 | Open at login | Turn on, log in again; turn off; separately, remove it in System Settings | Starts in the menu bar while on (listed in Login Items on macOS 13–14, Login Items & Extensions on macOS 15+); doesn't start when off; the app shows the System Settings change |
| 4 | Detection, switching | Figma, After Effects, Blender 30 s each; then Figma 20 s → Blender 20 s → Figma 20 s | Each shown as current with a ~30 s interval; three intervals, no overlap |
| 5 | Full screen, Spaces, Cmd-Tab | Photoshop full screen; swipe Spaces; switch stages; hold Cmd-Tab; open Mission Control; click the menu bar icon on a second display's menu bar | The app in front is credited; the indicator shows over full screen; no switch until one is committed |
| 6 | Idle | Idle timeout 1 min; Photoshop in front, no input for 3 min | As Windows check 8 |
| 7 | Sleep, lock, user switching | Apple menu › Sleep 5+ min; Ctrl+Cmd+Q 2 min; the screen saver; switch user and back, with Studio Pulse running in both accounts | Each ends the interval; nothing credited while asleep, locked, in the screen saver or away; each account keeps its own running instance |
| 8 | Frozen app | Beachball Blender or After Effects with a heavy operation | Time stays credited to that app |
| 9 | Menu bar only | Close the main window; Figma in front for 10 min; run `pmset -g assertions` | No Dock icon; no gaps in tracking (App Nap); Studio Pulse holds no assertion that prevents idle system sleep |
| 10 | Reopen, single instance | While running, click the Dock icon or double-click the app in Finder | The window comes forward; one menu bar icon |
| 11 | Quit, crash | Cmd+Q; Dock › Quit; log out with it running; Force Quit and restart | Quits each time (`shutdown`) without blocking logout; after Force Quit, `recovered` and no duplicates |
| 12 | Keychain | Sign in, quit, start again | Still signed in; `security find-generic-password -s com.studiopulse.desktop` finds one item; no prompt on a signed build |
| 13 | Offline sync, pause | As Windows checks 11 and 12 | Same |
| 14 | Shortcuts, links | Cmd+1…7, Cmd+,, Cmd+Shift+P; click Tasks | Each works; the browser opens the workspace |
| 15 | Add an application | Pick a running app; browse for an `.app` | A `bundleId` matcher is created and matches |
| 16 | Menu bar appearance | Light and dark; a crowded menu bar on a notched MacBook; click the icon on a second display's menu bar | Readable in both; app still reachable from the Dock or by reopening |

Record results (pass/fail, macOS version, chip, app versions) in the release notes.

## 9. Milestones

| Milestone | §3 items | Exit criterion |
| --- | --- | --- |
| M1: launches and syncs, unsigned | 7, 10, 13, 14, 16, 17, 19 (`.icns`), 22 (CI, ad hoc); stubs elsewhere | CI produces a universal DMG. On a Mac it opens via Open Anyway, completes onboarding, signs in, stays signed in after a restart and opens the workspace. Windows suites still pass |
| M2: tracking parity | 1–6, 8 (code), 9, 11 (after ai-tools-plan W1, W5), 12, 15, 18, 20 | §8 checks 4–11 and 13–16 pass on a real Mac; the probe has recorded the bundle id of every built-in app the tester has; §4 updated |
| M3: signed, notarized release | 22 (Developer ID, notarization), 8 (verified), 21, final icons | A Mac that never had a test build downloads the DMG and opens it with only the standard confirmation; `spctl` accepts it; the full §8 checklist passes |
| M4: auto-update (optional) | `tauri-plugin-updater`; `latest.json` with `darwin-aarch64` and `darwin-x86_64`; no update from a translocated path | Version N updates to N+1 in place, with no keychain prompt and the login item kept |

## 10. What the owner must provide or decide

| Item | Needed by | Recommendation |
| --- | --- | --- |
| A Mac, or a tester with one | M1 | Needed at every milestone: CI can't click Open Anyway or check the menu bar |
| Apple Developer Program | M3; start early | Enroll as an organisation if the legal entity's name is acceptable to show (Apple shows the legal name, never a trade name) |
| Minimum macOS | M1 | 13 Ventura: `SMAppService` needs it; its WebKit is Safari 16's. 13.1 if `color-mix()` stays without fallbacks (item 16) |
| Intel Macs | M1 | Yes, through the universal build. Apple says macOS 26 is the last Intel release; review in about two years (estimate) |
| Dock icon, menu bar click | M2 | Dock icon only while the main window is open. As on Windows, a left click on the menu bar icon opens the indicator, a right click the menu |
| Icons | M2 | A macOS version of the Figma "Icon" frame on Apple's grid (824 px rounded body in a 1024 px canvas; macOS 26 puts icons off the grid on a grey tile), and four monochrome menu-bar glyphs, one per state |
| Repository visibility | M1 | Decides whether CI minutes cost anything |

## 11. Risks and open questions

- **Lock detection** has no documented API. The distributed notifications and
  `CGSSessionScreenIsLocked` (used by Chromium) can change between releases. Idle detection is the
  safety net, besides `com.apple.loginwindow` in front (item 1, to confirm). `Unknown` counts as
  `Active` (`tracker/types.rs:104-106`), so a missed lock is split out as idle only after the idle
  threshold (default 5 min, `types.rs:186, 201`), and only when "pause when idle" is on. The
  time-gap check catches sleep only. Re-test on each macOS release.
- **Frontmost value:** `NSRunningApplication` refreshes only when the main run loop turns, so keep
  the main thread free (`CGWindowList` + `proc_pidpath` can cross-check). Whether Spotlight,
  Notification Center or menu-bar utilities become frontmost is unconfirmed; at worst, a short
  switch away.
- **Login-launch detection:** `SMAppService.mainApp` can't pass `--autostart`, which "Start
  minimized" relies on. Try the launch Apple Event (`keyAELaunchedAsLogInItem`, untested with
  `SMAppService`), then a bundled LaunchAgent via `SMAppService.agent` that passes `--autostart`,
  else start minimized on every launch.
- **Idle:** `HIDSystemState` ignores synthetic input ("mouse jiggler" tools). Check Screen Sharing.
- **Bundle ids drift** with Adobe's yearly releases, betas and App Store builds. Globs cover known
  patterns; the probe confirms the rest. InDesign, Substance 3D Painter and three Houdini editions
  have no reliable source.
- **Affinity v3** (`com.canva.affinity`) is one app for Designer, Photo and Publisher; counting it as
  Designer overstates design time. Decide whether it gets its own id, on Windows too.
- **Tauri 2.13** renames the template-icon API to `icon_templated`; upgrade separately.
- **Signing identity:** changing it later re-prompts every user (§6), so settle organisation or
  individual first. An app run from the DMG or Downloads (App Translocation) can't register at
  login or update; detect it and ask the user to move the app to Applications.

## Sources

- Apple APIs: https://developer.apple.com/documentation/appkit/nsworkspace/frontmostapplication, https://developer.apple.com/documentation/coregraphics/cgeventsource/secondssincelasteventtype(_:eventtype:), https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains, https://developer.apple.com/documentation/servicemanagement/smappservice, https://developer.apple.com/documentation/foundation/processinfo/activityoptions, https://keith.github.io/xcode-man-pages/clock_gettime.3.html
- Lock state: https://developer.apple.com/forums/thread/850327, https://chromium.googlesource.com/chromium/src/+/205191a32c9db91062c5342e901b2da2d67a49e5/ui/base/idle/idle_mac.mm
- Distribution: https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution, https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unidentified-developer-mh40616/mac, https://www.macrumors.com/2024/08/06/macos-sequoia-gatekeeper-security-change/, https://developer.apple.com/programs/, https://developer.apple.com/help/account/membership/program-enrollment/, https://developer.apple.com/support/D-U-N-S/, https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api
- Tauri: https://v2.tauri.app/distribute/macos-application-bundle/, https://v2.tauri.app/distribute/sign/macos/, https://v2.tauri.app/distribute/pipelines/github/, https://v2.tauri.app/learn/system-tray/, https://v2.tauri.app/develop/configuration-files/; the single-instance plugin (`plugins/single-instance/src/platform_impl/macos.rs` in tauri-apps/plugins-workspace) and the DMG bundler (`tauri-bundler` `src/bundle/macos/dmg/mod.rs`)
- CI and platform: https://docs.github.com/en/billing/reference/actions-runner-pricing, https://docs.github.com/en/actions/reference/runners/github-hosted-runners, https://macrumors.com/2026/06/08/apple-announces-macos-golden-gate
- Bundle ids: https://formulae.brew.sh/api/cask/figma.json (and other casks), https://doesitarm.com/app/premiere-pro (and other app pages)
