//! Application registry: which processes count as which application.
//!
//! Defaults come from `packages/shared-types/data/default-applications.json` (shared with the
//! TypeScript packages). Matching rules: docs/architecture.md §5.
//!
//! Two kinds of matcher exist. A window matcher (no `host`) is tested against the process that
//! owns the foreground window. A `host: "terminal"` matcher names a command-line tool that runs
//! inside a terminal; it is tested only by the opt-in terminal detection in
//! `tracker::terminal`, and ordinary window matching ignores it.

use std::cmp::Ordering;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

use crate::platform::ProcessInfo;
use crate::tracker::TrackedApp;

use matching::{NormalizedProcess, Scope};

mod matching;
mod validation;

#[cfg(test)]
mod tests;

/// The built-in registry, embedded at compile time.
pub const DEFAULT_APPLICATIONS_JSON: &str =
    include_str!("../../../../../packages/shared-types/data/default-applications.json");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum AppCategory {
    #[serde(rename = "design")]
    Design,
    #[serde(rename = "motion")]
    Motion,
    #[serde(rename = "video")]
    Video,
    #[serde(rename = "3d")]
    ThreeD,
    #[serde(rename = "photo")]
    Photo,
    #[serde(rename = "audio")]
    Audio,
    #[serde(rename = "publishing")]
    Publishing,
    #[serde(rename = "code")]
    Code,
    #[serde(rename = "ai")]
    Ai,
    #[serde(rename = "other")]
    Other,
}

impl AppCategory {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Design => "design",
            Self::Motion => "motion",
            Self::Video => "video",
            Self::ThreeD => "3d",
            Self::Photo => "photo",
            Self::Audio => "audio",
            Self::Publishing => "publishing",
            Self::Code => "code",
            Self::Ai => "ai",
            Self::Other => "other",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "design" => Self::Design,
            "motion" => Self::Motion,
            "video" => Self::Video,
            "3d" => Self::ThreeD,
            "photo" => Self::Photo,
            "audio" => Self::Audio,
            "publishing" => Self::Publishing,
            "code" => Self::Code,
            "ai" => Self::Ai,
            "other" => Self::Other,
            _ => return None,
        })
    }
}

/// Where a matcher looks for its process. Absent (`None`): the process that owns the foreground
/// window, as for every application before terminal detection existed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum MatcherHost {
    /// A command-line tool that runs inside a terminal (Claude Code, Codex CLI). Tested only by
    /// the opt-in terminal detection: against processes started from the terminal in front, or
    /// against the front process when it owns its own console. Window matching ignores it.
    #[serde(rename = "terminal")]
    Terminal,
}

/// Identifies a process: `exe` (case-insensitive, `*` wildcard), optional `path_includes`, and
/// optional `host` (see [`MatcherHost`]).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessMatcher {
    pub exe: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path_includes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<MatcherHost>,
}

impl ProcessMatcher {
    /// A command-line tool matcher (`host: "terminal"`).
    pub fn is_terminal_tool(&self) -> bool {
        self.host == Some(MatcherHost::Terminal)
    }
}

/// Id of the built-in whose executables are the terminal hosts walked by terminal detection.
pub const TERMINAL_APP_ID: &str = "terminal";

/// Entry in the embedded defaults file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultApplication {
    pub id: String,
    pub display_name: String,
    pub category: AppCategory,
    pub enabled_by_default: bool,
    pub matchers: Vec<ProcessMatcher>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultApplicationsFile {
    pub version: u32,
    pub applications: Vec<DefaultApplication>,
}

/// An application as stored locally. Serialized shape = `ApplicationDefinition` in shared-types.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplicationDefinition {
    pub id: String,
    pub display_name: String,
    pub category: AppCategory,
    pub matchers: Vec<ProcessMatcher>,
    pub enabled: bool,
    pub include_in_reports: bool,
    pub built_in: bool,
    pub sort_order: i64,
    /// ISO-8601 UTC.
    pub created_at: String,
    /// ISO-8601 UTC.
    pub updated_at: String,
}

/// Payload of `save_application`. `id: None` creates a custom application.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplicationInput {
    pub id: Option<String>,
    pub display_name: String,
    pub category: AppCategory,
    pub matchers: Vec<ProcessMatcher>,
    pub enabled: bool,
    pub include_in_reports: bool,
}

