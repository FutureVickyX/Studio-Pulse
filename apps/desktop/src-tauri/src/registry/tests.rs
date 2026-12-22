use std::collections::HashSet;

use super::matching::wildcard_match;
use super::validation::is_valid_id;
use super::*;

const REQUIRED_APPS: [&str; 35] = [
    "figma",
    "adobe-illustrator",
    "adobe-photoshop",
    "affinity-designer",
    "coreldraw",
    "inkscape",
    "adobe-after-effects",
    "adobe-premiere-pro",
    "davinci-resolve",
    "adobe-media-encoder",
    "blender",
    "cinema-4d",
    "houdini",
    "adobe-indesign",
    "adobe-audition",
    "adobe-lightroom",
    "adobe-substance-3d-painter",
    "krita",
    "gimp",
    "framer",
    "vscode",
    "claude",
    "chatgpt",
    "grok-build",
    "terminal",
    "claude-code",
    "codex-cli",
    "copilot-cli",
    "grok-build-cli",
    "windsurf",
    "grok-bot",
    "microsoft-copilot",
    "github-copilot-app",
    "gemini",
    "perplexity",
];

/// Built-ins added for AI tools (docs/ai-tools-plan.md): appended after `vscode`, all off.
const AI_TOOL_APPS: [(&str, AppCategory); 14] = [
    ("claude", AppCategory::Ai),
    ("chatgpt", AppCategory::Ai),
    ("grok-build", AppCategory::Ai),
    ("terminal", AppCategory::Code),
    ("claude-code", AppCategory::Ai),
    ("codex-cli", AppCategory::Ai),
    ("copilot-cli", AppCategory::Ai),
    ("grok-build-cli", AppCategory::Ai),
    ("windsurf", AppCategory::Ai),
    ("grok-bot", AppCategory::Ai),
    ("microsoft-copilot", AppCategory::Ai),
    ("github-copilot-app", AppCategory::Ai),
    ("gemini", AppCategory::Ai),
    ("perplexity", AppCategory::Ai),
];

// Real image paths seen on the owner's PC (21 December 2026) and documented install locations.
const CLAUDE_MSIX: &str =
    r"C:\Program Files\WindowsApps\Claude_19.39161.4.0_x64__pzs8sxrjxfjjc\app\Claude.exe";
const CLAUDE_LEGACY: &str = r"C:\Users\dell\AppData\Local\AnthropicClaude\app-0.9.3\claude.exe";
const CLAUDE_HELPER: &str =
    r"C:\Users\dell\AppData\Roaming\Claude\claude-code\2.1.353\f5626b3f7bde\claude.exe";
const CLAUDE_CODE_CLI: &str = r"C:\Users\dell\.local\bin\claude.exe";
const CHATGPT_MSIX: &str =
    r"C:\Program Files\WindowsApps\OpenAI.Codex_26.1215.5372.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe";
const CHATGPT_BUNDLED_CODEX: &str = r"C:\Program Files\WindowsApps\OpenAI.Codex_26.1215.5372.0_x64__2p2nqsd0c76g0\app\resources\codex.exe";
const CODEX_CLI: &str = r"C:\Users\dell\AppData\Local\Programs\OpenAI\Codex\bin\codex.exe";

const TS: &str = "2026-01-01T00:00:00.000Z";

fn definition(
    default: &DefaultApplication,
    sort_order: i64,
    enabled: bool,
) -> ApplicationDefinition {
    ApplicationDefinition {
        id: default.id.clone(),
        display_name: default.display_name.clone(),
        category: default.category,
        matchers: default.matchers.clone(),
        enabled,
        include_in_reports: true,
        built_in: true,
        sort_order,
        created_at: TS.to_string(),
        updated_at: TS.to_string(),
    }
}

/// The built-in registry with every application enabled.
fn all_enabled() -> Registry {
    Registry::new(
        default_applications()
            .iter()
            .enumerate()
            .map(|(index, app)| definition(app, index as i64, true))
            .collect(),
    )
}

/// The built-in registry as seeded on first run (`enabledByDefault`).
fn as_seeded() -> Registry {
    Registry::new(
        default_applications()
            .iter()
            .enumerate()
            .map(|(index, app)| definition(app, index as i64, app.enabled_by_default))
            .collect(),
    )
}

fn matcher(exe: &str, path_includes: Option<&str>) -> ProcessMatcher {
    ProcessMatcher {
        exe: exe.to_string(),
        path_includes: path_includes.map(str::to_string),
        host: None,
    }
}

/// A `host: "terminal"` matcher.
fn terminal_matcher(exe: &str, path_includes: Option<&str>) -> ProcessMatcher {
    ProcessMatcher {
        host: Some(MatcherHost::Terminal),
        ..matcher(exe, path_includes)
    }
}

fn app(id: &str, matchers: Vec<ProcessMatcher>) -> ApplicationDefinition {
    ApplicationDefinition {
        id: id.to_string(),
        display_name: id.to_string(),
        category: AppCategory::Other,
        matchers,
        enabled: true,
        include_in_reports: true,
        built_in: true,
        sort_order: 0,
        created_at: TS.to_string(),
        updated_at: TS.to_string(),
    }
}

/// The id of the application tracked for `path` (exe name taken from the path), or a marker.
fn outcome_for(registry: &Registry, path: &str) -> String {
    let exe_name = crate::platform::exe_name_from_path(path);
    match registry.match_process(exe_name, path) {
        MatchOutcome::Tracked(app) => app.id.clone(),
        MatchOutcome::Disabled(app) => format!("disabled:{}", app.id),
        MatchOutcome::Unknown => "unknown".to_string(),
    }
}

// ---- defaults ---------------------------------------------------------------------------------

#[test]
fn defaults_parse() {
    let file: DefaultApplicationsFile =
        serde_json::from_str(DEFAULT_APPLICATIONS_JSON).expect("defaults parse");
    assert_eq!(file.version, 2);
    assert!(!file.applications.is_empty());
    assert_eq!(default_applications(), file.applications);
}

#[test]
fn default_ids_are_unique_and_valid() {
    let defaults = default_applications();
    let mut ids = HashSet::new();
    for app in &defaults {
        assert!(is_valid_id(&app.id), "invalid id {:?}", app.id);
        assert!(ids.insert(app.id.as_str()), "duplicate id {:?}", app.id);
    }
}

#[test]
fn every_default_matcher_and_application_is_valid() {
    for app in default_applications() {
        for matcher in &app.matchers {
            assert_eq!(validate_matcher(matcher), Ok(()), "{}: {matcher:?}", app.id);
        }
        let input = ApplicationInput {
            id: Some(app.id.clone()),
            display_name: app.display_name.clone(),
            category: app.category,
            matchers: app.matchers.clone(),
            enabled: app.enabled_by_default,
            include_in_reports: true,
        };
        assert_eq!(validate_input(&input), Ok(()), "{}", app.id);
    }
}

