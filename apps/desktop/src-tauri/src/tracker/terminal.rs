//! Opt-in terminal detection (docs/ai-tools-plan.md, W8): credit a command-line tool such as
//! Claude Code while the terminal it runs in is in front.
//!
//! Off unless the user turns on "Detect AI coding tools in terminals" and enables at least one
//! application with a `host: "terminal"` matcher. Then, while a **terminal host** (an executable
//! of the built-in Terminal application, whether or not that application is enabled) owns the
//! foreground window, the tracker reads the running-process list (process ids, parent ids and
//! image file names, from one Toolhelp snapshot) and keeps only the processes started from that
//! terminal. It reads the creation time of the terminal and of each process started from it (to
//! rule out reused process ids). The full image path, and the program file's header (console or
//! windowed), are read only for a process whose file name could belong to an enabled tool. Names
//! and paths are used in memory and never logged or stored: only the matched application's id
//! and name are recorded, like any other application.
//!
//! The walk ([`find_terminal_tool`]) is a pure function over a process table and a
//! [`ProcessQueries`] implementation, so it is tested on fake tables. [`TerminalDetector`] wires
//! it to a [`SystemProbe`] and caches the result briefly.
//!
//! Rules:
//! - Breadth-first from the front process through its descendants, at most [`MAX_DEPTH`] levels
//!   and [`MAX_VISITED`] processes; a pid is visited once, so parent cycles end.
//! - PID reuse guard: a child is accepted only when it was created no earlier than its parent.
//!   A hop whose creation time cannot be read (exited, elevated, protected) ends that branch.
//! - The walk stops at a desktop app or an IDE started from the terminal (a name a window
//!   matcher other than the Terminal built-in's could accept, see
//!   [`Registry::walks_below`]): the processes it starts, like VS Code's bundled `claude.exe` or
//!   the Claude desktop app's helper, are its own.
//! - A process is credited only when it matches an enabled tool and its program file is not a
//!   windowed (GUI) program, so the Claude desktop app started from a shell is not Claude Code.
//! - Several matches: the best one wins, ranked like window matching.
//! - The front process itself is credited only when no window matcher knows it, it matches an
//!   enabled tool, its program file is a console program, **and** it owns a console window host
//!   (a `conhost.exe` or `OpenConsole.exe` child created after it). That is a console program
//!   started on its own, in its own console window, which is a terminal too. Nothing else is
//!   read until the first three hold: a windowed app with the same file name (or one whose file
//!   cannot be read) never triggers a snapshot, and the Claude desktop app's `Claude.exe` is
//!   known to a window matcher, so its file is not even opened.
//! - Anything else, including IDEs and their integrated terminals, is never walked.

use std::collections::{HashMap, HashSet, VecDeque};

use crate::platform::{ProcessEntry, ProcessInfo, SystemProbe};
use crate::registry::{self, MatchOutcome, Registry, TerminalMatch};

use super::TrackedApp;

/// Deepest descendant level examined (terminal → shell → nested shell → tool needs 3).
pub const MAX_DEPTH: usize = 8;
/// Most processes examined in one walk, the front process included.
pub const MAX_VISITED: usize = 512;
/// How long a detection result is reused for the same terminal process (pid and creation
/// time), so each terminal in front is walked at most once in this period.
pub const RESULT_TTL_MS: u64 = 3_000;
/// Most image paths (and most program-file kinds) kept in memory between walks.
const MAX_CACHED_PATHS: usize = 256;

/// Image names of the window host Windows starts for a console program.
const CONSOLE_HOSTS: [&str; 2] = ["conhost.exe", "OpenConsole.exe"];

/// Per-process queries the walk needs. Implementations open a process with limited query rights
/// only, and close it again, for each call; `is_console` reads a program file's headers only.
pub trait ProcessQueries {
    /// Creation time of `pid` (FILETIME ticks), or `None` when it cannot be opened.
    fn created(&mut self, pid: u32) -> Option<u64>;
    /// Full image path of `pid`, or `None` when it cannot be read or `pid` is no longer the
    /// process created at `created`.
    fn image_path(&mut self, pid: u32, created: u64) -> Option<String>;
    /// Whether the program file at `path` is a console program (`Some(false)`: a windowed
    /// program), or `None` when it cannot be read.
    fn is_console(&mut self, path: &str) -> Option<bool>;
}

