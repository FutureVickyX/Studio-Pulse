//! Terminal detection on fake process tables. Paths are the real ones from the owner's PC
//! (docs/ai-tools-plan.md §2) or documented install locations.

use super::*;
use crate::platform::exe_name_from_path;
use crate::registry::{default_applications, ApplicationDefinition};
use crate::tracker::SessionState;

const WT: &str = r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1.23.12811.0_x64__8wekyb3d8bbwe\WindowsTerminal.exe";
const OPEN_CONSOLE: &str = r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1.23.12811.0_x64__8wekyb3d8bbwe\OpenConsole.exe";
const CONHOST: &str = r"C:\Windows\System32\conhost.exe";
const PWSH: &str = r"C:\Program Files\PowerShell\7\pwsh.exe";
const CMD: &str = r"C:\Windows\System32\cmd.exe";
const BASH: &str = r"C:\Program Files\Git\usr\bin\bash.exe";
const NODE: &str = r"C:\Program Files\nodejs\node.exe";
const CLAUDE_CODE: &str = r"C:\Users\dell\.local\bin\claude.exe";
const CLAUDE_HELPER: &str =
    r"C:\Users\dell\AppData\Roaming\Claude\claude-code\2.1.353\f5626b3f7bde\claude.exe";
const CLAUDE_DESKTOP: &str =
    r"C:\Program Files\WindowsApps\Claude_19.39161.4.0_x64__pzs8sxrjxfjjc\app\Claude.exe";
const CHATGPT_CODEX: &str = r"C:\Program Files\WindowsApps\OpenAI.Codex_26.1215.5372.0_x64__2p2nqsd0c76g0\app\resources\codex.exe";
const GROK_AGENT: &str = r"C:\Users\dell\.grok\bin\agent.exe";
const VSCODE: &str = r"C:\Program Files\Microsoft VS Code\Code.exe";
const CURSOR: &str = r"C:\Users\dell\AppData\Local\Programs\cursor\Cursor.exe";
const CLAUDE_LEGACY: &str = r"C:\Users\dell\AppData\Local\AnthropicClaude\app-0.9.3\claude.exe";
/// The Claude Code extension's bundled CLI, started by VS Code.
const VSCODE_CLAUDE: &str = r"C:\Users\dell\.vscode\extensions\anthropic.claude-code-2.1.353-win32-x64\resources\native-binary\claude.exe";
/// The Microsoft Copilot app's pre-2026 executable (a windowed program).
const COPILOT_APP: &str =
    r"C:\Program Files\WindowsApps\Microsoft.Copilot_1.25034.133.0_x64__8wekyb3d8bbwe\Copilot.exe";

/// The seeded registry with exactly the applications in `enabled` switched on.
fn registry_with(enabled: &[&str]) -> Registry {
    Registry::new(
        default_applications()
            .into_iter()
            .zip(0_i64..)
            .map(|(app, index)| ApplicationDefinition {
                enabled: enabled.contains(&app.id.as_str()),
                id: app.id,
                display_name: app.display_name,
                category: app.category,
                matchers: app.matchers,
                include_in_reports: true,
                built_in: true,
                sort_order: index * 10,
                created_at: String::new(),
                updated_at: String::new(),
            })
            .collect(),
    )
}

/// A fake process list: pid → (parent, path, creation time or `None` when unopenable). Program
/// files are console programs unless marked windowed or unreadable.
#[derive(Default)]
struct World {
    processes: Vec<(u32, u32, String, Option<u64>)>,
    windowed: Vec<String>,
    unreadable: Vec<String>,
    created_calls: usize,
    path_reads: Vec<u32>,
    header_reads: Vec<String>,
    table_calls: usize,
    snapshot_fails: bool,
}

impl World {
    fn with(mut self, pid: u32, parent: u32, path: &str, created: Option<u64>) -> Self {
        self.processes
            .push((pid, parent, path.to_string(), created));
        self
    }

    /// Mark the program file at `path` as a windowed (GUI) program.
    fn windowed(mut self, path: &str) -> Self {
        self.windowed.push(path.to_string());
        self
    }

    /// Mark the program file at `path` as unreadable.
    fn unreadable(mut self, path: &str) -> Self {
        self.unreadable.push(path.to_string());
        self
    }

