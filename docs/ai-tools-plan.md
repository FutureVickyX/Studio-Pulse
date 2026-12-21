# AI tools tracking: plan

Date: 21 December 2026. Written by Claude Code for the owner and for Codex, who will implement it.
Nothing here is built or tested. "Verified" in §3 means a vendor or package-manager source was
found, not that a probe ran on a real install. The macOS port is in [macos-plan.md](macos-plan.md).

## 1. Summary

Desktop AI apps can be tracked exactly like Figma today, with no new data: Claude, ChatGPT (which
absorbed the Codex app in July 2026), Grok Bot, Grok Build (the renamed Cursor), Windsurf, Copilot, Gemini, and Perplexity . They
become built-ins in a new **AI tools** category, matched by exe and path.

What Studio Pulse reads today can't see terminal CLIs (Claude Code, Codex CLI, Gemini CLI, Copilot
CLI), because the terminal owns the window. It can't see web-only tools (Grok on the web,
Midjourney, Runway, Krea, Firefly), because the browser owns the window and no titles or URLs are
read. IDE extensions count as the IDE.

**Recommendation:** ship the category and the verified desktop apps (M1), then the rest once each
has been probed (M2). Add **opt-in** terminal detection (M3). It reads a new kind of data: while a
terminal is in front, the list of all running programs (names and parent links only), keeping only
those started from that terminal, held in memory only. Leave web-only tools untracked for now.

## 2. How tracking works today

- **Registry.** `packages/shared-types/data/default-applications.json` holds 21 apps
  (`{ id, displayName, category, enabledByDefault, matchers }`), shared by Rust
  (`registry/mod.rs:18-19`) and TypeScript (`index.ts:68-70`). The local `applications` table
  (`0001_init.sql:17-30`) is `STRICT`, with a `CHECK` on the nine categories.
- **Probe.** Each second it reads the process that owns the foreground window and its full path
  (`win32.rs:125-129, 406-435`). It reads no window titles (`win32.rs:19-21`,
  `platform/mod.rs:3-5`) and no command lines (no such API in `win32.rs:3-12`), and it walks no
  process tree. Its one whole-system snapshot only reads a single pid's image name when
  `OpenProcess` fails (`win32.rs:459-488`). UWP apps are resolved through `ApplicationFrameHost.exe`, and MSIX apps match
  by their real exe and `WindowsApps` path.
- **Matching** (`registry/matching.rs`, `mod.rs:161-185`). `exe` is a case-insensitive glob on the
  file name, and `pathIncludes` a substring of the path. Path + exact ranks highest, then path +
  wildcard, exact, and wildcard; on equal rank a user-defined app beats a built-in. A disabled
  winner means untracked (no fall-through). Custom apps take an `.exe` pattern plus an optional
  "Path contains" filter (`MatcherEditor`, `ApplicationsSettings.tsx:450-520`, used at 817);
  picking a running app fills in only the exe (657).
- **New built-ins.** They are seeded at every start with `ON CONFLICT DO NOTHING`
  (`store/applications.rs:28-59`). After onboarding they arrive disabled, with only the static line at
  `ApplicationsSettings.tsx:155-156`, and
  later matcher fixes never reach existing installs. Only the matched id and a display-name
  snapshot are stored and synced (`cloud/sync.rs:664-682`).
- **Promises** (`privacy.md:3, 26-43`; `architecture.md:419-426`; `PrivacySettings.tsx:25-38`):
  "creative application", enabled apps only, no titles or URLs, paths in memory. None mentions
  child processes.

## 3. The AI tools and how each one runs