/// The best enabled command-line tool for the process `front` (created at `front_created`),
/// given the process `table` from one snapshot. `None` when the front process is neither a
/// terminal host nor a console tool itself, or nothing matches. See the module rules.
pub fn find_terminal_tool<'r>(
    registry: &'r Registry,
    front: &ProcessInfo,
    front_created: u64,
    table: &[ProcessEntry],
    queries: &mut dyn ProcessQueries,
) -> Option<TerminalMatch<'r>> {
    if registry.is_terminal_host(&front.exe_name, &front.exe_path) {
        return walk_descendants(registry, front.pid, front_created, table, queries);
    }
    let own = console_tool_candidate(registry, front)?;
    let console = queries.is_console(&front.exe_path) == Some(true);
    (console && owns_console(front.pid, front_created, table, queries)).then_some(own)
}

/// The enabled tool the front process would be if it is a console program in its own window:
/// it matches a `host: "terminal"` matcher of an enabled application and no window matcher at
/// all (enabled or not), so a known GUI app is never examined.
fn console_tool_candidate<'r>(
    registry: &'r Registry,
    front: &ProcessInfo,
) -> Option<TerminalMatch<'r>> {
    let unknown_window = matches!(
        registry.match_process(&front.exe_name, &front.exe_path),
        MatchOutcome::Unknown
    );
    if !unknown_window {
        return None;
    }
    registry.match_terminal_tool(&front.exe_name, &front.exe_path)
}

/// Whether one of `pid`'s children is a console window host created after it.
fn owns_console(
    pid: u32,
    created: u64,
    table: &[ProcessEntry],
    queries: &mut dyn ProcessQueries,
) -> bool {
    table
        .iter()
        .filter(|entry| entry.parent_pid == pid && entry.pid != pid)
        .filter(|entry| {
            CONSOLE_HOSTS
                .iter()
                .any(|host| entry.exe_name.eq_ignore_ascii_case(host))
        })
        .any(|entry| {
            queries
                .created(entry.pid)
                .is_some_and(|child| child >= created)
        })
}

fn walk_descendants<'r>(
    registry: &'r Registry,
    root: u32,
    root_created: u64,
    table: &[ProcessEntry],
    queries: &mut dyn ProcessQueries,
) -> Option<TerminalMatch<'r>> {
    let mut children: HashMap<u32, Vec<&ProcessEntry>> = HashMap::new();
    for entry in table {
        if entry.pid != 0 && entry.pid != entry.parent_pid {
            children.entry(entry.parent_pid).or_default().push(entry);
        }
    }
    let mut visited: HashSet<u32> = HashSet::from([root]);
    let mut queue: VecDeque<(u32, u64, usize)> = VecDeque::from([(root, root_created, 0)]);
    let mut best: Option<TerminalMatch<'r>> = None;
    'walk: while let Some((pid, created, depth)) = queue.pop_front() {
        if depth >= MAX_DEPTH {
            continue;
        }
        let Some(kids) = children.get(&pid) else {
            continue;
        };
        for child in kids {
            if visited.len() >= MAX_VISITED {
                break 'walk;
            }
            if !visited.insert(child.pid) {
                continue;
            }
            // An unopenable hop ends this branch; an older "child" means its parent's pid was
            // reused by a newer process, so it is not a descendant at all.
            let Some(child_created) = queries.created(child.pid) else {
                continue;
            };
            if child_created < created {
                continue;
            }
            if registry.may_be_terminal_tool(&child.exe_name) {
                if let Some(found) = candidate_match(registry, child, child_created, queries) {
                    if best.is_none_or(|current| found.is_better_than(&current)) {
                        best = Some(found);
                    }
                }
            }
            // A desktop app or IDE started from the terminal: what it starts is its own.
            if registry.walks_below(&child.exe_name) {
                queue.push_back((child.pid, child_created, depth + 1));
            }
        }
    }
    best
}

/// The enabled tool a process started from the terminal is, if any: its full path matches a
/// `host: "terminal"` matcher, and its program file is not a windowed program. The file is
/// checked only after a match, so only a matching program's file is opened.
fn candidate_match<'r>(
    registry: &'r Registry,
    child: &ProcessEntry,
    created: u64,
    queries: &mut dyn ProcessQueries,
) -> Option<TerminalMatch<'r>> {
    let path = queries.image_path(child.pid, created)?;
    let found = registry.match_terminal_tool(&child.exe_name, &path)?;
    (queries.is_console(&path) != Some(false)).then_some(found)
}

/// A detection result for one terminal process, reused for [`RESULT_TTL_MS`].
#[derive(Debug, Clone)]
struct CachedResult {
    checked_mono: u64,
    application_id: Option<String>,
}