    fn table(&self) -> Vec<ProcessEntry> {
        self.processes
            .iter()
            .map(|(pid, parent, path, _)| ProcessEntry {
                pid: *pid,
                parent_pid: *parent,
                exe_name: exe_name_from_path(path).to_string(),
            })
            .collect()
    }

    fn front(&self, pid: u32) -> ProcessInfo {
        let (_, _, path, _) = self.processes.iter().find(|p| p.0 == pid).unwrap();
        ProcessInfo {
            pid,
            exe_name: exe_name_from_path(path).to_string(),
            exe_path: path.clone(),
        }
    }

    fn created_of(&self, pid: u32) -> Option<u64> {
        self.processes.iter().find(|p| p.0 == pid).and_then(|p| p.3)
    }
}

impl ProcessQueries for World {
    fn created(&mut self, pid: u32) -> Option<u64> {
        self.created_calls += 1;
        self.created_of(pid)
    }

    fn image_path(&mut self, pid: u32, created: u64) -> Option<String> {
        self.path_reads.push(pid);
        let (_, _, path, at) = self.processes.iter().find(|p| p.0 == pid)?;
        (*at == Some(created)).then(|| path.clone())
    }

    fn is_console(&mut self, path: &str) -> Option<bool> {
        self.header_reads.push(path.to_string());
        if self.unreadable.iter().any(|p| p == path) {
            return None;
        }
        Some(!self.windowed.iter().any(|p| p == path))
    }
}

impl SystemProbe for World {
    fn foreground_process(&mut self) -> Option<ProcessInfo> {
        None
    }

    fn idle_ms(&mut self) -> Option<u64> {
        Some(0)
    }

    fn session_state(&mut self) -> SessionState {
        SessionState::Active
    }

    fn process_table(&mut self) -> Option<Vec<ProcessEntry>> {
        self.table_calls += 1;
        (!self.snapshot_fails).then(|| self.table())
    }

    fn process_created(&mut self, pid: u32) -> Option<u64> {
        ProcessQueries::created(self, pid)
    }

    fn process_image_path(&mut self, pid: u32, created: u64) -> Option<String> {
        ProcessQueries::image_path(self, pid, created)
    }

    fn image_is_console(&mut self, path: &str) -> Option<bool> {
        ProcessQueries::is_console(self, path)
    }
}

/// Run the pure walk with `front` in front.
fn found(registry: &Registry, world: &mut World, front: u32) -> Option<String> {
    let info = world.front(front);
    let created = world.created_of(front).unwrap();
    let table = world.table();
    find_terminal_tool(registry, &info, created, &table, world).map(|m| m.app.id.clone())
}

/// Windows Terminal (pid 100) with a PowerShell tab (200) running Claude Code (300).
fn terminal_with_claude() -> World {
    World::default()
        .with(4, 0, r"C:\Windows\explorer.exe", Some(1))
        .with(100, 4, WT, Some(10))
        .with(110, 100, OPEN_CONSOLE, Some(11))
        .with(200, 100, PWSH, Some(12))
        .with(300, 200, CLAUDE_CODE, Some(20))
        .with(310, 300, NODE, Some(21))
}

#[test]
fn a_tool_started_from_the_terminal_in_front_is_found() {
    let registry = registry_with(&["claude-code"]);
    let mut world = terminal_with_claude();
    assert_eq!(
        found(&registry, &mut world, 100).as_deref(),
        Some("claude-code")
    );
    // Only the candidate's path was read: not the shell's, the console host's or node's. Only
    // the matching program's file was opened, to check it is a console program.
    assert_eq!(world.path_reads, [300]);
    assert_eq!(world.header_reads, [CLAUDE_CODE]);
}

#[test]
fn nested_shells_are_walked() {
    let registry = registry_with(&["claude-code"]);
    let mut world = World::default()
        .with(100, 4, WT, Some(10))
        .with(200, 100, CMD, Some(11))
        .with(210, 200, PWSH, Some(12))
        .with(220, 210, BASH, Some(13))
        .with(300, 220, CLAUDE_CODE, Some(14));
    assert_eq!(
        found(&registry, &mut world, 100).as_deref(),
        Some("claude-code")
    );
}

#[test]
fn nothing_is_found_when_the_tool_is_off_or_absent() {
    let mut world = terminal_with_claude();
    assert_eq!(found(&registry_with(&["terminal"]), &mut world, 100), None);
    assert!(world.path_reads.is_empty(), "no candidate, no path read");
    let mut plain = World::default()
        .with(100, 4, WT, Some(10))
        .with(200, 100, PWSH, Some(12));
    assert_eq!(
        found(&registry_with(&["claude-code"]), &mut plain, 100),
        None
    );
}