#[test]
fn no_two_defaults_share_an_identical_matcher() {
    let mut seen = HashSet::new();
    for app in default_applications() {
        for matcher in &app.matchers {
            let key = (
                matcher.exe.to_lowercase(),
                matcher.path_includes.as_deref().map(str::to_lowercase),
                matcher.host,
            );
            assert!(seen.insert(key), "{} repeats {matcher:?}", app.id);
        }
    }
}

#[test]
fn required_applications_are_present() {
    let ids: HashSet<String> = default_applications()
        .into_iter()
        .map(|app| app.id)
        .collect();
    for required in REQUIRED_APPS {
        assert!(
            ids.contains(required),
            "missing default application {required}"
        );
    }
}

#[test]
fn category_strings_round_trip() {
    for app in default_applications() {
        assert_eq!(
            AppCategory::parse(app.category.as_str()),
            Some(app.category)
        );
    }
    assert_eq!(AppCategory::parse("3d"), Some(AppCategory::ThreeD));
    assert_eq!(AppCategory::parse("ai"), Some(AppCategory::Ai));
    assert_eq!(AppCategory::Ai.as_str(), "ai");
    assert_eq!(AppCategory::parse("AI"), None);
    assert_eq!(AppCategory::parse("games"), None);
    assert_eq!(serde_json::to_string(&AppCategory::Ai).unwrap(), "\"ai\"");
    assert_eq!(
        serde_json::from_str::<AppCategory>("\"ai\"").unwrap(),
        AppCategory::Ai
    );
}

#[test]
fn ai_tool_built_ins_are_appended_switched_off() {
    let defaults = default_applications();
    let vscode = defaults
        .iter()
        .position(|app| app.id == "vscode")
        .expect("vscode is a built-in");
    let appended: Vec<(&str, AppCategory)> = defaults[vscode + 1..]
        .iter()
        .map(|app| (app.id.as_str(), app.category))
        .collect();
    assert_eq!(appended, AI_TOOL_APPS, "appended at the end, in this order");
    for app in &defaults[vscode + 1..] {
        assert!(
            !app.enabled_by_default,
            "{} must start switched off",
            app.id
        );
    }
}

#[test]
fn only_the_cli_built_ins_use_terminal_matchers() {
    for app in default_applications() {
        let cli = matches!(
            app.id.as_str(),
            "claude-code" | "codex-cli" | "copilot-cli" | "grok-build-cli"
        );
        for matcher in &app.matchers {
            assert_eq!(matcher.is_terminal_tool(), cli, "{}: {matcher:?}", app.id);
        }
    }
}