/// Result of matching a process against the registry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MatchOutcome<'a> {
    /// Best match is an enabled application: record it.
    Tracked(&'a ApplicationDefinition),
    /// Best match is a disabled application: do not record (no fall-through).
    Disabled(&'a ApplicationDefinition),
    /// No application matches.
    Unknown,
}

/// An enabled application whose `host: "terminal"` matcher accepts a process, with its rank, so
/// matches found in different processes can be compared (see [`Registry::match_terminal_tool`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerminalMatch<'a> {
    rank: u8,
    pub app: &'a ApplicationDefinition,
}

impl TerminalMatch<'_> {
    /// Whether this match takes precedence over `other` under the registry's usual order:
    /// higher specificity, then user-defined over built-in, then lower `sort_order`, then id.
    pub fn is_better_than(&self, other: &TerminalMatch<'_>) -> bool {
        precedence(&(self.rank, self.app), &(other.rank, other.app)) == Ordering::Less
    }
}

/// The registry's precedence between two candidate matches: `Less` when `a` wins.
/// Higher specificity first; ties: user-defined over built-in, lower `sort_order`, then id.
fn precedence(
    (rank_a, a): &(u8, &ApplicationDefinition),
    (rank_b, b): &(u8, &ApplicationDefinition),
) -> Ordering {
    rank_b
        .cmp(rank_a)
        .then_with(|| a.built_in.cmp(&b.built_in))
        .then_with(|| a.sort_order.cmp(&b.sort_order))
        .then_with(|| a.id.cmp(&b.id))
}

/// Whether `app` is a disabled built-in that arrived after `oldest_custom` (the creation time of
/// the oldest enabled user-defined application matching the same process) and that nobody has
/// changed since: a built-in added by an update, switched off as every new built-in is. See
/// [`Registry::match_process`]. A built-in seeded before the custom application existed, or one
/// the user switched off (or edited) themselves, is never a newcomer. Reset undoes such changes:
/// a built-in it leaves off reads as unchanged again, so it can be a newcomer once more.
fn is_newcomer(app: &ApplicationDefinition, oldest_custom: Option<&str>) -> bool {
    app.built_in
        && !app.enabled
        && app.updated_at == app.created_at
        && oldest_custom.is_some_and(|custom| app.created_at.as_str() > custom)
}

/// The window matchers of the compiled-in `terminal` built-in, parsed once. Used when a registry
/// has no `terminal` row (it always has one once seeded).
fn default_terminal_matchers() -> &'static [ProcessMatcher] {
    static MATCHERS: OnceLock<Vec<ProcessMatcher>> = OnceLock::new();
    MATCHERS.get_or_init(|| {
        default_applications()
            .into_iter()
            .find(|app| app.id == TERMINAL_APP_ID)
            .map(|app| app.matchers)
            .unwrap_or_default()
    })
}

/// The in-memory registry used by the tracker for every sample.
#[derive(Debug, Clone, Default)]
pub struct Registry {
    apps: Vec<ApplicationDefinition>,
}

impl Registry {
    pub fn new(apps: Vec<ApplicationDefinition>) -> Self {
        Self { apps }
    }

    pub fn apps(&self) -> &[ApplicationDefinition] {
        &self.apps
    }

    pub fn get(&self, id: &str) -> Option<&ApplicationDefinition> {
        self.apps.iter().find(|app| app.id == id)
    }