#[test]
fn a_parent_newer_than_its_child_is_rejected() {
    // pid 200 exited and its id was reused by a newer shell; the old claude.exe still names
    // 200 as its parent but is older than it, so it was not started from this terminal.
    let registry = registry_with(&["claude-code"]);
    let mut world = World::default()
        .with(100, 4, WT, Some(10))
        .with(200, 100, PWSH, Some(50))
        .with(300, 200, CLAUDE_CODE, Some(20));
    assert_eq!(found(&registry, &mut world, 100), None);
    // A direct child older than the terminal is rejected the same way.
    let mut world =
        World::default()
            .with(100, 4, WT, Some(10))
            .with(300, 100, CLAUDE_CODE, Some(5));
    assert_eq!(found(&registry, &mut world, 100), None);
    // Equal creation times (coarse clock) are accepted.
    let mut world =
        World::default()
            .with(100, 4, WT, Some(10))
            .with(300, 100, CLAUDE_CODE, Some(10));
    assert_eq!(
        found(&registry, &mut world, 100).as_deref(),
        Some("claude-code")
    );
}

#[test]
fn an_unopenable_hop_ends_that_branch_only() {
    let registry = registry_with(&["claude-code", "codex-cli"]);
    let mut world = World::default()
        .with(100, 4, WT, Some(10))
        // An elevated tab: Studio Pulse cannot open it, so nothing below it is seen.
        .with(200, 100, PWSH, None)
        .with(300, 200, CLAUDE_CODE, Some(20))
        // Another tab is fine.
        .with(210, 100, CMD, Some(12))
        .with(
            310,
            210,
            r"C:\Users\dell\AppData\Roaming\npm\codex.exe",
            Some(22),
        );
    assert_eq!(
        found(&registry, &mut world, 100).as_deref(),
        Some("codex-cli")
    );
    assert!(!world.path_reads.contains(&300));
}

#[test]
fn a_candidate_whose_path_cannot_be_read_is_not_a_match_but_is_walked() {
    let registry = registry_with(&["claude-code", "grok-build-cli"]);
    // `agent.exe` needs its path (".grok") but the process is gone by the time it is read.
    let mut world = World::default()
        .with(100, 4, WT, Some(10))
        .with(200, 100, GROK_AGENT, Some(11))
        .with(300, 200, CLAUDE_CODE, Some(12));
    let info = world.front(100);
    let table = world.table();
    struct Gone<'a>(&'a mut World);
    impl ProcessQueries for Gone<'_> {
        fn created(&mut self, pid: u32) -> Option<u64> {
            self.0.created(pid)
        }
        fn image_path(&mut self, pid: u32, created: u64) -> Option<String> {
            if pid == 200 {
                return None;
            }
            self.0.image_path(pid, created)
        }
        fn is_console(&mut self, path: &str) -> Option<bool> {
            self.0.is_console(path)
        }
    }
    let result = find_terminal_tool(&registry, &info, 10, &table, &mut Gone(&mut world));
    assert_eq!(result.map(|m| m.app.id.as_str()), Some("claude-code"));
}

#[test]
fn parent_cycles_and_self_parents_end() {
    let registry = registry_with(&["claude-code"]);
    // The terminal's own parent id points back at one of its children; a process names itself
    // as its parent; the System Idle Process is pid 0.
    let mut world = World::default()
        .with(0, 0, "[System Process]", Some(0))
        .with(100, 300, WT, Some(10))
        .with(200, 100, PWSH, Some(11))
        .with(250, 250, BASH, Some(12))
        .with(300, 200, CLAUDE_CODE, Some(13));
    assert_eq!(
        found(&registry, &mut world, 100).as_deref(),
        Some("claude-code")
    );
    // Without the tool the walk still ends.
    let mut world = World::default()
        .with(100, 200, WT, Some(10))
        .with(200, 100, PWSH, Some(11));
    assert_eq!(found(&registry, &mut world, 100), None);
}