#[test]
fn host_round_trips_and_is_omitted_when_absent() {
    let window = matcher("Claude.exe", None);
    assert_eq!(
        serde_json::to_string(&window).unwrap(),
        r#"{"exe":"Claude.exe"}"#
    );
    let cli = terminal_matcher("claude.exe", None);
    let json = serde_json::to_string(&cli).unwrap();
    assert_eq!(json, r#"{"exe":"claude.exe","host":"terminal"}"#);
    assert_eq!(serde_json::from_str::<ProcessMatcher>(&json).unwrap(), cli);
    // `null` (sent by the UI for a window matcher) reads as absent; unknown hosts are rejected.
    let null_host: ProcessMatcher =
        serde_json::from_str(r#"{"exe":"a.exe","pathIncludes":null,"host":null}"#).unwrap();
    assert_eq!(null_host, matcher("a.exe", None));
    assert!(serde_json::from_str::<ProcessMatcher>(r#"{"exe":"a.exe","host":"browser"}"#).is_err());
}

// ---- wildcard and matcher ---------------------------------------------------------------------

fn glob(pattern: &str, text: &str) -> bool {
    let pattern: Vec<char> = pattern.chars().collect();
    let text: Vec<char> = text.chars().collect();
    wildcard_match(&pattern, &text)
}

#[test]
fn wildcard_semantics() {
    let cases = [
        ("gimp-*.exe", "gimp-2.10.exe", true),
        ("gimp-*.exe", "gimp-.exe", true),
        ("gimp-*.exe", "gimp.exe", false),
        ("*", "", true),
        ("*", "anything", true),
        ("", "", true),
        ("", "a", false),
        ("a*b*c", "abc", true),
        ("a*b*c", "aXbYc", true),
        ("a*b*c", "aXbY", false),
        ("a*b", "abab", true),
        ("*a*a*a*a", "aaaa", true),
        ("*a*a*a*a", "aaa", false),
        ("a**b", "ab", true),
        ("abc", "abcd", false),
        ("abcd", "abc", false),
        ("?.exe", "a.exe", false), // only `*` is special
        ("a.exe", "a.exe", true),
        ("a.exe", "aXexe", false), // `.` is literal
        ("[ab].exe", "a.exe", false),
    ];
    for (pattern, text, expected) in cases {
        assert_eq!(glob(pattern, text), expected, "{pattern:?} vs {text:?}");
    }
}

#[test]
fn wildcard_is_linear_enough_on_pathological_input() {
    let text = "a".repeat(260);
    assert!(!glob("*a*a*a*b.exe", &text));
}

#[test]
fn matcher_is_case_insensitive() {
    let photoshop = matcher("Photoshop.exe", None);
    assert!(matcher_matches(
        &photoshop,
        "PHOTOSHOP.EXE",
        r"C:\PS\PHOTOSHOP.EXE"
    ));
    assert!(matcher_matches(
        &photoshop,
        "photoshop.exe",
        r"c:\ps\photoshop.exe"
    ));
    assert!(!matcher_matches(
        &photoshop,
        "Photoshop Elements.exe",
        r"C:\Photoshop Elements.exe"
    ));
    assert!(!matcher_matches(
        &photoshop,
        "Photoshop.exe.bak",
        r"C:\Photoshop.exe.bak"
    ));
}

#[test]
fn matcher_lowercases_unicode() {
    let m = matcher("ÉDITEUR.exe", None);
    assert!(matcher_matches(&m, "éditeur.EXE", r"C:\éditeur.exe"));
    let m = matcher("Studio*.exe", Some("ÜBER"));
    assert!(matcher_matches(
        &m,
        "studio Pro.exe",
        r"C:\Programme\über\studio Pro.exe"
    ));
    assert!(!matcher_matches(
        &m,
        "studio Pro.exe",
        r"C:\Programme\uber\studio Pro.exe"
    ));
}

#[test]
fn matcher_compares_the_file_name_not_the_path() {
    let m = matcher("Figma.exe", None);
    assert!(!matcher_matches(
        &m,
        "Updater.exe",
        r"C:\Figma.exe\Updater.exe"
    ));
    let m = matcher("*Figma*.exe", None);
    assert!(!matcher_matches(&m, "Updater.exe", r"C:\Figma\Updater.exe"));
}

#[test]
fn path_includes_requires_a_path_substring() {
    let m = matcher("Designer.exe", Some("Affinity"));
    assert!(matcher_matches(
        &m,
        "Designer.exe",
        r"C:\Program Files\Affinity\Designer\Designer.exe"
    ));
    assert!(matcher_matches(
        &m,
        "designer.exe",
        r"c:\program files\AFFINITY\designer.exe"
    ));
    assert!(!matcher_matches(
        &m,
        "Designer.exe",
        r"C:\Tools\Designer.exe"
    ));
    // A blank fragment behaves as if absent.
    let blank = matcher("Designer.exe", Some("  "));
    assert!(matcher_matches(
        &blank,
        "Designer.exe",
        r"C:\Tools\Designer.exe"
    ));
}

// ---- registry matching on real image paths ----------------------------------------------------

#[test]
fn real_world_paths_match_the_expected_application() {
    let registry = all_enabled();
    let cases = [
        (
            r"C:\Users\x\AppData\Local\Figma\app-125.4.7\Figma.exe",
            "figma",
        ),
        (
            r"C:\Users\x\AppData\Local\FigmaBeta\app-125.5.0\Figma Beta.exe",
            "figma",
        ),
        (
            r"C:\Program Files\Adobe\Adobe After Effects 2025\Support Files\AfterFX.exe",
            "adobe-after-effects",
        ),
        (
            r"C:\Program Files\Adobe\Adobe After Effects (Beta)\Support Files\AfterFX (Beta).exe",
            "adobe-after-effects",
        ),
        (
            r"C:\Program Files\Blender Foundation\Blender 5.2\blender.exe",
            "blender",
        ),
        (r"C:\Program Files\GIMP 2\bin\gimp-2.10.exe", "gimp"),
        (r"C:\Program Files\GIMP 3\bin\gimp-3.0.exe", "gimp"),
        (r"C:\Program Files\GIMP 3\bin\gimp.exe", "gimp"),
        (
            r"C:\Program Files\Affinity\Designer 2\Designer.exe",
            "affinity-designer",
        ),
        (
            r"C:\Program Files\Affinity\Affinity Designer 2\Affinity Designer 2.exe",
            "affinity-designer",
        ),
        (r"C:\Tools\Designer.exe", "unknown"),
        (
            r"C:\Users\x\AppData\Local\Programs\Microsoft VS Code\Code.exe",
            "vscode",
        ),
        (r"C:\Program Files\Microsoft VS Code\Code.exe", "vscode"),
        (r"C:\Games\Code.exe", "unknown"),
        (
            r"C:\Program Files\Adobe\Adobe Photoshop 2025\Photoshop.exe",
            "adobe-photoshop",
        ),
        (r"C:\PROGRAM FILES\ADOBE\PHOTOSHOP.EXE", "adobe-photoshop"),
        (
            r"C:\Program Files\Adobe\Adobe Premiere Pro 2025\Adobe Premiere Pro.exe",
            "adobe-premiere-pro",
        ),
        (
            r"C:\Program Files\Blackmagic Design\DaVinci Resolve\Resolve.exe",
            "davinci-resolve",
        ),
        (
            r"C:\Program Files\Side Effects Software\Houdini 21.0\bin\houdinifx.exe",
            "houdini",
        ),
        (
            r"C:\Program Files\Maxon Cinema 4D 2025\Cinema 4D.exe",
            "cinema-4d",
        ),
        (r"C:\Program Files\Krita (x64)\bin\krita.exe", "krita"),
        (r"C:\Windows\explorer.exe", "unknown"),
        (r"C:\Program Files\Mozilla Firefox\firefox.exe", "unknown"),
        ("", "unknown"),
    ];
    for (path, expected) in cases {
        assert_eq!(outcome_for(&registry, path), expected, "{path}");
    }
}

/// The id a terminal-detection lookup credits for `path`, or `none`.
fn terminal_outcome_for(registry: &Registry, path: &str) -> String {
    let exe_name = crate::platform::exe_name_from_path(path);
    registry
        .match_terminal_tool(exe_name, path)
        .map_or_else(|| "none".to_string(), |found| found.app.id.clone())
}

/// `registry` with exactly the applications in `ids` enabled.
fn with_enabled(registry: &Registry, ids: &[&str]) -> Registry {
    Registry::new(
        registry
            .apps()
            .iter()
            .cloned()
            .map(|mut app| {
                app.enabled = ids.contains(&app.id.as_str());
                app
            })
            .collect(),
    )
}

#[test]
fn ai_tool_windows_match_their_built_ins() {
    let registry = all_enabled();
    let cases = [
        (CLAUDE_MSIX, "claude"),
        (
            r"C:\Program Files\WindowsApps\Claude_1.2.3.0_x64__pzs8sxrjxfjjc\app\Claude.exe",
            "claude",
        ),
        (CLAUDE_LEGACY, "claude"),
        // The Claude Desktop helper and the Claude Code CLI are not the Claude window.
        (CLAUDE_HELPER, "unknown"),
        (CLAUDE_CODE_CLI, "unknown"),
        (r"C:\Tools\claude.exe", "unknown"),
        (CHATGPT_MSIX, "chatgpt"),
        (
            r"C:\Program Files\WindowsApps\OpenAI.Codex_26.715.1.0_x64__2p2nqsd0c76g0\app\Codex.exe",
            "chatgpt",
        ),
        (
            r"C:\Program Files\WindowsApps\OpenAI.ChatGPT-Desktop_1.2025.1.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe",
            "chatgpt",
        ),
        // If the bundled Codex ever owned a window it would count as the ChatGPT app.
        (CHATGPT_BUNDLED_CODEX, "chatgpt"),
        (CODEX_CLI, "unknown"),
        (
            r"C:\Users\dell\AppData\Local\Programs\cursor\Cursor.exe",
            "grok-build",
        ),
        (
            r"C:\Users\dell\AppData\Local\Programs\Cursor_\Cursor.exe",
            "grok-build",
        ),
        (
            r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1.23.12811.0_x64__8wekyb3d8bbwe\WindowsTerminal.exe",
            "terminal",
        ),
        (r"C:\Windows\System32\conhost.exe", "terminal"),
        (r"C:\Windows\System32\cmd.exe", "terminal"),
        (
            r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
            "terminal",
        ),
        (r"C:\Program Files\PowerShell\7\pwsh.exe", "terminal"),
        (r"C:\Program Files\WezTerm\wezterm-gui.exe", "terminal"),
        (r"C:\Program Files\Alacritty\alacritty.exe", "terminal"),
        (r"C:\Program Files\Git\usr\bin\mintty.exe", "terminal"),
        // Windows Terminal's pseudo-console host never owns a window and is not a match.
        (
            r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1.23.12811.0_x64__8wekyb3d8bbwe\OpenConsole.exe",
            "unknown",
        ),
        // Command-line tools never match as windows.
        (r"C:\Users\dell\.grok\bin\grok.exe", "unknown"),
        (r"C:\Users\dell\.grok\bin\agent.exe", "unknown"),
        (
            r"C:\Program Files\GitHub Copilot CLI\copilot.exe",
            "unknown",
        ),
    ];
    for (path, expected) in cases {
        assert_eq!(outcome_for(&registry, path), expected, "{path}");
    }
}

#[test]
fn the_four_claude_exe_paths() {
    let registry = all_enabled();
    // Window matching: only the desktop app counts as Claude.
    assert_eq!(outcome_for(&registry, CLAUDE_MSIX), "claude");
    assert_eq!(outcome_for(&registry, CLAUDE_LEGACY), "claude");
    assert_eq!(outcome_for(&registry, CLAUDE_HELPER), "unknown");
    assert_eq!(outcome_for(&registry, CLAUDE_CODE_CLI), "unknown");
    // Terminal matching (only ever applied to processes started from a terminal).
    assert_eq!(
        terminal_outcome_for(&registry, CLAUDE_CODE_CLI),
        "claude-code"
    );
    assert_eq!(
        terminal_outcome_for(
            &registry,
            r"C:\Users\dell\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code-win32-x64\claude.exe"
        ),
        "claude-code"
    );
}

#[test]
fn terminal_matching_never_credits_the_bundled_codex_to_chatgpt() {
    let registry = all_enabled();
    assert_eq!(
        terminal_outcome_for(&registry, CHATGPT_BUNDLED_CODEX),
        "codex-cli"
    );
    assert_eq!(terminal_outcome_for(&registry, CODEX_CLI), "codex-cli");
    // With Codex CLI off and ChatGPT on, the bundled codex.exe still matches nothing here.
    let chatgpt_only = with_enabled(&registry, &["chatgpt"]);
    assert_eq!(
        terminal_outcome_for(&chatgpt_only, CHATGPT_BUNDLED_CODEX),
        "none"
    );
    assert_eq!(terminal_outcome_for(&chatgpt_only, CHATGPT_MSIX), "none");
}

#[test]
fn cli_built_ins_match_their_terminal_processes() {
    let registry = all_enabled();
    let cases = [
        (r"C:\Users\dell\.grok\bin\grok.exe", "grok-build-cli"),
        (r"C:\Users\dell\.grok\bin\gork.exe", "grok-build-cli"),
        (r"C:\Users\dell\.grok\bin\agent.exe", "grok-build-cli"),
        (r"C:\Users\dell\.grok\bin\agent-host.exe", "grok-build-cli"),
        (r"C:\Tools\agent.exe", "none"),
        (r"C:\Tools\agent-host.exe", "none"),
        (
            r"C:\Users\dell\AppData\Local\Microsoft\WinGet\Packages\GitHub.Copilot_Microsoft.Winget.Source_8wekyb3d8bbwe\copilot.exe",
            "copilot-cli",
        ),
        // Terminal matching sees only `host: "terminal"` matchers.
        (r"C:\Windows\System32\cmd.exe", "none"),
        (CHATGPT_MSIX, "none"),
        (r"C:\Program Files\nodejs\node.exe", "none"),
    ];
    for (path, expected) in cases {
        assert_eq!(terminal_outcome_for(&registry, path), expected, "{path}");
    }
}

// Install locations from the M2 research (docs/ai-tools-plan.md §4a): vendor docs, winget,
// Scoop and Chocolatey manifests, and file libraries. None comes from a probe on a real PC yet.
const DEVIN_CLI: &str = r"C:\Users\dell\AppData\Local\devin\bin\devin.exe";
const DEVIN_CLI_WINGET_USER: &str = r"C:\Users\dell\AppData\Local\Microsoft\WinGet\Packages\CognitionAI.DevinCLI_Microsoft.Winget.Source_8wekyb3d8bbwe\bin\devin.exe";
const DEVIN_CLI_WINGET_MACHINE: &str = r"C:\Program Files\WinGet\Packages\CognitionAI.DevinCLI_Microsoft.Winget.Source_8wekyb3d8bbwe\bin\devin.exe";
const COPILOT_CLI_WINGET: &str = r"C:\Users\dell\AppData\Local\Microsoft\WinGet\Packages\GitHub.Copilot_Microsoft.Winget.Source_8wekyb3d8bbwe\copilot.exe";
const COPILOT_CLI_NPM: &str =
    r"C:\Users\dell\AppData\Roaming\npm\node_modules\@github\copilot-win32-x64\copilot.exe";

#[test]
fn researched_ai_apps_match_their_windows() {
    let registry = all_enabled();
    let cases = [
        // Windsurf, renamed Devin Desktop in June 2026: old and new exe, old and new folders.
        (
            r"C:\Users\dell\AppData\Local\Programs\Windsurf\Windsurf.exe",
            "windsurf",
        ),
        (r"C:\Program Files\Windsurf\Windsurf.exe", "windsurf"),
        (
            r"C:\Users\dell\AppData\Local\Programs\Windsurf\Devin.exe",
            "windsurf",
        ),
        (r"C:\Program Files\Windsurf\Devin.exe", "windsurf"),
        (
            r"C:\Users\dell\AppData\Local\Programs\Devin\Devin.exe",
            "windsurf",
        ),
        (r"C:\Program Files\Devin\Devin.exe", "windsurf"),
        // A VS Code-style update staging folder still sits below the app folder.
        (
            r"C:\Users\dell\AppData\Local\Programs\Devin\_\Devin.exe",
            "windsurf",
        ),
        // Grok Bot: per-user, all-users and Scoop installs.
        (
            r"C:\Users\dell\AppData\Local\Programs\Grok Bot\Grok Bot.exe",
            "grok-bot",
        ),
        (r"C:\Program Files\Grok Bot\Grok Bot.exe", "grok-bot"),
        (
            r"C:\Users\dell\scoop\apps\grok-bot\current\Grok Bot.exe",
            "grok-bot",
        ),
        // Microsoft Copilot: the 2026 app, its private Edge, the legacy Store app, and the
        // Microsoft 365 Copilot app it replaced in place (its Copilot-only executable).
        (
            r"C:\Program Files (x86)\Microsoft\Copilot\Application\mscopilot.exe",
            "microsoft-copilot",
        ),
        (
            r"C:\Program Files (x86)\Microsoft\Copilot\Application\150.0.4078.96\msedge.exe",
            "microsoft-copilot",
        ),
        (
            r"C:\Program Files\WindowsApps\Microsoft.Copilot_1.25061.104.0_x64__8wekyb3d8bbwe\Copilot.exe",
            "microsoft-copilot",
        ),
        (
            r"C:\Program Files\WindowsApps\Microsoft.MicrosoftOfficeHub_19.2512.53121.0_x64__8wekyb3d8bbwe\M365Copilot.exe",
            "microsoft-copilot",
        ),
        // GitHub Copilot app: per-user, machine, Insiders and Scoop installs, and the fallback
        // name in case the binary is renamed to the product name.
        (
            r"C:\Users\dell\AppData\Local\Programs\GitHub Copilot\github.exe",
            "github-copilot-app",
        ),
        (
            r"C:\Program Files\GitHub Copilot\github.exe",
            "github-copilot-app",
        ),
        (
            r"C:\Users\dell\AppData\Local\Programs\GitHub Copilot Insiders\github.exe",
            "github-copilot-app",
        ),
        (
            r"C:\Users\dell\scoop\apps\github-copilot\current\github.exe",
            "github-copilot-app",
        ),
        (
            r"C:\Users\dell\AppData\Local\Programs\GitHub Copilot\GitHub Copilot.exe",
            "github-copilot-app",
        ),
        // Gemini: per-user install, its launcher, and a machine-wide install.
        (
            r"C:\Users\dell\AppData\Local\Google\Gemini\Gemini.exe",
            "gemini",
        ),
        (
            r"C:\Users\dell\AppData\Local\Google\Gemini\GeminiAppLauncher.exe",
            "gemini",
        ),
        (r"C:\Program Files\Google\Gemini\Gemini.exe", "gemini"),
        // Perplexity: the Store app (exe name not yet seen, so any `Perplexity*.exe` in its
        // package) and the retired ToDesktop app.
        (
            r"C:\Program Files\WindowsApps\PerplexityAI.PerplexityApp_2026.12.23785.0_x64__3jh4kjrg4dzr2\app\Perplexity.exe",
            "perplexity",
        ),
        (
            r"C:\Program Files\WindowsApps\PerplexityAI.PerplexityApp_2026.12.23785.0_x64__3jh4kjrg4dzr2\Perplexity Personal Computer.exe",
            "perplexity",
        ),
        (
            r"C:\Users\dell\AppData\Local\Programs\perplexity\Perplexity.exe",
            "perplexity",
        ),
    ];
    for (path, expected) in cases {
        assert_eq!(outcome_for(&registry, path), expected, "{path}");
    }
}

#[test]
fn researched_ai_apps_never_claim_look_alikes() {
    let registry = all_enabled();
    let cases = [
        // The Devin CLI shares the desktop app's exe name (matching ignores case).
        DEVIN_CLI,
        DEVIN_CLI_WINGET_USER,
        DEVIN_CLI_WINGET_MACHINE,
        r"C:\Tools\Devin.exe",
        // The Grok Build CLI, and an unrelated tool, are not Grok Bot.
        r"C:\Users\dell\.grok\bin\grok.exe",
        r"C:\Users\dell\AppData\Local\Programs\Grok Bot\grok.exe",
        r"C:\Tools\GrokBot\GrokBot.exe",
        // Real Edge in every channel, Edge's own core and WebView2 are not Copilot.
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files (x86)\Microsoft\Edge Beta\Application\msedge.exe",
        r"C:\Program Files (x86)\Microsoft\Edge Dev\Application\msedge.exe",
        r"C:\Users\dell\AppData\Local\Microsoft\Edge SxS\Application\msedge.exe",
        r"C:\Program Files (x86)\Microsoft\EdgeCore\150.0.4078.96\msedge.exe",
        r"C:\Program Files (x86)\Microsoft\EdgeWebView\Application\150.0.4078.96\msedgewebview2.exe",
        // The GitHub Copilot CLI (WinGet and npm) is neither Microsoft Copilot nor the app.
        COPILOT_CLI_WINGET,
        COPILOT_CLI_NPM,
        r"C:\Program Files\GitHub Copilot CLI\copilot.exe",
        r"C:\Tools\WebViewHost.exe",
        // The Office hub's generic host, in every build: before the Copilot rename this package
        // was the Microsoft 365 (Office) document launcher, so its time is not AI time.
        r"C:\Program Files\WindowsApps\Microsoft.MicrosoftOfficeHub_18.2412.1105.0_x64__8wekyb3d8bbwe\WebViewHost.exe",
        r"C:\Program Files\WindowsApps\Microsoft.MicrosoftOfficeHub_19.2512.53121.0_x64__8wekyb3d8bbwe\WebViewHost.exe",
        // GitHub Desktop, the GitHub CLI and the 2012-2017 GitHub for Windows.
        r"C:\Users\dell\AppData\Local\GitHubDesktop\app-3.5.4\GitHubDesktop.exe",
        r"C:\Program Files\GitHub CLI\gh.exe",
        r"C:\Users\dell\AppData\Local\Apps\2.0\Q1W2E3R4.T5Y\A1S2D3F4.G5H\gith..tion_317444273a93ac29_0003.0003_5794af8169eeff14\GitHub.exe",
        // An unofficial Gemini wrapper, and Chrome.
        r"C:\Users\dell\AppData\Local\Programs\Gemini\Gemini.exe",
        r"C:\Program Files\Gemini Desktop\Gemini.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        // Comet, Perplexity's browser, stays a custom app; a stray Perplexity.exe is not the app.
        r"C:\Users\dell\AppData\Local\Perplexity\Comet\Application\comet.exe",
        r"C:\Tools\Perplexity.exe",
    ];
    for path in cases {
        assert_eq!(outcome_for(&registry, path), "unknown", "{path}");
    }
    // The command-line tools are still found by terminal detection, never as these apps.
    for (path, expected) in [
        (COPILOT_CLI_WINGET, "copilot-cli"),
        (COPILOT_CLI_NPM, "copilot-cli"),
        (r"C:\Users\dell\.grok\bin\grok.exe", "grok-build-cli"),
        (DEVIN_CLI, "none"),
        (
            r"C:\Users\dell\AppData\Local\Programs\Devin\Devin.exe",
            "none",
        ),
    ] {
        assert_eq!(terminal_outcome_for(&registry, path), expected, "{path}");
    }
}

#[test]
fn copilots_bundled_edge_outranks_a_plain_edge_matcher() {
    // No Edge built-in exists, but a user who tracks Edge with a bare `msedge.exe` custom app
    // keeps real Edge, and Copilot's private Edge still counts as Copilot (path + exact, 3,
    // against exact, 1).
    let mut edge = app("custom-edge", vec![matcher("msedge.exe", None)]);
    edge.built_in = false;
    edge.sort_order = 999;
    let mut apps = all_enabled().apps().to_vec();
    apps.push(edge);
    let registry = Registry::new(apps);
    assert_eq!(
        outcome_for(
            &registry,
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
        ),
        "custom-edge"
    );
    assert_eq!(
        outcome_for(
            &registry,
            r"C:\Program Files (x86)\Microsoft\Copilot\Application\150.0.4078.96\msedge.exe"
        ),
        "microsoft-copilot"
    );
}

#[test]
fn window_matching_ignores_terminal_matchers_and_the_picker_does_not() {
    let mut cli = app("my-cli", vec![terminal_matcher("tool.exe", None)]);
    cli.built_in = false;
    let registry = Registry::new(vec![cli]);
    assert_eq!(
        registry.match_process("tool.exe", r"C:\Tools\tool.exe"),
        MatchOutcome::Unknown
    );
    assert!(registry
        .tracked_app(&crate::platform::ProcessInfo {
            pid: 1,
            exe_name: "tool.exe".to_string(),
            exe_path: r"C:\Tools\tool.exe".to_string(),
        })
        .is_none());
    assert!(matches!(
        registry.match_listed("tool.exe", r"C:\Tools\tool.exe"),
        MatchOutcome::Tracked(app) if app.id == "my-cli"
    ));
    assert_eq!(
        terminal_outcome_for(&registry, r"C:\Tools\tool.exe"),
        "my-cli"
    );

    // The seeded registry: Claude Code is off, so the picker shows it as listed (off).
    let seeded = as_seeded();
    assert!(matches!(
        seeded.match_listed("claude.exe", CLAUDE_CODE_CLI),
        MatchOutcome::Disabled(app) if app.id == "claude-code"
    ));
    assert_eq!(outcome_for(&seeded, CLAUDE_CODE_CLI), "unknown");
}

#[test]
fn terminal_hosts_are_the_terminal_built_ins_executables_even_when_off() {
    let seeded = as_seeded();
    assert!(!seeded.get(TERMINAL_APP_ID).unwrap().enabled);
    let host = |registry: &Registry, path: &str| {
        registry.is_terminal_host(crate::platform::exe_name_from_path(path), path)
    };
    for path in [
        r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1.23.12811.0_x64__8wekyb3d8bbwe\WindowsTerminal.exe",
        r"C:\Windows\System32\cmd.exe",
        r"C:\Windows\System32\WindowsPowerShell\v1.0\POWERSHELL.EXE",
        r"C:\Program Files\PowerShell\7\pwsh.exe",
        r"C:\Windows\System32\conhost.exe",
    ] {
        assert!(host(&seeded, path), "{path}");
    }
    // IDEs and the tools themselves are never terminal hosts.
    for path in [
        r"C:\Program Files\Microsoft VS Code\Code.exe",
        r"C:\Users\dell\AppData\Local\Programs\cursor\Cursor.exe",
        CLAUDE_CODE_CLI,
        CLAUDE_MSIX,
        r"C:\Windows\explorer.exe",
    ] {
        assert!(!host(&seeded, path), "{path}");
    }
    // A registry without the row falls back to the compiled-in executables.
    assert!(host(&Registry::default(), r"C:\Windows\System32\cmd.exe"));
    assert!(!host(&Registry::default(), r"C:\Windows\explorer.exe"));
    // The user's edit of the Terminal row decides (here: another terminal added).
    let mut edited: Vec<ApplicationDefinition> = seeded.apps().to_vec();
    let terminal = edited.iter_mut().find(|a| a.id == TERMINAL_APP_ID).unwrap();
    terminal.matchers.push(matcher("Tabby.exe", None));
    let edited = Registry::new(edited);
    assert!(host(
        &edited,
        r"C:\Users\dell\AppData\Local\Programs\Tabby\Tabby.exe"
    ));
    // A custom application on a terminal's exe does not make it a host by itself.
    let mut custom = app("custom-wave", vec![matcher("Wave.exe", None)]);
    custom.built_in = false;
    let mut apps = seeded.apps().to_vec();
    apps.push(custom);
    assert!(!host(
        &Registry::new(apps),
        r"C:\Program Files\Wave\Wave.exe"
    ));
}

#[test]
fn terminal_candidates_are_named_by_enabled_tools_only() {
    let seeded = as_seeded();
    assert!(
        !seeded.tracks_terminal_tools(),
        "every CLI built-in starts off"
    );
    assert!(!seeded.may_be_terminal_tool("claude.exe"));

    let registry = with_enabled(&seeded, &["claude-code", "grok-build-cli"]);
    assert!(registry.tracks_terminal_tools());
    assert!(registry.may_be_terminal_tool("claude.exe"));
    assert!(registry.may_be_terminal_tool("CLAUDE.EXE"));
    // The path filter is checked later, against the full path.
    assert!(registry.may_be_terminal_tool("agent.exe"));
    assert!(
        !registry.may_be_terminal_tool("codex.exe"),
        "Codex CLI is off"
    );
    assert!(!registry.may_be_terminal_tool("node.exe"));
    assert!(!registry.may_be_terminal_tool("pwsh.exe"));
}

#[test]
fn the_best_terminal_match_follows_the_usual_precedence() {
    let registry = all_enabled();
    let grok = registry
        .match_terminal_tool("agent.exe", r"C:\Users\dell\.grok\bin\agent.exe")
        .unwrap();
    let claude = registry
        .match_terminal_tool("claude.exe", CLAUDE_CODE_CLI)
        .unwrap();
    // `agent.exe` + `.grok` (3) outranks a bare `claude.exe` (1).
    assert!(grok.is_better_than(&claude));
    assert!(!claude.is_better_than(&grok));
    assert!(!claude.is_better_than(&claude));
    // On equal rank a user-defined tool wins.
    let mut custom = app("custom-claude", vec![terminal_matcher("claude.exe", None)]);
    custom.built_in = false;
    custom.sort_order = 999;
    let mut apps = registry.apps().to_vec();
    apps.push(custom);
    let with_custom = Registry::new(apps);
    assert_eq!(
        terminal_outcome_for(&with_custom, CLAUDE_CODE_CLI),
        "custom-claude"
    );
}

/// `app` with the given creation and last-change times (store format).
fn stamped(mut app: ApplicationDefinition, created: &str, updated: &str) -> ApplicationDefinition {
    app.created_at = created.to_string();
    app.updated_at = updated.to_string();
    app
}

const FIRST_RUN: &str = "2026-03-01T09:00:00.000Z";
const CUSTOM_ADDED: &str = "2026-06-01T09:00:00.000Z";
const UPDATE_SEEDED: &str = "2026-12-21T09:00:00.000Z";
const LATER: &str = "2026-12-22T09:00:00.000Z";

#[test]
fn new_disabled_built_in_does_not_shadow_enabled_custom_app() {
    // Claude arrives with an update, switched off, with a path-qualified matcher (rank 3); the
    // user has tracked Claude.exe with a custom application (rank 1) since before the update.
    let mut built_in = stamped(
        app(
            "claude",
            vec![matcher("Claude.exe", Some("__pzs8sxrjxfjjc"))],
        ),
        UPDATE_SEEDED,
        UPDATE_SEEDED,
    );
    built_in.enabled = false;
    let mut custom = stamped(
        app("custom-1a2b3c4d", vec![matcher("Claude.exe", None)]),
        CUSTOM_ADDED,
        CUSTOM_ADDED,
    );
    custom.built_in = false;
    custom.sort_order = 999;
    let registry = Registry::new(vec![built_in.clone(), custom.clone()]);
    assert_eq!(outcome_for(&registry, CLAUDE_MSIX), "custom-1a2b3c4d");

    // Switching the built-in on is the switch: it then wins on specificity.
    built_in.enabled = true;
    built_in.updated_at = LATER.to_string();
    let registry = Registry::new(vec![built_in.clone(), custom.clone()]);
    assert_eq!(outcome_for(&registry, CLAUDE_MSIX), "claude");

    // Switched off again by the user: that means "don't track this", custom app or not.
    built_in.enabled = false;
    let registry = Registry::new(vec![built_in.clone(), custom.clone()]);
    assert_eq!(outcome_for(&registry, CLAUDE_MSIX), "disabled:claude");

    // A newcomer with the custom application off too: untracked (no fall-through).
    built_in.updated_at = built_in.created_at.clone();
    custom.enabled = false;
    let registry = Registry::new(vec![built_in.clone(), custom.clone()]);
    assert_eq!(outcome_for(&registry, CLAUDE_MSIX), "disabled:claude");

    // A custom application created after the built-in arrived does not get past it.
    let mut newer_custom = stamped(custom.clone(), LATER, LATER);
    newer_custom.enabled = true;
    let registry = Registry::new(vec![built_in.clone(), newer_custom]);
    assert_eq!(outcome_for(&registry, CLAUDE_MSIX), "disabled:claude");

    // The process resolves as before the update: an enabled built-in that already outranked
    // the custom application keeps the time, and the newcomer is simply left out.
    let mut pathed = stamped(
        app("pathed", vec![matcher("Claude.exe", Some("WindowsApps"))]),
        FIRST_RUN,
        FIRST_RUN,
    );
    pathed.sort_order = 5;
    custom.enabled = true;
    let registry = Registry::new(vec![built_in, custom, pathed]);
    assert_eq!(outcome_for(&registry, CLAUDE_MSIX), "pathed");

    // A disabled custom application still blocks a weaker enabled built-in.
    let mut pathed_custom = app("custom-9", vec![matcher("Tool.exe", Some("Vendor"))]);
    pathed_custom.built_in = false;
    pathed_custom.enabled = false;
    let plain_built_in = app("plain", vec![matcher("Tool.exe", None)]);
    let registry = Registry::new(vec![pathed_custom, plain_built_in]);
    assert_eq!(
        outcome_for(&registry, r"C:\Vendor\Tool.exe"),
        "disabled:custom-9"
    );
}

#[test]
fn a_built_in_the_user_switched_off_is_not_overridden_by_a_custom_app() {
    // The user tracks "Adobe" (`Adobe*.exe`, rank 0) and switched off the built-in Adobe Media
    // Encoder (rank 1) to keep render time out.
    const AME: &str = r"C:\Program Files\Adobe\Adobe Media Encoder 2025\Adobe Media Encoder.exe";
    let mut adobe = stamped(
        app("custom-adobe", vec![matcher("Adobe*.exe", None)]),
        CUSTOM_ADDED,
        CUSTOM_ADDED,
    );
    adobe.built_in = false;
    adobe.sort_order = 999;
    let ame = |created: &str, updated: &str| {
        let mut ame = stamped(
            app(
                "adobe-media-encoder",
                vec![matcher("Adobe Media Encoder.exe", None)],
            ),
            created,
            updated,
        );
        ame.enabled = false;
        ame
    };
    // Seeded on first run, before the custom application, and switched off later.
    let registry = Registry::new(vec![ame(FIRST_RUN, LATER), adobe.clone()]);
    assert_eq!(outcome_for(&registry, AME), "disabled:adobe-media-encoder");
    // Seeded on first run and never touched (it arrived off): still not a newcomer.
    let registry = Registry::new(vec![ame(FIRST_RUN, FIRST_RUN), adobe.clone()]);
    assert_eq!(outcome_for(&registry, AME), "disabled:adobe-media-encoder");
    // Added by an update after the custom application, then switched on and off by the user.
    let registry = Registry::new(vec![ame(UPDATE_SEEDED, LATER), adobe.clone()]);
    assert_eq!(outcome_for(&registry, AME), "disabled:adobe-media-encoder");
    // Added by an update and never touched: the custom application keeps the time it had.
    let registry = Registry::new(vec![ame(UPDATE_SEEDED, UPDATE_SEEDED), adobe]);
    assert_eq!(outcome_for(&registry, AME), "custom-adobe");
}

#[test]
fn vscode_is_disabled_by_default_and_does_not_fall_through() {
    let registry = as_seeded();
    assert_eq!(
        outcome_for(&registry, r"C:\Program Files\Microsoft VS Code\Code.exe"),
        "disabled:vscode"
    );
    let process = crate::platform::ProcessInfo {
        pid: 42,
        exe_name: "Code.exe".to_string(),
        exe_path: r"C:\Program Files\Microsoft VS Code\Code.exe".to_string(),
    };
    assert_eq!(registry.tracked_app(&process), None);
}

#[test]
fn tracked_app_reports_id_and_display_name() {
    let registry = as_seeded();
    let process = crate::platform::ProcessInfo {
        pid: 7,
        exe_name: "AfterFX.exe".to_string(),
        exe_path: r"C:\Program Files\Adobe\Adobe After Effects 2025\Support Files\AfterFX.exe"
            .to_string(),
    };
    let tracked = registry
        .tracked_app(&process)
        .expect("after effects is tracked");
    assert_eq!(tracked.application_id, "adobe-after-effects");
    assert_eq!(tracked.application_name, "Adobe After Effects");
}

#[test]
fn disabled_best_match_does_not_fall_through_to_a_weaker_enabled_match() {
    let mut specific = app("affinity", vec![matcher("Designer.exe", Some("Affinity"))]);
    specific.enabled = false;
    let generic = app("any-designer", vec![matcher("*Designer*.exe", None)]);
    let registry = Registry::new(vec![generic, specific]);

    let path = r"C:\Program Files\Affinity\Designer 2\Designer.exe";
    assert_eq!(outcome_for(&registry, path), "disabled:affinity");
    // Elsewhere, only the generic application matches.
    assert_eq!(
        outcome_for(&registry, r"C:\Tools\Designer.exe"),
        "any-designer"
    );
}

#[test]
fn path_includes_beats_exe_only() {
    let exact_exe = app("plain", vec![matcher("Designer.exe", None)]);
    let with_path = app("pathed", vec![matcher("Designer*.exe", Some("Affinity"))]);
    let registry = Registry::new(vec![exact_exe, with_path]);
    // A wildcard qualified by a path (2) outranks an exact exe without one (1).
    assert_eq!(
        outcome_for(&registry, r"C:\Affinity\Designer.exe"),
        "pathed"
    );
    assert_eq!(outcome_for(&registry, r"C:\Other\Designer.exe"), "plain");
}

#[test]
fn exact_exe_beats_wildcard() {
    let wildcard = app("wild", vec![matcher("After*.exe", None)]);
    let exact = app("exact", vec![matcher("AfterFX.exe", None)]);
    let registry = Registry::new(vec![wildcard, exact]);
    assert_eq!(outcome_for(&registry, r"C:\AE\AfterFX.exe"), "exact");
    assert_eq!(outcome_for(&registry, r"C:\AE\AfterFX (Beta).exe"), "wild");
}

#[test]
fn an_application_is_ranked_by_its_most_specific_matcher() {
    // `multi` has a weak wildcard and a strong path-qualified matcher; `single` has an exact exe.
    let multi = app(
        "multi",
        vec![matcher("T*.exe", None), matcher("Tool.exe", Some("Vendor"))],
    );
    let single = app("single", vec![matcher("Tool.exe", None)]);
    let registry = Registry::new(vec![single, multi]);
    assert_eq!(outcome_for(&registry, r"C:\Vendor\Tool.exe"), "multi");
    assert_eq!(outcome_for(&registry, r"C:\Other\Tool.exe"), "single");
}

#[test]
fn custom_application_beats_built_in_on_equal_specificity() {
    let built_in = app("adobe-photoshop", vec![matcher("Photoshop.exe", None)]);
    let mut custom = app("custom-1234abcd", vec![matcher("photoshop.exe", None)]);
    custom.built_in = false;
    custom.sort_order = 999;
    let registry = Registry::new(vec![built_in.clone(), custom.clone()]);
    assert_eq!(
        outcome_for(&registry, r"C:\PS\Photoshop.exe"),
        "custom-1234abcd"
    );
    // Order in the list does not matter.
    let registry = Registry::new(vec![custom, built_in]);
    assert_eq!(
        outcome_for(&registry, r"C:\PS\Photoshop.exe"),
        "custom-1234abcd"
    );
}

#[test]
fn ties_fall_back_to_sort_order_then_id() {
    let mut late = app("a-late", vec![matcher("Tool.exe", None)]);
    late.sort_order = 5;
    let mut early = app("z-early", vec![matcher("Tool.exe", None)]);
    early.sort_order = 1;
    let registry = Registry::new(vec![late.clone(), early.clone()]);
    assert_eq!(outcome_for(&registry, r"C:\Tool.exe"), "z-early");

    late.sort_order = 1;
    let registry = Registry::new(vec![early, late]);
    assert_eq!(outcome_for(&registry, r"C:\Tool.exe"), "a-late");
}

#[test]
fn empty_registry_matches_nothing() {
    let registry = Registry::default();
    assert_eq!(
        registry.match_process("Figma.exe", r"C:\Figma.exe"),
        MatchOutcome::Unknown
    );
    assert!(registry.apps().is_empty());
    assert!(registry.get("figma").is_none());
    assert!(all_enabled().get("figma").is_some());
}

// ---- validation -------------------------------------------------------------------------------

#[test]
fn matcher_validation_table() {
    let long_name = format!("{}.exe", "a".repeat(256)); // 260
    let too_long_name = format!("{}.exe", "a".repeat(257)); // 261
    let long_path = "p".repeat(260);
    let too_long_path = "p".repeat(261);
    let cases: Vec<(&str, Option<&str>, bool)> = vec![
        ("Photoshop.exe", None, true),
        ("  Photoshop.exe  ", None, true),
        ("PHOTOSHOP.EXE", None, true),
        ("Figma Beta.exe", None, true),
        ("gimp-*.exe", None, true),
        ("*a*b*c*.exe", None, true),    // exactly 4 wildcards
        ("*a*b*c*d*.exe", None, false), // 5 wildcards
        ("Designer.exe", Some("Affinity"), true),
        ("Designer.exe", Some("  Affinity  "), true),
        ("Designer.exe", Some(""), false),
        ("Designer.exe", Some("   "), false),
        ("Designer.exe", Some(long_path.as_str()), true),
        ("Designer.exe", Some(too_long_path.as_str()), false),
        (long_name.as_str(), None, true),
        (too_long_name.as_str(), None, false),
        ("", None, false),
        ("   ", None, false),
        ("Photoshop", None, false),
        ("Photoshop.exe.bak", None, false),
        ("Photoshop.com", None, false),
        (".exe", None, false),
        ("*.exe", None, false),
        ("**.exe", None, false),
        ("*.EXE", None, false),
        (r"C:\Apps\Photoshop.exe", None, false),
        (r"Adobe\Photoshop.exe", None, false),
        ("Adobe/Photoshop.exe", None, false),
        ("C:Photoshop.exe", None, false),
        ("é.exe", None, true),
    ];
    for (exe, path_includes, valid) in cases {
        let result = validate_matcher(&matcher(exe, path_includes));
        assert_eq!(
            result.is_ok(),
            valid,
            "{exe:?} / {path_includes:?}: {result:?}"
        );
        if let Err(message) = result {
            assert!(!message.is_empty());
        }
    }
}

fn input(id: Option<&str>, display_name: &str, matchers: Vec<ProcessMatcher>) -> ApplicationInput {
    ApplicationInput {
        id: id.map(str::to_string),
        display_name: display_name.to_string(),
        category: AppCategory::Design,
        matchers,
        enabled: true,
        include_in_reports: true,
    }
}

#[test]
fn input_validation_table() {
    let ok = || vec![matcher("Tool.exe", None)];
    let sixteen: Vec<ProcessMatcher> = (0..16)
        .map(|i| matcher(&format!("t{i}.exe"), None))
        .collect();
    let seventeen: Vec<ProcessMatcher> = (0..17)
        .map(|i| matcher(&format!("t{i}.exe"), None))
        .collect();
    let max_id = format!("a{}", "b".repeat(63)); // 64
    let long_id = format!("a{}", "b".repeat(64)); // 65
    let name_80 = "n".repeat(80);
    let name_81 = "n".repeat(81);
    let cases: Vec<(ApplicationInput, bool)> = vec![
        (input(None, "Tool", ok()), true),
        (input(Some("custom-1a2b3c4d"), "Tool", ok()), true),
        (input(Some("figma"), "Figma", ok()), true),
        (input(Some("3d-tool"), "3D", ok()), true),
        (input(Some("ab"), "Tool", ok()), true),
        (input(Some(max_id.as_str()), "Tool", ok()), true),
        (input(Some(long_id.as_str()), "Tool", ok()), false),
        (input(Some("a"), "Tool", ok()), false),
        (input(Some(""), "Tool", ok()), false),
        (input(Some("-figma"), "Tool", ok()), false),
        (input(Some("Figma"), "Tool", ok()), false),
        (input(Some("fig_ma"), "Tool", ok()), false),
        (input(Some("fig ma"), "Tool", ok()), false),
        (input(Some("figmä"), "Tool", ok()), false),
        (input(None, "", ok()), false),
        (input(None, "   ", ok()), false),
        (input(None, "  Tool  ", ok()), true),
        (input(None, &name_80, ok()), true),
        (input(None, &name_81, ok()), false),
        (input(None, "Tool", Vec::new()), false),
        (input(None, "Tool", sixteen), true),
        (input(None, "Tool", seventeen), false),
        (
            input(
                None,
                "Tool",
                vec![matcher("Tool.exe", None), matcher("*.exe", None)],
            ),
            false,
        ),
    ];
    for (input, valid) in cases {
        let result = validate_input(&input);
        assert_eq!(result.is_ok(), valid, "{input:?}: {result:?}");
    }
}

#[test]
fn input_errors_name_the_offending_matcher() {
    let err = validate_input(&input(
        None,
        "Tool",
        vec![matcher("Tool.exe", None), matcher("Tool", None)],
    ))
    .expect_err("second matcher is invalid");
    assert!(err.starts_with("Executable 2:"), "{err}");
}