    /// Best match for the process that owns the foreground window. Precedence: `path_includes`
    /// matcher > exact exe > wildcard exe; ties → user-defined over built-in, then lower
    /// `sort_order`, then id. `host: "terminal"` matchers are ignored here.
    ///
    /// Each application is ranked by its most specific matching matcher (specificity:
    /// `path_includes` = 2, plus 1 for an exe pattern without `*`). If the winner is disabled the
    /// process is reported as [`MatchOutcome::Disabled`]: it never falls through to a weaker
    /// match. A built-in the user switched off keeps meaning "don't track this".
    ///
    /// One exception, for built-ins added by an update: such a built-in arrives switched off,
    /// often with a more specific matcher, and must not stop the time of a custom application
    /// the user already tracks for the same program. So a disabled built-in is left out of the
    /// ranking while it is a **newcomer** to this process: it was created after the oldest
    /// enabled user-defined application that also matches, and has never been changed since it
    /// was created (`updated_at == created_at`). The process then resolves as it did before the
    /// update. Once the user switches the built-in on, or on and off again, or edits it, it
    /// ranks normally, until a Reset leaves it off and unchanged again.
    pub fn match_process(&self, exe_name: &str, exe_path: &str) -> MatchOutcome<'_> {
        self.resolve(exe_name, exe_path, Scope::Window)
    }

    /// [`Registry::match_process`] over every matcher, `host: "terminal"` ones included. For the
    /// "add application" picker, so a command-line tool that already has an entry shows as listed.
    pub fn match_listed(&self, exe_name: &str, exe_path: &str) -> MatchOutcome<'_> {
        self.resolve(exe_name, exe_path, Scope::Any)
    }

    fn resolve(&self, exe_name: &str, exe_path: &str, scope: Scope) -> MatchOutcome<'_> {
        let process = NormalizedProcess::new(exe_name, exe_path);
        // Creation time of the oldest enabled user-defined application that accepts the process.
        // Timestamps are the store's fixed-width ISO-8601 UTC strings, so they compare as text.
        let oldest_custom = self
            .apps
            .iter()
            .filter(|app| app.enabled && !app.built_in)
            .filter(|app| matching::app_specificity(app, &process, scope).is_some())
            .map(|app| app.created_at.as_str())
            .min();
        let best = self
            .apps
            .iter()
            .filter(|app| !is_newcomer(app, oldest_custom))
            .filter_map(|app| {
                matching::app_specificity(app, &process, scope).map(|rank| (rank, app))
            })
            .min_by(precedence);
        match best {
            Some((_, app)) if app.enabled => MatchOutcome::Tracked(app),
            Some((_, app)) => MatchOutcome::Disabled(app),
            None => MatchOutcome::Unknown,
        }
    }

    /// Convenience for the tracker: `Some` only for [`MatchOutcome::Tracked`].
    pub fn tracked_app(&self, process: &ProcessInfo) -> Option<TrackedApp> {
        match self.match_process(&process.exe_name, &process.exe_path) {
            MatchOutcome::Tracked(app) => Some(tracked(app)),
            MatchOutcome::Disabled(_) | MatchOutcome::Unknown => None,
        }
    }

    // ---- terminal detection -------------------------------------------------------------------

    /// Whether any enabled application has a `host: "terminal"` matcher. When none does, terminal
    /// detection has nothing to find and reads nothing.
    pub fn tracks_terminal_tools(&self) -> bool {
        self.apps
            .iter()
            .any(|app| app.enabled && app.matchers.iter().any(ProcessMatcher::is_terminal_tool))
    }

    /// Whether the image file name `exe_name` could belong to an enabled terminal tool: some
    /// enabled `host: "terminal"` matcher accepts the name (its `path_includes` is not checked).
    /// Terminal detection reads a process's full path only when this is true.
    pub fn may_be_terminal_tool(&self, exe_name: &str) -> bool {
        let process = NormalizedProcess::new(exe_name, "");
        self.apps.iter().filter(|app| app.enabled).any(|app| {
            app.matchers
                .iter()
                .filter(|matcher| matcher.is_terminal_tool())
                .any(|matcher| matching::exe_matches(matcher, &process))
        })
    }

    /// The best **enabled** application whose `host: "terminal"` matchers accept this process,
    /// ranked like [`Registry::match_process`]. Window matchers are ignored, so the bundled
    /// `…\OpenAI.Codex_…\resources\codex.exe` is never credited to ChatGPT here. Disabled
    /// applications are skipped: when the tool is off, the terminal is matched as a window.
    pub fn match_terminal_tool(&self, exe_name: &str, exe_path: &str) -> Option<TerminalMatch<'_>> {
        let process = NormalizedProcess::new(exe_name, exe_path);
        self.apps
            .iter()
            .filter(|app| app.enabled)
            .filter_map(|app| {
                matching::app_specificity(app, &process, Scope::Terminal).map(|rank| (rank, app))
            })
            .min_by(precedence)
            .map(|(rank, app)| TerminalMatch { rank, app })
    }

    /// Whether this process is a terminal host: it matches a window matcher of the `terminal`
    /// built-in, **whether or not that application is enabled** (the compiled-in defaults when
    /// the registry has no such row). Terminal detection walks only terminal hosts, never IDEs.
    pub fn is_terminal_host(&self, exe_name: &str, exe_path: &str) -> bool {
        let process = NormalizedProcess::new(exe_name, exe_path);
        self.terminal_host_matchers()
            .any(|matcher| matching::specificity(matcher, &process).is_some())
    }

    /// Whether terminal detection walks on below a process named `exe_name` (the processes it
    /// started). It stops at a desktop app or an IDE: a name that a window matcher of any
    /// application other than the Terminal built-in accepts, enabled or not. The processes such
    /// an app starts are its own, like VS Code's bundled `claude.exe` or the Claude desktop
    /// app's helper, and never count as a tool run in the terminal. A path filter is not
    /// checked, so no path is read: a name that could be such an app is enough. Terminal hosts
    /// (shells and terminals, by name) are always walked.
    pub fn walks_below(&self, exe_name: &str) -> bool {
        let process = NormalizedProcess::new(exe_name, "");
        if self
            .terminal_host_matchers()
            .any(|matcher| matching::exe_matches(matcher, &process))
        {
            return true;
        }
        !self
            .apps
            .iter()
            .filter(|app| !(app.built_in && app.id == TERMINAL_APP_ID))
            .flat_map(|app| app.matchers.iter())
            .filter(|matcher| !matcher.is_terminal_tool())
            .any(|matcher| matching::exe_matches(matcher, &process))
    }

    /// The window matchers that make a process a terminal host: those of the `terminal`
    /// built-in row, or the compiled-in ones when the registry has no such row.
    fn terminal_host_matchers(&self) -> impl Iterator<Item = &ProcessMatcher> {
        let matchers = match self.get(TERMINAL_APP_ID) {
            Some(app) if app.built_in => app.matchers.as_slice(),
            _ => default_terminal_matchers(),
        };
        matchers
            .iter()
            .filter(|matcher| !matcher.is_terminal_tool())
    }
}