#[test]
fn depth_is_capped() {
    let registry = registry_with(&["claude-code"]);
    let chain = |tool_depth: u32| {
        let mut world = World::default().with(100, 4, WT, Some(10));
        let mut parent = 100;
        for depth in 1..tool_depth {
            let pid = 100 + depth * 4;
            world = world.with(pid, parent, BASH, Some(10 + u64::from(depth)));
            parent = pid;
        }
        world.with(9_000, parent, CLAUDE_CODE, Some(1_000))
    };
    let deepest = u32::try_from(MAX_DEPTH).unwrap();
    assert_eq!(
        found(&registry, &mut chain(deepest), 100).as_deref(),
        Some("claude-code")
    );
    assert_eq!(found(&registry, &mut chain(deepest + 1), 100), None);
}

#[test]
fn the_number_of_processes_examined_is_capped() {
    let registry = registry_with(&["claude-code"]);
    let mut world = World::default().with(100, 4, WT, Some(10));
    let shells = u32::try_from(MAX_VISITED).unwrap() + 10;
    for index in 0..shells {
        world = world.with(1_000 + index * 4, 100, PWSH, Some(11));
    }
    let mut late = world.with(90_000, 100, CLAUDE_CODE, Some(12));
    assert_eq!(found(&registry, &mut late, 100), None);
    assert!(
        late.created_calls < MAX_VISITED,
        "at most one open per examined process"
    );
}

#[test]
fn the_best_match_wins_across_processes() {
    let registry = registry_with(&["claude-code", "grok-build-cli"]);
    let mut world = World::default()
        .with(100, 4, WT, Some(10))
        .with(200, 100, PWSH, Some(11))
        .with(300, 200, CLAUDE_CODE, Some(12))
        .with(210, 100, PWSH, Some(13))
        .with(310, 210, GROK_AGENT, Some(14));
    // `agent.exe` + `.grok` (rank 3) beats a bare `claude.exe` (rank 1), wherever it is.
    assert_eq!(
        found(&registry, &mut world, 100).as_deref(),
        Some("grok-build-cli")
    );
    // A same-rank tie is decided by the usual order (sort_order): Claude Code before Codex CLI.
    let registry = registry_with(&["claude-code", "codex-cli"]);
    let mut world = World::default()
        .with(100, 4, WT, Some(10))
        .with(200, 100, PWSH, Some(11))
        .with(310, 200, r"C:\Tools\codex.exe", Some(12))
        .with(300, 200, CLAUDE_CODE, Some(13));
    assert_eq!(
        found(&registry, &mut world, 100).as_deref(),
        Some("claude-code")
    );
}

#[test]
fn the_bundled_codex_is_never_credited_to_chatgpt() {
    let mut world = World::default()
        .with(100, 4, WT, Some(10))
        .with(200, 100, PWSH, Some(11))
        .with(300, 200, CHATGPT_CODEX, Some(12));
    assert_eq!(found(&registry_with(&["chatgpt"]), &mut world, 100), None);
    assert_eq!(
        found(&registry_with(&["chatgpt", "codex-cli"]), &mut world, 100).as_deref(),
        Some("codex-cli")
    );
}

#[test]
fn ides_and_other_apps_are_never_walked() {
    let registry = registry_with(&["claude-code", "vscode", "grok-build"]);
    for ide in [VSCODE, CURSOR, CLAUDE_DESKTOP] {
        let mut world = World::default()
            .with(100, 4, ide, Some(10))
            .with(200, 100, PWSH, Some(11))
            .with(300, 200, CLAUDE_CODE, Some(12));
        assert_eq!(found(&registry, &mut world, 100), None, "{ide}");
        assert_eq!(world.created_calls, 0, "{ide}: nothing was opened");
        assert!(world.path_reads.is_empty());
    }
}