| Tool | Vendor | Surfaces | Windows process | macOS bundle id | CLI process | Verified |
| --- | --- | --- | --- | --- | --- | --- |
| Claude desktop (Chat, Cowork, Code) | Anthropic | desktop, web, mobile | `Claude.exe` in `WindowsApps\Claude_<ver>_<arch>__pzs8sxrjxfjjc\app\`; legacy `%LOCALAPPDATA%\AnthropicClaude\app-<ver>\claude.exe`. Helper `claude.exe` under the user profile is not the CLI (seen on the owner's PC at `%APPDATA%\Claude\claude-code\<version>\<build-id>\claude.exe`; 3P builds: `%LOCALAPPDATA%\Claude-3p\claude-code\…`; offline installer: inside the package) | `com.anthropic.claudefordesktop` | helper only | yes |
| Claude Code CLI | Anthropic | terminal; same engine in the Code tab, IDEs, web | native installer: `%USERPROFILE%\.local\bin\claude.exe` (versions in `%USERPROFILE%\.local\share\claude`; present on the owner's PC). WinGet `Anthropic.ClaudeCode` and npm (optional dependency `@anthropic-ai/claude-code-win32-x64`) install the same native binary in other folders, so no `pathIncludes` | n/a (signed `com.anthropic.claude-code`) | `claude`; macOS may show the version file name | yes |
| ChatGPT desktop (Chat, Work, Codex); ChatGPT Classic | OpenAI | desktop, web, mobile | MSIX `OpenAI.Codex_<ver>_x64__<id>\app\ChatGPT.exe` (earlier `Codex.exe`), bundled `resources\codex.exe`. new app's Store id `9PLM9XGG6VKS`. Classic: `ChatGPT.exe` (Store `9NT1R1C2HH7J`), package to confirm; Classic retires on 30 Jan 2027 | `com.openai.codex`; Classic `com.openai.chat` | bundled `codex` | yes; Classic to confirm |
| Codex CLI | OpenAI | terminal | `codex.exe` in `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin`; npm: `node.exe` starts `codex.exe` | n/a | `codex` | yes |
| IDE extensions: Claude Code, Codex, GitHub Copilot | Anthropic, OpenAI, GitHub | VS Code and forks, JetBrains, Visual Studio | bundled `claude.exe` / `codex.exe app-server` as IDE children; Copilot has none of its own (`copilot-language-server.exe` in Visual Studio) | n/a | bundled | Codex yes, others to confirm |
| Grok (chat) | xAI | web, mobile, X; no desktop chat app | browser | n/a | n/a | yes |
| Grok Bot | xAI | desktop client (beta since Aug 2026), mobile | probably `Grok Bot.exe`: to confirm | to confirm | n/a | to confirm |
| Grok Build (Cursor until 30 Nov 2026) | SpaceXAI | desktop IDE | still `Cursor.exe` in `%LOCALAPPDATA%\Programs\cursor\` (updates may move it to `Cursor_`) | `com.todesktop.230313mzl4w4u92` | `cursor`, `grok-build` | yes |
| Grok Build CLI (was `cursor-agent`) | SpaceXAI | terminal | `grok.exe`, `gork.exe`, `agent.exe` (copies of `agent-host.exe`) in `%USERPROFILE%\.grok\bin`; `GROK_HOME` moves `bin`, so a `.grok` path filter misses custom homes | n/a | `grok` (may show as `agent-host`) | yes |
| Gemini app | Google | desktop (Windows since Sep 2026), web, mobile | to confirm (installer `GeminiSetup.exe`) | `com.google.GeminiMacOS` | n/a | to confirm |
| Gemini CLI | Google | terminal (Node.js) | `node.exe`; only the command line (`@google/gemini-cli`) identifies it | n/a | `gemini` (node) | yes |
| Antigravity, Antigravity IDE | Google | agent app; VS Code-based IDE | `Antigravity.exe`, `Antigravity IDE.exe` in `%LOCALAPPDATA%\Programs\Antigravity IDE\` (pre-2.0 installs ran the IDE as `Antigravity.exe`; the updater can relocate into a `_` subfolder) | `com.google.antigravity`, `com.google.antigravity-ide` | `antigravity-ide` | yes (forum and Chocolatey reports) |
| Microsoft Copilot; Microsoft 365 Copilot | Microsoft | desktop (Copilot preinstalled), web, mobile | Copilot: package `Microsoft.Copilot_8wekyb3d8bbwe`, was `Copilot.exe`, 2026 build `mscopilot.exe` with a bundled `msedge.exe`. 365: `M365Copilot.exe` (was `WebViewHost.exe`) | `com.microsoft.m365copilot` (the `microsoft-copilot` cask's pkg id, container and prefs); Microsoft 365 Copilot to confirm | n/a | to confirm |
| GitHub Copilot CLI | GitHub | terminal | WinGet `GitHub.Copilot`; npm pulls a native Windows build through the optional dependency `@github/copilot-win32-x64` (to confirm whether `copilot.exe` runs as a child of `node.exe`) | n/a | `copilot` | WinGet id yes; exe name to confirm |
| GitHub Copilot app | GitHub | desktop (GA June 2026) | probably `GitHub Copilot.exe`: to confirm | `com.github.githubapp` | n/a | to confirm |
| Devin Desktop (was Windsurf) | Cognition | desktop IDE; Devin CLI | `Devin.exe` (was `Windsurf.exe`); the CLI is also `devin.exe`, in `%LOCALAPPDATA%\devin\bin\` | `com.exafunction.windsurf` | `devin` | yes |
| Perplexity; Comet browser | Perplexity | desktop app; AI browser | app to confirm; `comet.exe` in `%LOCALAPPDATA%\Perplexity\Comet\Application\` | `ai.perplexity.macv3`, `ai.perplexity.comet` | n/a | to confirm |
| LM Studio | Element Labs | desktop, `lms` CLI | `LM Studio.exe` in `%LOCALAPPDATA%\Programs\LM Studio\` | `ai.elementlabs.lmstudio` | `lms` | to confirm |
| Ollama | Ollama | tray and chat app, CLI, always-on server | `ollama app.exe` (window, to confirm it owns the chat window); `ollama.exe` (server, CLI) | `com.electron.ollama` (`com.ollama.ollama` is only the launchctl label) | `ollama` | to confirm |
| Comfy Desktop | Comfy Org | desktop (Electron) | to confirm (older `ComfyUI.exe`); generation runs in `python.exe` | `com.todesktop.241012ess7yxs0e` | `python`, `comfy` | to confirm |
| Kiro, Trae, Zed, Warp | Amazon, ByteDance, Zed, Warp | IDEs; agentic terminal | `Kiro.exe`, `kiro-cli.exe`, `Trae.exe`, `warp.exe` to confirm; `Zed.exe` | `dev.kiro.desktop`, `com.trae.app`, `dev.zed.Zed`, `dev.warp.Warp-Stable` | `kiro-cli`, `zed` | mixed |
| Topaz Photo, Topaz Video | Topaz Labs | desktop, host-app plugins | to confirm | `com.topazlabs.TopazPhoto` (may differ) | n/a | to confirm |
| Web only: Midjourney, Runway, Krea, Firefly, AI Studio, NotebookLM, Ideogram, Leonardo, Suno, ElevenLabs, v0, Lovable, Bolt, DeepSeek, Le Chat; claude.ai, chatgpt.com, gemini.google.com, grok.com | various | browser (Firefly inside Photoshop counts as Photoshop) | browser process | n/a | n/a | not checked one by one |

**Probe record, owner's PC, 21 December 2026** (process list and installed packages, read once;
not yet with `npm run probe`):

| App | Package family | Window process path |
| --- | --- | --- |
| Claude | `Claude_pzs8sxrjxfjjc` | `C:\Program Files\WindowsApps\Claude_19.39161.4.0_x64__pzs8sxrjxfjjc\app\Claude.exe` |
| ChatGPT (Codex) | `OpenAI.Codex_2p2nqsd0c76g0` | `C:\Program Files\WindowsApps\OpenAI.Codex_26.1215.5372.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe`, with the bundled `…\app\resources\codex.exe` running beside it |
| Claude Desktop helper | n/a | `%APPDATA%\Claude\claude-code\2.1.353\f5626b3f7bde\claude.exe` |
| Claude Code CLI | n/a | installed at `%USERPROFILE%\.local\bin\claude.exe` |

So `Claude.exe` + `__pzs8sxrjxfjjc` and `ChatGPT.exe` + `OpenAI.Codex_` match the real paths. A
separate `OpenAI.CodexPrimaryRuntime…` package is also installed; it owns no window.

## 4. Three tiers

### (a) Desktop apps: built-ins in a new "AI tools" category

| id | Display name | Matchers | Batch |
| --- | --- | --- | --- |
| `claude` | Claude | `Claude.exe` + `__pzs8sxrjxfjjc` (MSIX folders are `Claude_<ver>_<arch>__pzs8sxrjxfjjc`; the family name `Claude_pzs8sxrjxfjjc` never appears whole in a path); `claude.exe` + `AnthropicClaude` | M1 |
| `chatgpt` | ChatGPT | `ChatGPT.exe`; `Codex.exe` + `OpenAI.Codex_` (covers the Codex app and Classic) | M1 |
| `grok-build` | Grok Build (Cursor) | `Cursor.exe`; add `Grok Build.exe` once seen | M1 |
| `terminal` (category `code`) | Terminal | `WindowsTerminal.exe`, `conhost.exe`, `cmd.exe`, `powershell.exe`, `pwsh.exe`, `wezterm-gui.exe`, `alacritty.exe`, `mintty.exe`. The terminal counts as a window like any app; with terminal detection on (tier b), the time goes to the AI CLI running inside it instead | M1 |
| `windsurf` | Windsurf | `Windsurf.exe` and `Devin.exe` (the 2026 rename), each + install folder. The CLI `devin.exe` in `%LOCALAPPDATA%\devin\bin\` collides without a path (matching is case-insensitive), so probe the app folder first | M2 |
| `grok-bot` | Grok Bot | to confirm; probe it first, since the owner asked for it | M2 |
| `microsoft-copilot` | Microsoft Copilot | `Copilot.exe`, `mscopilot.exe`, `msedge.exe`, each + `Microsoft.Copilot_` | M2 |
| `microsoft-365-copilot`, `github-copilot-app`, `gemini`, `perplexity` | as named | to confirm | M2 |

Out of scope by the owner's decision (21 December 2026): Antigravity, Kiro, Trae and the
local-model apps (Ollama, LM Studio, Comfy). Their §3 rows stay as research only.

All except `terminal` get category `ai` and are appended at the end of the JSON, so existing `sort_order` values and
web colour slots don't move. Several unrelated programs are called `claude.exe`, and `devin.exe`
matches `Devin.exe`, so those matchers need a `pathIncludes`. `msedge.exe` + `Microsoft.Copilot_`
outranks a plain `msedge.exe`, so Copilot's bundled Edge isn't counted as Edge. If Topaz is added,
it goes in `photo` and `video`. Comet is a browser and stays a custom app.

### (b) CLI tools in terminals

| Option | Reads | Verdict |
| --- | --- | --- |
| Terminal as a custom app (possible today) | nothing new | All terminal time becomes "Windows Terminal", with no split between Claude Code and git |
| **Process tree under the front terminal** | name and parent of every running process (one `CreateToolhelp32Snapshot`), kept only for that terminal's descendants; creation time per hop; full path only for candidates | **Recommended, opt-in.** No admin rights; milliseconds per snapshot (estimate) |
| Command line of `node.exe` children | full argv, which can hold prompts and API keys | Not now. It is the only way to see Gemini CLI |
| Terminal window title | the active tab's title | No: it breaks the "never reads window titles" promise |
| Tool hooks or OpenTelemetry | events Claude Code or Codex send to Studio Pulse | Later opt-in. Exact, but it edits other tools' settings. Every hook receives `cwd` and `transcript_path`; tool events carry commands and `file_path`; Stop carries `last_assistant_message`. That conflicts with `privacy.md:35-38` unless everything except the event name and time is dropped on receipt. `command` hooks need no port: a small helper can write to a named pipe |

How the recommended option works:

1. **Terminal hosts** (a list in the JSON): `WindowsTerminal.exe`, `OpenConsole.exe`,
   `conhost.exe`, `wezterm-gui.exe`, `alacritty.exe`, `mintty.exe`, `warp.exe`, and the shells
   `cmd.exe`, `powershell.exe`, `pwsh.exe`; also ConEmu, Tabby, Hyper and Wave once their exe
   names are probed. Windows may report a classic console's shell as its owner (to confirm). On
   Windows 11 (22H2 and later) Windows Terminal is the default terminal: a shell opened from
   Win+R, Start or Explorer is created by `explorer.exe` and handed off to Windows Terminal, so it
   is not a descendant of `WindowsTerminal.exe` and the walk misses it (inferred from the
   default-terminal design; probe it).
2. **Matcher flag.** A `host: "terminal"` matcher is tested only against descendants of a front
   terminal host, or against the front process when that process is the CLI itself. The walk
   tests only `host: "terminal"` matchers, and ordinary window matching ignores them except in
   that second case. Otherwise the bundled `…\OpenAI.Codex_…\resources\codex.exe` would match
   `Codex.exe` + `OpenAI.Codex_` (case-insensitive, rank 3) and be credited to ChatGPT instead of
   `codex-cli`.
3. **Built-ins:** `claude-code` (`claude.exe`), `codex-cli` (`codex.exe`), `copilot-cli`
   (`copilot.exe`), `grok-build-cli` (`grok.exe`; `agent.exe` and `agent-host.exe` with `.grok`).
   The Kiro and Devin CLIs follow once confirmed.
4. **Each tick,** with the setting on and a host in front, take one snapshot and walk it.
   - Accept a parent only if it started before the child (a PID-reuse guard).
     `PROCESSENTRY32W` has no creation time, so each hop needs
     `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)` + `GetProcessTimes`, as the cache does at
     `win32.rs:395-402`. A hop that can't be opened, such as an elevated one, ends the walk.
   - Reuse the snapshot code at `win32.rs:459-488`. Never log process names, paths or argv, not
     even at debug level.
   - Cap the depth and cache by (pid, creation time) for a few seconds.
   - Read paths for candidates only. An enabled CLI match wins.
5. **IDEs are not walked.** The terminal in VS Code or Grok Build counts as the IDE.

**Limits, stated in the UI and docs.** Since 1.18 every Windows Terminal window and tab runs in
one `WindowsTerminal.exe`, so the label means "some Windows Terminal window was in front while
Claude Code ran in any tab of any window". Gemini CLI is missed. Consoles handed off to Windows
Terminal as the default terminal may be missed (step 1). WSL is invisible, and so are elevated
terminals while Studio Pulse runs unelevated.

**Off by default.** The setting reads: "Detect AI coding tools in terminals: while a terminal is
in front, Studio Pulse reads the list of running programs (names and parent links only) and keeps
only those started from that terminal. Names are used in memory only; only the matched tool's name
is stored."

**Docs and copy, in the same pull request:** `privacy.md:3, 26-28, 41-43, 66-70` (the log never
contains executable paths or which application you used, so the walk logs nothing),
`architecture.md:227-237` (matcher rules, for `host`), `architecture.md:419-426, 548`, `platform/mod.rs:3-5`, `win32.rs:19-21`, `PrivacySettings.tsx:25-38`,
`ApplicationsSettings.tsx:155-156` and `README.md:6-10`. Nothing new is uploaded, so
`supabase.md:361-362` stays true.

### (c) Web-only tools and IDE extensions

| Option | Verdict |
| --- | --- |
| Not tracked: browser time stays the browser's | **Recommended for this phase.** Honest, but Midjourney, Runway, Krea, Firefly and Grok on the web go unrecorded |
| Browser title, or address bar via UI Automation | No. Titles leak chat names; the address bar is in effect browsing history and slows the browser |
| Companion browser extension with an AI-domain allowlist | Possible later opt-in. Accurate, but a separate product: store review, one install per profile, a local endpoint with a token. It reads every tab's URL inside the extension, which is why the address-bar row is rejected, so it needs an explicit exception to `privacy.md:37` and `PrivacySettings.tsx:36` ("Browsing history, URLs") and an update to `architecture.md:548` |
| A browser, Comet or a PWA as a custom app | Possible today; all of that browser's time becomes one app |

IDE extensions (Claude Code, Codex, GitHub Copilot) count as the IDE they run in: `vscode`, which
is off by default, or `grok-build`. Splitting IDE time by agent would need hooks or an IDE
extension, which is a later decision.

## 5. Product changes

- **Category `ai` ("AI tools", before `other`)** goes in the Rust enum (`registry/mod.rs:21-72`,
  test `tests.rs:173-183`), `index.ts:18-42`, Zod (`applications.ts:82`) and `architecture.md:244`.
  The `CHECK` can't be altered, so local migration **0003** rebuilds `applications` (nothing
  references it, so it is a plain copy). Older builds then refuse the database (`schema.rs:21, 77`):
  say so in the release notes.
- **Matcher flag `host`** in Rust, TypeScript and Zod. The duplicate check
  (`applications.ts:108-145`, `tests.rs:145-157`) includes it, and the picker's "Already listed"
  badge ignores it. The file `version` goes to 2.
- **Onboarding and Settings › Applications** group by category, so "AI tools" appears with no new
  layout. "Creative app" (Welcome step `Onboarding.tsx:152`, `privacy.md:3`) becomes "the apps you choose".
- **Existing users.** New built-ins arrive off, which is right, except where a new built-in has a
  `pathIncludes` matcher (`claude`, `chatgpt` with `Codex.exe`, later `devin-desktop` and
  `microsoft-copilot`). It then outranks a user's custom app on the same exe (rank 3 against 1),
  arrives disabled, and the process becomes Disabled, so that time silently stops being recorded.
  Rule: when seeding after onboarding, a new built-in must not outrank an enabled custom app with
  the same exe; mark it shadowed and offer the switch in the notice below. Test:
  `new_disabled_built_in_does_not_shadow_enabled_custom_app`.
  - A one-time "New built-in apps" notice in Settings › Applications.
  - New rows are seeded at `max(sort_order) + 10`, so they never tie with a custom app.
  - Migration 0003 adds a `matchers_customised` flag. Seeding then refreshes the matchers of
    built-ins the user hasn't edited, but never their name, enabled state or category.
  - SQL can't see the compiled defaults, so Rust sets the flag right after 0003: 1 where
    `matchers_json` differs from the current defaults, else 0. The defaults file is unchanged
    since `f7cabc3`, so untouched rows still match them.
  - `save` always rewrites `matchers_json` (`store/applications.rs:152-167`), so set the flag only
    when the saved matchers differ from the defaults. Reset clears it. Reset also rewrites
    `sort_order = index*10` (`applications.rs:37-45, 101-104`), which can bring back the tie that
    `max(sort_order) + 10` avoids.
- **Analytics and digests.** The desktop "By category" card works as is. Neither the web nor
  `server/automation/digest.ts` has any category logic today: the web uses
  `DEFAULT_APPLICATIONS` only for colour order (`apps/web/src/lib/analytics.ts:770-772`), and
  `digest.ts` lists applications only. W7 adds a lookup by id, which misses custom apps because
  Supabase stores no category.
- **Synced name.** `application_name` stays the display-name snapshot, so "Claude" reaches the web
  as is. All ids fit the `application_id` regex, so Supabase needs no migration.
- **Escape hatch.** Anything else can be a custom app in "AI tools". A CLI added this way almost
  never matches, since it rarely owns the window, and the dialog should say so.

## 6. Work breakdown (estimates)

| # | Work (Windows) | Size |
| --- | --- | --- |
| W1 | `ai` category end to end; migration 0003 with `matchers_customised`; tests | M |
| W2 | M1 built-ins, `REQUIRED_APPS`, matching tests on sample paths | S |
| W3 | Probe sessions on a real PC for each "to confirm" tool (exe and path recorded) | M |
| W4 | M2 built-ins from the probe records | S |
| W5 | "New built-in apps" notice; matcher refresh on seed | M |
| W6 | Copy: README, privacy, architecture, onboarding, Privacy settings | S |
| W7 | Web Analytics "AI tools" group and digest subtotal | M |
| W8 | Terminal detection: snapshot and walk, `host` matchers, service hook, setting, copy, tests | L |

For AI tools, [macos-plan.md](macos-plan.md) must add a `bundleId` matcher (ids in §3) and the
process tree, using `proc_listallpids`, `proc_pidinfo(PROC_PIDTBSDINFO)` and `proc_pidpath`. The
tree walk needs a hop through iTerm2's `iTermServer`, and tmux is a blind spot. Claude Code is
matched by its path: `~/.local/share/claude/versions/`, the Homebrew Caskroom (`binary "claude"`
in the `claude-code` cask) and npm paths. Or match the signing id `com.anthropic.claude-code`,
noting that the VS Code-bundled binary and the Desktop helper share it. Listing processes needs no permission.
Titles and URLs would need Accessibility or Screen Recording, so they are not planned.

## 7. Tests

- **Rust registry (`registry/tests.rs`).** Every new built-in resolves from sample paths. Use real full
  names, such as `C:\Program Files\WindowsApps\Claude_1.2.3.0_x64__pzs8sxrjxfjjc\app\Claude.exe`,
  and probe the Microsoft Store build, whose publisher id may differ. Cover the four `claude.exe`
  paths (MSIX, legacy `AnthropicClaude`, the Desktop helper, the CLI), `devin.exe` versus `Devin.exe`, `ChatGPT.exe` and `Codex.exe` under
  `OpenAI.Codex_`, and `msedge.exe` under `Microsoft.Copilot_` (a plain `msedge.exe` stays
  unknown). Also cover `Cursor.exe` in a `Cursor_` folder and the `ai` round trip.
- **Terminal walk, on a fake process table.** It finds descendants, ignores a parent newer than its
  child, caps cycles and depth, and picks the best rank. It does nothing with the setting off, and
  never walks IDEs.
- **Store.** Migration 0003 keeps rows and edits. Built-ins still arrive disabled after onboarding, and a new disabled built-in never shadows
  an enabled custom app on the same exe.
  Reset enables only `enabledByDefault`. Matchers refresh only when not customised.
- **TypeScript and live Windows.** `default-applications.test.ts`, the Zod schemas, `byCategory`
  with `ai` and the web grouping. `npm run test:windows-live` reads parent links for a spawned child.
- **Manual, per tool.** `npm run probe -- --list --show-path` records the exe and path (paths are
  hidden by default, `probe.rs:28-34`, and `--list` shows only processes with visible windows,
  `testing.md:128`); `npm run probe` shows the match. The CLIs need a new `probe --tree` in W8, or
  `Get-Process | Select Name, Path`. Try each CLI in one and two Windows Terminal tabs, a Win+R
  console with Windows Terminal as the default terminal, PowerShell 7 and the VS Code terminal
  (which should show VS Code). An elevated terminal and WSL should be untracked.

## 8. Milestones and owner decisions

| Milestone | Exit criteria |
| --- | --- |
| M1: category and verified desktop apps | W1, W2, W6 merged; tests pass; the probe on the owner's PC matches each M1 app; an upgraded install shows them off under "AI tools" |
| M2: confirmed batch and web grouping | W3, W4, W5, W7; each M2 entry has a probe record in its pull request |
| M3: opt-in terminal detection | W8 and its copy in one pull request; the §7 manual matrix done; off by default |

Owner decisions (21 December 2026; "default" marks the plan's recommendation, taken because the
owner said to proceed):

1. **Category:** "AI tools" (`ai`), with migration 0003 (default).
2. **Defaults:** every AI tool and Terminal unchecked for new users, like VS Code; Reset follows
   (default).
3. **Editors:** Grok Build and Windsurf go in AI tools (the owner's list).
4. **Terminal detection: yes.** The terminal is tracked as a window (`terminal` built-in), and the
   opt-in walk credits the AI CLI running inside it. Built with M1, as M3.
5. **Web tools:** untracked this phase (default).
6. **Team visibility:** open.

In scope (the owner's list): Claude, ChatGPT, Grok Bot, Grok Build, Windsurf, Copilot, Gemini and
Perplexity, plus the terminal CLIs.

## 9. Risks and open questions

- **Names change with updates.** `Codex.exe` became `ChatGPT.exe`, Copilot became `mscopilot.exe`
  with Edge inside, and Cursor became Grok Build, installed in `Cursor_` folders. Without W5, a
  fixed matcher never reaches existing installs.
- **Store-packaged apps.** There is no AUMID lookup, so versioned `WindowsApps` folders need the
  package-name prefix (`OpenAI.Codex_`, `Microsoft.Copilot_`) or the publisher-id suffix
  (`__pzs8sxrjxfjjc`). The family name `Name_PublisherId` never appears whole in a `WindowsApps`
  path. A UWP app hosted by `ApplicationFrameHost` that is starting or suspended goes untracked
  (`win32.rs:186-199`); this does not apply to the MSIX desktop apps listed.
- **Electron helpers** share the main exe name. Only the window owner counts, but an updater that
  owns a window would count as the app. A custom bare `claude.exe` matches any `claude.exe`.
- **Attention versus work.** Agents work while the user is elsewhere, and only foreground time
  counts; the docs should say so. **Privacy perception:** "not employee monitoring" must hold once
  a studio sees AI time, and off-by-default plus per-app toggles are the guard.
- **Open questions.** Every "to confirm" in §3 needs a probe record. Does a classic console report
  its shell as the window owner? Does `ollama app.exe` own the chat window? Where does Devin
  Desktop install?

## Sources

- Anthropic: https://claude.com/docs/government/deploy-desktop/windows-checklist ; https://code.claude.com/docs/en/setup ; https://code.claude.com/docs/en/vs-code ; https://code.claude.com/docs/en/hooks ; https://code.claude.com/docs/en/monitoring-usage
- OpenAI: https://learn.chatgpt.com/docs/enterprise/windows-deployment.md ; https://help.openai.com/en/articles/20001276-moving-to-the-new-chatgpt-desktop-app ; https://www.infoq.com/news/2026/02/opanai-codex-app-server ; https://developers.openai.com/codex/hooks
- xAI: https://grok.com/product/download ; https://docs.grok.com/build/overview.md ; https://computingforgeeks.com/install-grok-build-windows/ ; https://forum.cursor.com/t/cursor-moved-itself-to-underscore-folder-windows/155677
- Google: https://workspaceupdates.googleblog.com/2026/09/the-gemini-desktop-app-is-now-available-for-Windows.html ; https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/get-started/installation.mdx
- Microsoft and GitHub: https://learn.microsoft.com/en-us/answers/questions/3878618/microsoft-copilot-does-not-open ; https://windowslatest.com/2026/04/05/new-copilot-for-windows-11-includes-a-full-microsoft-edge-package-uses-more-ram ; https://mc.merill.net/message/MC1141945 ; https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli ; https://code.visualstudio.com/docs/agents/concepts/agent-host
- Grok Build installer: https://x.ai/cli/unified/install.ps1 . Antigravity: Google AI developer forum and Chocolatey package reports
- Others: https://docs.devin.ai/desktop/devin-desktop-faq.md ; https://raw.githubusercontent.com/ollama/ollama/main/docs/windows.mdx ; https://lmstudio.ai/docs/cli ; https://docs.comfy.org/installation/desktop/windows.md
- macOS bundle ids: the Homebrew casks in https://github.com/Homebrew/homebrew-cask (`claude`, `claude-code`, `chatgpt`, `codex`, `grok-build-app`, `grok-build`, `google-gemini`, `antigravity`, `microsoft-copilot`, `github-copilot-app`, `devin-desktop`, `perplexity`, `comet`, `lm-studio`, `ollama-app`, `comfy`, `kiro`, `trae`, `warp`, `zed`, `topaz-photo`) and its `cask_renames.json`
- Windows APIs: https://learn.microsoft.com/en-us/windows/win32/api/tlhelp32/ns-tlhelp32-processentry32w ; https://learn.microsoft.com/en-us/windows/console/creating-a-pseudoconsole-session ; https://chromium.googlesource.com/chromium/src/+/HEAD/docs/accessibility/overview.md