/// Runs [`find_terminal_tool`] for the tracker, at most once per [`RESULT_TTL_MS`] for each
/// terminal process (pid and creation time), so switching between two terminals does not walk
/// on every tick. Keeps the image paths it read keyed by (pid, creation time) and the kind of
/// each program file it checked keyed by path. Everything is in memory only.
#[derive(Debug, Default)]
pub struct TerminalDetector {
    results: HashMap<(u32, u64), CachedResult>,
    paths: HashMap<(u32, u64), Option<String>>,
    consoles: HashMap<String, Option<bool>>,
}

impl TerminalDetector {
    pub fn new() -> Self {
        Self::default()
    }

    /// Forget every cached result, path and program-file kind (the registry or the settings
    /// changed).
    pub fn clear(&mut self) {
        self.results.clear();
        self.paths.clear();
        self.consoles.clear();
    }

    /// The enabled command-line tool to credit while `front` is in front, or `None` to fall
    /// back to ordinary window matching. Reads nothing unless some enabled application has a
    /// `host: "terminal"` matcher and the front process is a terminal host, or is itself a
    /// candidate console tool whose program file is a console program (see the module rules).
    /// `mono` is the tracker's monotonic clock.
    pub fn detect(
        &mut self,
        registry: &Registry,
        front: &ProcessInfo,
        probe: &mut dyn SystemProbe,
        mono: u64,
    ) -> Option<TrackedApp> {
        if !registry.tracks_terminal_tools() {
            return None;
        }
        if !registry.is_terminal_host(&front.exe_name, &front.exe_path)
            && (console_tool_candidate(registry, front).is_none()
                || cached_is_console(&mut *probe, &mut self.consoles, &front.exe_path)
                    != Some(true))
        {
            return None;
        }
        let created = probe.process_created(front.pid)?;
        self.results
            .retain(|_, cached| mono.saturating_sub(cached.checked_mono) < RESULT_TTL_MS);
        if let Some(cached) = self.results.get(&(front.pid, created)) {
            return cached
                .application_id
                .as_deref()
                .and_then(|id| registry.get(id))
                .filter(|app| app.enabled)
                .map(registry::tracked);
        }
        let table = probe.process_table();
        let found = table.as_deref().and_then(|table| {
            let mut queries = ProbeQueries {
                probe: &mut *probe,
                paths: &mut self.paths,
                consoles: &mut self.consoles,
            };
            find_terminal_tool(registry, front, created, table, &mut queries)
        });
        if let Some(table) = &table {
            self.prune_paths(table);
        }
        self.results.insert(
            (front.pid, created),
            CachedResult {
                checked_mono: mono,
                application_id: found.map(|found| found.app.id.clone()),
            },
        );
        found.map(|found| registry::tracked(found.app))
    }

    /// Drop paths of processes that are no longer running, and everything when over the cap.
    fn prune_paths(&mut self, table: &[ProcessEntry]) {
        let running: HashSet<u32> = table.iter().map(|entry| entry.pid).collect();
        self.paths.retain(|(pid, _), _| running.contains(pid));
        if self.paths.len() > MAX_CACHED_PATHS {
            self.paths.clear();
        }
        if self.consoles.len() > MAX_CACHED_PATHS {
            self.consoles.clear();
        }
    }
}

/// [`SystemProbe::image_is_console`] for `path`, cached by path (a program file's kind does not
/// change while it runs).
fn cached_is_console(
    probe: &mut dyn SystemProbe,
    consoles: &mut HashMap<String, Option<bool>>,
    path: &str,
) -> Option<bool> {
    if let Some(kind) = consoles.get(path) {
        return *kind;
    }
    let kind = probe.image_is_console(path);
    consoles.insert(path.to_owned(), kind);
    kind
}

/// [`ProcessQueries`] over a [`SystemProbe`], with image paths cached by (pid, creation time)
/// and program-file kinds by path.
struct ProbeQueries<'a> {
    probe: &'a mut dyn SystemProbe,
    paths: &'a mut HashMap<(u32, u64), Option<String>>,
    consoles: &'a mut HashMap<String, Option<bool>>,
}

impl ProcessQueries for ProbeQueries<'_> {
    fn created(&mut self, pid: u32) -> Option<u64> {
        self.probe.process_created(pid)
    }

    fn image_path(&mut self, pid: u32, created: u64) -> Option<String> {
        if let Some(path) = self.paths.get(&(pid, created)) {
            return path.clone();
        }
        let path = self.probe.process_image_path(pid, created);
        self.paths.insert((pid, created), path.clone());
        path
    }

    fn is_console(&mut self, path: &str) -> Option<bool> {
        cached_is_console(&mut *self.probe, self.consoles, path)
    }
}

#[cfg(test)]
mod tests;