#[test]
fn desktop_apps_and_ides_started_from_a_terminal_are_not_walked() {
    let registry = registry_with(&["claude-code", "codex-cli"]);
    // `& Code.exe .` from PowerShell: the Claude Code extension's bundled claude.exe, and the
    // integrated terminal's shell with a CLI in it, belong to VS Code (off here).
    let mut world = World::default()
        .with(100, 4, WT, Some(10))
        .with(200, 100, PWSH, Some(11))
        .with(300, 200, VSCODE, Some(12))
        .with(310, 300, VSCODE_CLAUDE, Some(13))
        .with(320, 300, PWSH, Some(14))
        .with(330, 320, CLAUDE_CODE, Some(15))
        .windowed(VSCODE);
    assert_eq!(found(&registry, &mut world, 100), None);
    assert!(
        world.path_reads.is_empty(),
        "nothing below VS Code was read"
    );

    // The legacy Claude desktop app started from a shell (a windowed claude.exe), with its
    // Claude Code helper below it: neither is the CLI.
    let mut world = World::default()
        .with(100, 4, WT, Some(10))
        .with(200, 100, PWSH, Some(11))
        .with(300, 200, CLAUDE_LEGACY, Some(12))
        .with(310, 300, CLAUDE_HELPER, Some(13))
        .windowed(CLAUDE_LEGACY);
    assert_eq!(found(&registry, &mut world, 100), None);
    assert_eq!(world.path_reads, [300], "the helper was not reached");

    // The current (MSIX) Claude desktop app and its helper: the same.
    let mut world = World::default()
        .with(100, 4, WT, Some(10))
        .with(200, 100, PWSH, Some(11))
        .with(300, 200, CLAUDE_DESKTOP, Some(12))
        .with(310, 300, CLAUDE_HELPER, Some(13))
        .windowed(CLAUDE_DESKTOP);
    assert_eq!(found(&registry, &mut world, 100), None);

    // The CLI in another tab of the same terminal is still found.
    let mut world = World::default()
        .with(100, 4, WT, Some(10))
        .with(200, 100, PWSH, Some(11))
        .with(300, 200, VSCODE, Some(12))
        .with(310, 300, VSCODE_CLAUDE, Some(13))
        .with(210, 100, PWSH, Some(14))
        .with(400, 210, CLAUDE_CODE, Some(15))
        .windowed(VSCODE);
    assert_eq!(
        found(&registry, &mut world, 100).as_deref(),
        Some("claude-code")
    );

    // A bundled CLI started from the terminal itself is still a tool run in the terminal:
    // ChatGPT's console `resources\codex.exe` is Codex CLI (but nothing below it is walked).
    let mut world = World::default()
        .with(100, 4, WT, Some(10))
        .with(200, 100, PWSH, Some(11))
        .with(300, 200, CHATGPT_CODEX, Some(12))
        .with(310, 300, PWSH, Some(13))
        .with(320, 310, CLAUDE_CODE, Some(14));
    assert_eq!(
        found(&registry, &mut world, 100).as_deref(),
        Some("codex-cli")
    );
    assert!(!world.path_reads.contains(&320));
}

#[test]
fn a_windowed_program_named_like_a_tool_is_not_credited() {
    let registry = registry_with(&["copilot-cli"]);
    let mut world = World::default()
        .with(100, 4, WT, Some(10))
        .with(200, 100, PWSH, Some(11))
        .with(300, 200, COPILOT_APP, Some(12))
        .windowed(COPILOT_APP);
    assert_eq!(found(&registry, &mut world, 100), None);
    // A file that cannot be read does not block a match found inside the terminal.
    let mut world = World::default()
        .with(100, 4, WT, Some(10))
        .with(200, 100, PWSH, Some(11))
        .with(
            300,
            200,
            r"C:\Users\dell\AppData\Local\Programs\copilot\copilot.exe",
            Some(12),
        )
        .unreadable(r"C:\Users\dell\AppData\Local\Programs\copilot\copilot.exe");
    assert_eq!(
        found(&registry, &mut world, 100).as_deref(),
        Some("copilot-cli")
    );
}

#[test]
fn cli_tools_named_like_desktop_apps_are_still_credited() {
    // `copilot.exe` and `devin.exe` are also window names now (Microsoft Copilot's `Copilot.exe`
    // and Windsurf's `Devin.exe`, both path-qualified). The walk does not go below such a name,
    // but the process itself is still a candidate: the Copilot CLI counts, with the Microsoft
    // Copilot app on too.
    const COPILOT_CLI: &str = r"C:\Users\dell\AppData\Local\Microsoft\WinGet\Packages\GitHub.Copilot_Microsoft.Winget.Source_8wekyb3d8bbwe\copilot.exe";
    let registry = registry_with(&["copilot-cli", "microsoft-copilot", "windsurf"]);
    let mut world = World::default()
        .with(100, 4, WT, Some(10))
        .with(200, 100, PWSH, Some(11))
        .with(300, 200, COPILOT_CLI, Some(12));
    assert_eq!(
        found(&registry, &mut world, 100).as_deref(),
        Some("copilot-cli")
    );
    // In its own console window (front process): no window matcher accepts its path.
    let mut world =
        World::default()
            .with(300, 4, COPILOT_CLI, Some(20))
            .with(301, 300, CONHOST, Some(21));
    assert_eq!(
        found(&registry, &mut world, 300).as_deref(),
        Some("copilot-cli")
    );
    // The Devin CLI has no built-in: a terminal running it stays the terminal.
    let mut world = World::default()
        .with(100, 4, WT, Some(10))
        .with(200, 100, PWSH, Some(11))
        .with(
            300,
            200,
            r"C:\Users\dell\AppData\Local\devin\bin\devin.exe",
            Some(12),
        );
    assert_eq!(found(&registry, &mut world, 100), None);
}