/// The id and display-name snapshot recorded for `app`.
pub fn tracked(app: &ApplicationDefinition) -> TrackedApp {
    TrackedApp {
        application_id: app.id.clone(),
        application_name: app.display_name.clone(),
    }
}

/// Parse the embedded defaults. Panics only if the compiled-in JSON is invalid, which the
/// registry unit tests rule out.
///
/// # Panics
/// If [`DEFAULT_APPLICATIONS_JSON`] does not parse as a [`DefaultApplicationsFile`].
pub fn default_applications() -> Vec<DefaultApplication> {
    match serde_json::from_str::<DefaultApplicationsFile>(DEFAULT_APPLICATIONS_JSON) {
        Ok(file) => file.applications,
        // Compile-time data, covered by the unit tests: unreachable in a tested build.
        Err(err) => panic!("embedded default-applications.json is invalid: {err}"),
    }
}

/// Does `matcher` accept this process image? Case-insensitive; `*` matches any run of characters.
///
/// The pattern is compared with the image **file name** only. When `path_includes` is set, the
/// full image path must also contain it. Comparison uses Unicode lowercasing on both sides.
pub fn matcher_matches(matcher: &ProcessMatcher, exe_name: &str, exe_path: &str) -> bool {
    let process = NormalizedProcess::new(exe_name, exe_path);
    matching::specificity(matcher, &process).is_some()
}

/// Validate a matcher with the same rules as `exePatternError` in `@studio-pulse/validation`.
///
/// `exe` (trimmed): 1–260 characters, ends with `.exe`, no `\`, `/` or `:`, at most 4 `*`, and
/// at least one non-`*` character before `.exe` (so `*.exe` is rejected). `path_includes`, when
/// present (trimmed): 1–260 characters. Lengths count UTF-16 units, like JavaScript's `length`.
///
/// # Errors
/// A message for people describing the first rule the matcher breaks.
pub fn validate_matcher(matcher: &ProcessMatcher) -> Result<(), String> {
    validation::validate_matcher(matcher)
}

/// Validate a `save_application` payload (display name 1–80 chars trimmed, 1–16 valid matchers,
/// id pattern `^[a-z0-9][a-z0-9-]{1,63}$` when present).
///
/// # Errors
/// A message for people describing the first problem; matcher errors are prefixed with the
/// matcher's 1-based position (`Executable 2: …`).
pub fn validate_input(input: &ApplicationInput) -> Result<(), String> {
    validation::validate_input(input)
}