#[test]
fn a_shell_with_its_own_custom_app_is_still_walked() {
    // The user tracks PowerShell as a custom application instead of the Terminal built-in:
    // it is still a terminal host, so the walk goes through it.
    let mut apps = registry_with(&["claude-code"]).apps().to_vec();
    apps.push(ApplicationDefinition {
        id: "custom-0badf00d".to_string(),
        display_name: "PowerShell".to_string(),
        category: crate::registry::AppCategory::Code,
        matchers: vec![crate::registry::ProcessMatcher {
            exe: "pwsh.exe".to_string(),
            path_includes: None,
            host: None,
        }],
        enabled: true,
        include_in_reports: true,
        built_in: false,
        sort_order: 1_000,
        created_at: String::new(),
        updated_at: String::new(),
    });
    let registry = Registry::new(apps);
    let mut world = terminal_with_claude();
    assert_eq!(
        found(&registry, &mut world, 100).as_deref(),
        Some("claude-code")
    );
}

#[test]
fn every_terminal_host_is_walked_even_with_the_terminal_app_off() {
    let registry = registry_with(&["claude-code"]);
    for host in [
        WT,
        CONHOST,
        CMD,
        PWSH,
        r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
    ] {
        let mut world =
            World::default()
                .with(100, 4, host, Some(10))
                .with(300, 100, CLAUDE_CODE, Some(12));
        assert_eq!(
            found(&registry, &mut world, 100).as_deref(),
            Some("claude-code"),
            "{host}"
        );
    }
}

#[test]
fn a_console_tool_in_front_by_itself_is_credited() {
    let registry = registry_with(&["claude-code"]);
    // Claude Code started on its own (Run dialog, shortcut): its classic console window is
    // reported as its own, and Windows started a conhost.exe for it.
    let mut world =
        World::default()
            .with(300, 4, CLAUDE_CODE, Some(20))
            .with(301, 300, CONHOST, Some(21));
    assert_eq!(
        found(&registry, &mut world, 300).as_deref(),
        Some("claude-code")
    );
    // No console host (a GUI process with the same file name, like the Claude desktop app's
    // helper): not credited.
    let mut world = World::default().with(300, 4, CLAUDE_HELPER, Some(20));
    assert_eq!(found(&registry, &mut world, 300), None);
    // A console host older than the process is someone else's.
    let mut world =
        World::default()
            .with(300, 4, CLAUDE_CODE, Some(20))
            .with(301, 300, CONHOST, Some(5));
    assert_eq!(found(&registry, &mut world, 300), None);
    // Off: not credited.
    let mut world =
        World::default()
            .with(300, 4, CLAUDE_CODE, Some(20))
            .with(301, 300, CONHOST, Some(21));
    assert_eq!(found(&registry_with(&[]), &mut world, 300), None);
}

#[test]
fn a_process_a_window_matcher_knows_is_never_examined_as_a_console_tool() {
    // The legacy Claude desktop app is `claude.exe` under `AnthropicClaude`: a window matcher
    // knows it (enabled or not), so it is never examined, even with a console host.
    for enabled in [&["claude-code"][..], &["claude-code", "claude"][..]] {
        let registry = registry_with(enabled);
        let mut world = World::default()
            .with(
                300,
                4,
                r"C:\Users\dell\AppData\Local\AnthropicClaude\app-0.9.3\claude.exe",
                Some(20),
            )
            .with(301, 300, CONHOST, Some(21));
        assert_eq!(found(&registry, &mut world, 300), None);
        assert_eq!(world.created_calls, 0, "nothing was opened");
        let mut detector = TerminalDetector::new();
        assert_eq!(detect(&mut detector, &registry, &mut world, 300, 0), None);
        assert_eq!((world.table_calls, world.created_calls), (0, 0));
        assert!(world.header_reads.is_empty(), "its file was not opened");
    }
}

#[test]
fn a_console_tool_in_front_must_be_a_console_program() {
    let registry = registry_with(&["claude-code"]);
    // Named like Claude Code and owning a console host, but its file is windowed or unreadable.
    for mark in [World::windowed, World::unreadable] {
        let mut world = mark(
            World::default()
                .with(300, 4, CLAUDE_CODE, Some(20))
                .with(301, 300, CONHOST, Some(21)),
            CLAUDE_CODE,
        );
        assert_eq!(found(&registry, &mut world, 300), None);
    }
}

// ---- the detector (caching and gating) --------------------------------------------------------

#[test]
fn a_windowed_app_named_like_a_tool_in_front_reads_no_process_list() {
    // Copilot CLI on, and the Microsoft Copilot app's `Copilot.exe` in front. A window matcher
    // knows it (the Microsoft Copilot built-in, off here), so nothing at all is read.
    let registry = registry_with(&["copilot-cli"]);
    let mut detector = TerminalDetector::new();
    let mut world = World::default()
        .with(300, 4, COPILOT_APP, Some(20))
        .with(301, 300, CONHOST, Some(21))
        .windowed(COPILOT_APP);
    assert_eq!(detect(&mut detector, &registry, &mut world, 300, 0), None);
    assert_eq!((world.table_calls, world.created_calls), (0, 0));
    assert!(world.path_reads.is_empty());
    assert!(world.header_reads.is_empty());

    // A windowed `Copilot.exe` that no window matcher knows: only its program file's header is
    // read, once.
    const OTHER_COPILOT: &str = r"C:\Program Files\Contoso Copilot\Copilot.exe";
    let mut world = World::default()
        .with(300, 4, OTHER_COPILOT, Some(20))
        .with(301, 300, CONHOST, Some(21))
        .windowed(OTHER_COPILOT);
    for mono in [0, 1_000, 5_000] {
        assert_eq!(
            detect(&mut detector, &registry, &mut world, 300, mono),
            None
        );
    }
    assert_eq!((world.table_calls, world.created_calls), (0, 0));
    assert!(world.path_reads.is_empty());
    assert_eq!(world.header_reads, [OTHER_COPILOT], "cached by path");

    // The same with a file that cannot be read.
    let mut detector = TerminalDetector::new();
    let mut world = World::default()
        .with(300, 4, OTHER_COPILOT, Some(20))
        .unreadable(OTHER_COPILOT);
    assert_eq!(detect(&mut detector, &registry, &mut world, 300, 0), None);
    assert_eq!((world.table_calls, world.created_calls), (0, 0));

    // A real console tool in its own window is still credited.
    let registry = registry_with(&["claude-code"]);
    let mut world =
        World::default()
            .with(300, 4, CLAUDE_CODE, Some(20))
            .with(301, 300, CONHOST, Some(21));
    assert_eq!(
        detect(&mut detector, &registry, &mut world, 300, 0).as_deref(),
        Some("claude-code")
    );
    assert_eq!(world.table_calls, 1);
}

#[test]
fn switching_between_two_terminals_walks_each_once_per_period() {
    let registry = registry_with(&["claude-code"]);
    let mut detector = TerminalDetector::new();
    // Windows Terminal with Claude Code, and a classic cmd window with nothing in it.
    let mut world =
        terminal_with_claude()
            .with(500, 4, CMD, Some(30))
            .with(501, 500, CONHOST, Some(31));
    let claude = Some("claude-code".to_string());
    for mono in [0, 1_000, 2_000] {
        assert_eq!(
            detect(&mut detector, &registry, &mut world, 100, mono),
            claude
        );
        assert_eq!(
            detect(&mut detector, &registry, &mut world, 500, mono + 500),
            None
        );
    }
    assert_eq!(world.table_calls, 2, "one snapshot per terminal per period");
    // Past the period each is walked again, once.
    assert_eq!(
        detect(&mut detector, &registry, &mut world, 100, 3_000),
        claude
    );
    assert_eq!(
        detect(&mut detector, &registry, &mut world, 500, 3_500),
        None
    );
    assert_eq!(
        detect(&mut detector, &registry, &mut world, 100, 4_000),
        claude
    );
    assert_eq!(world.table_calls, 4);
}

fn detect(
    detector: &mut TerminalDetector,
    registry: &Registry,
    world: &mut World,
    front: u32,
    mono: u64,
) -> Option<String> {
    let info = world.front(front);
    detector
        .detect(registry, &info, world, mono)
        .map(|app| app.application_id)
}

#[test]
fn the_detector_reads_nothing_without_an_enabled_terminal_tool() {
    let mut detector = TerminalDetector::new();
    let mut world = terminal_with_claude();
    assert_eq!(
        detect(
            &mut detector,
            &registry_with(&["terminal"]),
            &mut world,
            100,
            0
        ),
        None
    );
    assert_eq!((world.table_calls, world.created_calls), (0, 0));
    // A tool on, but no terminal in front: still nothing read.
    let registry = registry_with(&["claude-code"]);
    let mut world =
        World::default()
            .with(100, 4, VSCODE, Some(10))
            .with(300, 100, CLAUDE_CODE, Some(12));
    assert_eq!(detect(&mut detector, &registry, &mut world, 100, 0), None);
    assert_eq!((world.table_calls, world.created_calls), (0, 0));
}

#[test]
fn the_detector_reuses_its_result_briefly_for_the_same_terminal() {
    let registry = registry_with(&["claude-code"]);
    let mut detector = TerminalDetector::new();
    let mut world = terminal_with_claude();
    let claude = Some("claude-code".to_string());
    assert_eq!(
        detect(&mut detector, &registry, &mut world, 100, 1_000),
        claude
    );
    assert_eq!(
        detect(&mut detector, &registry, &mut world, 100, 2_000),
        claude
    );
    assert_eq!(
        detect(&mut detector, &registry, &mut world, 100, 3_999),
        claude
    );
    assert_eq!(world.table_calls, 1, "one snapshot within the reuse window");
    assert_eq!(
        detect(&mut detector, &registry, &mut world, 100, 4_000),
        claude
    );
    assert_eq!(world.table_calls, 2);
    assert_eq!(
        world.path_reads,
        [300],
        "the candidate's path is cached by (pid, start time)"
    );

    // Claude Code exits: found missing at the next walk.
    world.processes.retain(|p| p.0 != 300 && p.0 != 310);
    assert_eq!(
        detect(&mut detector, &registry, &mut world, 100, 8_000),
        None
    );

    // `clear` (registry or settings changed) forces a new walk.
    let mut world = terminal_with_claude();
    detector.clear();
    assert_eq!(
        detect(&mut detector, &registry, &mut world, 100, 8_100),
        claude
    );
    assert_eq!(world.table_calls, 1);
}

#[test]
fn a_new_terminal_process_is_walked_again() {
    let registry = registry_with(&["claude-code"]);
    let mut detector = TerminalDetector::new();
    let mut world = terminal_with_claude().with(500, 4, WT, Some(30));
    assert!(detect(&mut detector, &registry, &mut world, 100, 0).is_some());
    assert_eq!(detect(&mut detector, &registry, &mut world, 500, 10), None);
    assert_eq!(world.table_calls, 2);
    // Same pid, new process (pid reuse): walked again.
    world.processes.retain(|p| p.0 != 500);
    world = world
        .with(500, 4, WT, Some(40))
        .with(600, 500, CLAUDE_CODE, Some(41));
    assert!(detect(&mut detector, &registry, &mut world, 500, 20).is_some());
    assert_eq!(world.table_calls, 3);
}

#[test]
fn a_cached_match_is_dropped_once_the_tool_is_switched_off() {
    let mut detector = TerminalDetector::new();
    let mut world = terminal_with_claude();
    assert!(detect(
        &mut detector,
        &registry_with(&["claude-code"]),
        &mut world,
        100,
        0
    )
    .is_some());
    let off = registry_with(&["claude-code", "codex-cli"]);
    let off = Registry::new(
        off.apps()
            .iter()
            .cloned()
            .map(|mut app| {
                if app.id == "claude-code" {
                    app.enabled = false;
                }
                app
            })
            .collect(),
    );
    assert_eq!(detect(&mut detector, &off, &mut world, 100, 1), None);
}

#[test]
fn a_failed_snapshot_falls_back_to_window_matching() {
    let registry = registry_with(&["claude-code"]);
    let mut detector = TerminalDetector::new();
    let mut world = terminal_with_claude();
    world.snapshot_fails = true;
    assert_eq!(detect(&mut detector, &registry, &mut world, 100, 0), None);
}
