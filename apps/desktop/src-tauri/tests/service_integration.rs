//! Tracker service integration: the real engine + the real SQLite store, driven by a fake
//! platform probe and a manual clock. No threads, no Tauri, no Win32, so it runs on any OS.
//!
//! Covers restart without duplicates, crash recovery, pause, timed pause, sleep gaps,
//! onboarding consent, disabling, history deletion, the offline outbox and opt-in terminal
//! detection.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, RwLock};

use studio_pulse_lib::platform::{exe_name_from_path, ProcessEntry, ProcessInfo, SystemProbe};
use studio_pulse_lib::registry::Registry;
use studio_pulse_lib::settings::Settings;
use studio_pulse_lib::store::{Store, TrackingEventRecord};
use studio_pulse_lib::tracker::service::{
    Clock, TrackerCommand, TrackerCore, TrackerDeps, TrackerObserver, TrackerState, TrackerStatus,
};
use studio_pulse_lib::tracker::{EndReason, IntervalKind, SessionState};

/// 2026-10-13T09:00:00Z
const BASE_WALL: i64 = 1_791_882_000_000;
const DEVICE: &str = "device-under-test";
/// Process id the tracker is told is its own.
const OWN_PID: u32 = 77;

#[derive(Clone)]
struct World {
    inner: Arc<Mutex<WorldState>>,
}

struct WorldState {
    wall: i64,
    mono: u64,
    foreground: Option<ProcessInfo>,
    last_input_wall: i64,
    session: SessionState,
    /// Running processes for terminal detection: (pid, parent pid, image path, creation time).
    processes: Vec<(u32, u32, String, u64)>,
    snapshots: usize,
}

impl World {
    fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(WorldState {
                wall: BASE_WALL,
                mono: 0,
                foreground: None,
                last_input_wall: BASE_WALL,
                session: SessionState::Active,
                processes: Vec::new(),
                snapshots: 0,
            })),
        }
    }

    fn focus(&self, exe: &str) {
        let mut s = self.inner.lock().unwrap();
        s.foreground = Some(ProcessInfo {
            pid: 4242,
            exe_name: exe.to_string(),
            exe_path: format!(r"C:\Program Files\Test\{exe}"),
        });
        s.last_input_wall = s.wall;
    }

    /// Bring one of Studio Pulse's own windows to the front.
    fn focus_studio_pulse(&self) {
        let mut s = self.inner.lock().unwrap();
        s.foreground = Some(ProcessInfo {
            pid: OWN_PID,
            exe_name: "studio-pulse.exe".to_string(),
            exe_path: r"C:\Program Files\Studio Pulse\studio-pulse.exe".to_string(),
        });
        s.last_input_wall = s.wall;
    }

    /// Bring the running process `pid` (see [`World::spawn`]) to the front.
    fn focus_process(&self, pid: u32) {
        let mut s = self.inner.lock().unwrap();
        let path = s
            .processes
            .iter()
            .find(|p| p.0 == pid)
            .map(|p| p.2.clone())
            .unwrap();
        s.foreground = Some(ProcessInfo {
            pid,
            exe_name: exe_name_from_path(&path).to_string(),
            exe_path: path,
        });
        s.last_input_wall = s.wall;
    }

    fn spawn(&self, pid: u32, parent: u32, path: &str, created: u64) {
        let mut s = self.inner.lock().unwrap();
        s.processes.push((pid, parent, path.to_string(), created));
    }

    fn exit(&self, pid: u32) {
        self.inner.lock().unwrap().processes.retain(|p| p.0 != pid);
    }

    fn snapshots(&self) -> usize {
        self.inner.lock().unwrap().snapshots
    }

    fn focus_nothing(&self) {
        self.inner.lock().unwrap().foreground = None;
    }

    /// Advance both clocks by one second; `active` means the user touched the input.
    fn second(&self, active: bool) {
        let mut s = self.inner.lock().unwrap();
        s.wall += 1_000;
        s.mono += 1_000;
        if active {
            s.last_input_wall = s.wall;
        }
    }

    /// System sleep: the wall clock jumps, the monotonic clock barely moves.
    fn sleep(&self, ms: i64) {
        let mut s = self.inner.lock().unwrap();
        s.wall += ms;
        s.mono += 500;
        s.last_input_wall = s.wall;
    }

    fn wall(&self) -> i64 {
        self.inner.lock().unwrap().wall
    }
}

impl SystemProbe for World {
    fn foreground_process(&mut self) -> Option<ProcessInfo> {
        self.inner.lock().unwrap().foreground.clone()
    }

    fn idle_ms(&mut self) -> Option<u64> {
        let s = self.inner.lock().unwrap();
        Some(u64::try_from(s.wall - s.last_input_wall).unwrap_or(0))
    }

    fn session_state(&mut self) -> SessionState {
        self.inner.lock().unwrap().session
    }

    fn process_table(&mut self) -> Option<Vec<ProcessEntry>> {
        let mut s = self.inner.lock().unwrap();
        s.snapshots += 1;
        Some(
            s.processes
                .iter()
                .map(|(pid, parent, path, _)| ProcessEntry {
                    pid: *pid,
                    parent_pid: *parent,
                    exe_name: exe_name_from_path(path).to_string(),
                })
                .collect(),
        )
    }

    fn process_created(&mut self, pid: u32) -> Option<u64> {
        let s = self.inner.lock().unwrap();
        s.processes.iter().find(|p| p.0 == pid).map(|p| p.3)
    }

    fn process_image_path(&mut self, pid: u32, created: u64) -> Option<String> {
        let s = self.inner.lock().unwrap();
        s.processes
            .iter()
            .find(|p| p.0 == pid && p.3 == created)
            .map(|p| p.2.clone())
    }
}

impl Clock for World {
    fn wall_ms(&self) -> i64 {
        self.inner.lock().unwrap().wall
    }

    fn mono_ms(&self) -> u64 {
        self.inner.lock().unwrap().mono
    }
}

#[derive(Clone, Default)]
struct Counter {
    statuses: Arc<Mutex<Vec<TrackerStatus>>>,
    events_changed: Arc<AtomicUsize>,
    auto_resumed: Arc<AtomicUsize>,
}

impl TrackerObserver for Counter {
    fn status_changed(&self, status: &TrackerStatus) {
        self.statuses.lock().unwrap().push(status.clone());
    }

    fn events_changed(&self) {
        self.events_changed.fetch_add(1, Ordering::SeqCst);
    }

    fn auto_resumed(&self) {
        self.auto_resumed.fetch_add(1, Ordering::SeqCst);
    }
}

fn onboarded_settings() -> Settings {
    let mut settings = Settings::default();
    settings.onboarding.completed = true;
    settings.tracking.checkpoint_seconds = 15;
    settings.tracking.minimum_interval_seconds = 2;
    settings.tracking.idle_timeout_minutes = 5;
    settings
}

struct Harness {
    world: World,
    store: Arc<Store>,
    settings: Arc<RwLock<Settings>>,
    registry: Arc<RwLock<Registry>>,
    observer: Counter,
    core: TrackerCore,
}

fn registry_from(store: &Store) -> Registry {
    Registry::new(store.list_applications().unwrap())
}

fn harness_with(store: Arc<Store>, world: World, settings: Settings) -> Harness {
    store.seed_default_applications().unwrap();
    let settings = Arc::new(RwLock::new(settings));
    let registry = Arc::new(RwLock::new(registry_from(&store)));
    let observer = Counter::default();
    let core = TrackerCore::new(TrackerDeps {
        store: Arc::clone(&store),
        probe: Box::new(world.clone()),
        clock: Box::new(world.clone()),
        registry: Arc::clone(&registry),
        settings: Arc::clone(&settings),
        device_id: DEVICE.to_string(),
        own_pid: OWN_PID,
        observer: Box::new(observer.clone()),
    })
    .unwrap();
    Harness {
        world,
        store,
        settings,
        registry,
        observer,
        core,
    }
}

fn harness() -> Harness {
    harness_with(
        Arc::new(Store::open_in_memory().unwrap()),
        World::new(),
        onboarded_settings(),
    )
}

impl Harness {
    fn run_seconds(&mut self, seconds: u32, active: bool) {
        for _ in 0..seconds {
            self.world.second(active);
            self.core.tick();
        }
    }

    fn rows(&self) -> Vec<TrackingEventRecord> {
        self.store.list_all_events().unwrap()
    }

    /// Handle a command synchronously and return its reply. (`Shutdown` makes `handle` return
    /// false, which is expected.)
    fn send<T>(&mut self, build: impl FnOnce(mpsc::Sender<T>) -> TrackerCommand) -> T {
        let (tx, rx) = mpsc::channel();
        self.core.handle(build(tx));
        rx.try_recv().expect("tracker replied")
    }

    fn update_settings(&mut self, change: impl FnOnce(&mut Settings)) {
        change(&mut self.settings.write().unwrap());
        self.send(|reply| TrackerCommand::SettingsChanged { reply });
    }
}

fn assert_no_overlaps(rows: &[TrackingEventRecord]) {
    let mut sorted: Vec<_> = rows.iter().collect();
    sorted.sort_by_key(|r| r.started_at_ms);
    for pair in sorted.windows(2) {
        assert!(
            pair[0].ended_at_ms <= pair[1].started_at_ms,
            "overlap between {} and {}",
            pair[0].id,
            pair[1].id
        );
    }
}

fn reason(row: &TrackingEventRecord) -> Option<EndReason> {
    row.end_reason
}

#[test]
fn records_the_foreground_app_and_checkpoints_the_open_interval() {
    let mut h = harness();
    h.world.focus("Photoshop.exe");
    h.run_seconds(20, true);

    let status = h.core.status();
    assert_eq!(status.state, TrackerState::Tracking);
    let current = status.current.expect("current interval");
    assert_eq!(current.application_id, "adobe-photoshop");

    let rows = h.rows();
    assert_eq!(rows.len(), 1, "one interval row, updated in place");
    assert_eq!(rows[0].state, "open");
    assert!(rows[0].ended_at_ms > rows[0].started_at_ms);
    assert!(h.observer.events_changed.load(Ordering::SeqCst) >= 1);
}

#[test]
fn switching_apps_closes_the_previous_interval() {
    let mut h = harness();
    h.world.focus("Photoshop.exe");
    h.run_seconds(10, true);
    h.world.focus("blender.exe");
    h.run_seconds(10, true);
    h.send(|reply| TrackerCommand::Shutdown { reply });

    let rows = h.rows();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].application_id, "adobe-photoshop");
    assert_eq!(reason(&rows[0]), Some(EndReason::AppSwitch));
    assert_eq!(rows[1].application_id, "blender");
    assert_eq!(reason(&rows[1]), Some(EndReason::Shutdown));
    assert_eq!(rows[0].ended_at_ms, rows[1].started_at_ms);
    assert_no_overlaps(&rows);
}

#[test]
fn paused_tracking_records_nothing_until_resumed() {
    let mut h = harness();
    h.world.focus("AfterFX.exe");
    h.run_seconds(10, true);
    h.send(|reply| TrackerCommand::Pause {
        until_ms: None,
        reply,
    });
    assert_eq!(h.core.status().state, TrackerState::Paused);
    let paused_at = h.world.wall();
    h.run_seconds(120, true);
    assert_eq!(h.rows().len(), 1, "no interval while paused");
    assert_eq!(reason(&h.rows()[0]), Some(EndReason::Paused));
    assert!(h.rows()[0].ended_at_ms <= paused_at);

    h.send(|reply| TrackerCommand::Resume { reply });
    h.run_seconds(20, true);
    let rows = h.rows();
    assert_eq!(rows.len(), 2);
    assert!(
        rows[1].started_at_ms >= paused_at + 120_000,
        "paused span never credited"
    );
    assert_no_overlaps(&rows);
}

#[test]
fn timed_pause_resumes_by_itself() {
    let mut h = harness();
    h.world.focus("AfterFX.exe");
    h.run_seconds(5, true);
    let until = h.world.wall() + 60_000;
    h.send(|reply| TrackerCommand::Pause {
        until_ms: Some(until),
        reply,
    });
    assert!(h.core.status().paused_until.is_some());
    h.run_seconds(59, true);
    assert_eq!(h.core.status().state, TrackerState::Paused);
    h.run_seconds(3, true);
    assert_eq!(h.core.status().state, TrackerState::Tracking);
    assert_eq!(h.observer.auto_resumed.load(Ordering::SeqCst), 1);
}

#[test]
fn nothing_is_recorded_before_onboarding_consent() {
    let mut settings = onboarded_settings();
    settings.onboarding.completed = false;
    let mut h = harness_with(
        Arc::new(Store::open_in_memory().unwrap()),
        World::new(),
        settings,
    );
    h.world.focus("Figma.exe");
    h.run_seconds(60, true);
    assert_eq!(h.core.status().state, TrackerState::NotStarted);
    assert!(h.rows().is_empty());

    h.update_settings(|s| s.onboarding.completed = true);
    h.run_seconds(20, true);
    assert_eq!(h.core.status().state, TrackerState::Tracking);
    assert_eq!(h.rows().len(), 1);
}

#[test]
fn disabling_tracking_closes_the_interval_and_stops_recording() {
    let mut h = harness();
    h.world.focus("Figma.exe");
    h.run_seconds(10, true);
    h.update_settings(|s| s.tracking.enabled = false);
    assert_eq!(h.core.status().state, TrackerState::Disabled);
    h.run_seconds(30, true);
    let rows = h.rows();
    assert_eq!(rows.len(), 1);
    assert_eq!(reason(&rows[0]), Some(EndReason::Disabled));
}

#[test]
fn sleep_is_never_credited() {
    let mut h = harness();
    h.world.focus("Resolve.exe");
    h.run_seconds(30, true);
    let before_sleep = h.world.wall();
    h.world.sleep(10 * 60 * 1000);
    h.core.tick();
    h.run_seconds(30, true);
    h.send(|reply| TrackerCommand::Shutdown { reply });

    let rows = h.rows();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].ended_at_ms, before_sleep);
    assert_eq!(reason(&rows[0]), Some(EndReason::TimeGap));
    let credited: i64 = rows.iter().map(|r| r.ended_at_ms - r.started_at_ms).sum();
    assert!(
        credited <= 61_000,
        "credited {credited} ms across a 10-minute sleep"
    );
    assert_no_overlaps(&rows);
}

#[test]
fn disabling_an_application_mid_session_closes_its_interval() {
    let mut h = harness();
    h.world.focus("Photoshop.exe");
    h.run_seconds(10, true);
    let mut apps = h.store.list_applications().unwrap();
    let photoshop = apps.iter_mut().find(|a| a.id == "adobe-photoshop").unwrap();
    photoshop.enabled = false;
    *h.registry.write().unwrap() = Registry::new(apps);
    h.core.handle(TrackerCommand::RegistryChanged);
    h.run_seconds(10, true);
    let rows = h.rows();
    assert_eq!(rows.len(), 1);
    assert_eq!(reason(&rows[0]), Some(EndReason::Untracked));
    assert_eq!(h.core.status().state, TrackerState::Untracked);
}

#[test]
fn crash_and_restart_do_not_duplicate_intervals() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("studio-pulse.sqlite3");
    let world = World::new();

    // Session 1: track for 40 s, then "crash" (drop without shutdown).
    {
        let store = Arc::new(Store::open(&path).unwrap());
        let mut h = harness_with(store, world.clone(), onboarded_settings());
        h.world.focus("blender.exe");
        h.run_seconds(40, true);
        assert_eq!(h.rows().len(), 1);
        assert_eq!(h.rows()[0].state, "open");
    }

    // Session 2: recover, then keep tracking the same app.
    let store = Arc::new(Store::open(&path).unwrap());
    let report = store.recover_open_intervals(2_000).unwrap();
    assert_eq!(report.closed, 1);
    let recovered = store.list_all_events().unwrap();
    assert_eq!(recovered.len(), 1);
    assert_eq!(reason(&recovered[0]), Some(EndReason::Recovered));
    let recovered_end = recovered[0].ended_at_ms;
    assert!(
        recovered_end <= world.wall(),
        "never past the last observation"
    );

    let mut h = harness_with(store, world, onboarded_settings());
    h.run_seconds(30, true);
    h.send(|reply| TrackerCommand::Shutdown { reply });
    let rows = h.rows();
    assert_eq!(
        rows.len(),
        2,
        "the recovered interval plus one new interval"
    );
    assert!(rows[1].started_at_ms >= recovered_end);
    assert_ne!(rows[0].id, rows[1].id);
    assert_no_overlaps(&rows);
}

#[test]
fn deleting_all_history_does_not_resurrect_the_open_interval() {
    let mut h = harness();
    h.world.focus("Figma.exe");
    h.run_seconds(40, true);
    let deleted = h.send(|reply| TrackerCommand::DeleteHistory {
        before_ms: None,
        reply,
    });
    assert_eq!(deleted, Ok(1));
    assert!(h.rows().is_empty());
    h.run_seconds(20, true);
    let rows = h.rows();
    assert_eq!(rows.len(), 1);
    assert!(
        rows[0].started_at_ms >= h.world.wall() - 21_000,
        "a fresh interval, not the deleted one"
    );
}

#[test]
fn closed_intervals_wait_in_the_offline_outbox() {
    let mut h = harness();
    h.world.focus("Photoshop.exe");
    h.run_seconds(10, true);
    h.world.focus("blender.exe");
    h.run_seconds(10, true);
    h.world.focus_nothing();
    h.run_seconds(5, true);
    let rows = h.rows();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|r| r.sync_status == "pending"));
    let summary = h.store.data_summary().unwrap();
    assert_eq!(summary.pending_sync_count, 2);
    assert_eq!(h.core.status().state, TrackerState::Untracked);
}

#[test]
fn idle_time_is_split_from_active_time() {
    let mut h = harness();
    h.world.focus("Photoshop.exe");
    h.run_seconds(10 * 60, true); // 10 min active
    h.run_seconds(8 * 60, false); // 8 min without input
    assert_eq!(h.core.status().state, TrackerState::Idle);
    h.run_seconds(2 * 60, true); // back to work
    h.send(|reply| TrackerCommand::Shutdown { reply });

    let rows = h.rows();
    let active: i64 = rows
        .iter()
        .map(|r| (r.active_seconds * 1000.0).round() as i64)
        .sum();
    let idle: i64 = rows
        .iter()
        .map(|r| (r.idle_seconds * 1000.0).round() as i64)
        .sum();
    let foreground: i64 = rows.iter().map(|r| r.ended_at_ms - r.started_at_ms).sum();
    // The interval opens on the first tick, one second after focus.
    assert!(
        (foreground - (20 * 60 - 1) * 1000).abs() <= 1_000,
        "foreground {foreground} ms"
    );
    assert!(
        (idle - 8 * 60 * 1000).abs() <= 1_000,
        "idle {idle} ms ≈ 8 min of no input"
    );
    assert_eq!(active + idle, foreground);
    assert_no_overlaps(&rows);
}

// ---- review fixes: persisted pauses, storage failures and the retry buffer ----------------

/// Make every write to `tracking_events` fail (as if the disk were full) while `on` is true.
/// Uses triggers on a second connection, so the real store and tracker run their real retry
/// paths.
fn simulate_storage_failure(path: &std::path::Path, on: bool) {
    let conn = rusqlite::Connection::open(path).unwrap();
    conn.busy_timeout(std::time::Duration::from_secs(5))
        .unwrap();
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS test_fail (on_flag INTEGER NOT NULL);
         CREATE TRIGGER IF NOT EXISTS test_fail_insert BEFORE INSERT ON tracking_events
             WHEN (SELECT COUNT(*) FROM test_fail WHERE on_flag = 1) > 0
             BEGIN SELECT RAISE(ABORT, 'simulated storage failure'); END;
         CREATE TRIGGER IF NOT EXISTS test_fail_update BEFORE UPDATE ON tracking_events
             WHEN (SELECT COUNT(*) FROM test_fail WHERE on_flag = 1) > 0
             BEGIN SELECT RAISE(ABORT, 'simulated storage failure'); END;
         CREATE TRIGGER IF NOT EXISTS test_fail_delete BEFORE DELETE ON tracking_events
             WHEN (SELECT COUNT(*) FROM test_fail WHERE on_flag = 1) > 0
             BEGIN SELECT RAISE(ABORT, 'simulated storage failure'); END;
         DELETE FROM test_fail;",
    )
    .unwrap();
    if on {
        conn.execute("INSERT INTO test_fail (on_flag) VALUES (1)", [])
            .unwrap();
    }
}

fn file_harness(dir: &tempfile::TempDir, world: World) -> Harness {
    let store = Arc::new(Store::open(&dir.path().join("studio-pulse.sqlite3")).unwrap());
    harness_with(store, world, onboarded_settings())
}

fn open_rows(rows: &[TrackingEventRecord]) -> usize {
    rows.iter().filter(|r| r.state == "open").count()
}

#[test]
fn pause_until_resumed_survives_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let world = World::new();
    {
        let mut h = file_harness(&dir, world.clone());
        h.world.focus("Photoshop.exe");
        h.run_seconds(10, true);
        h.send(|reply| TrackerCommand::Pause {
            until_ms: None,
            reply,
        });
        h.send(|reply| TrackerCommand::Shutdown { reply });
    }
    // Restart (e.g. Windows Update reboot with launch at login): still paused.
    let mut h = file_harness(&dir, world);
    assert_eq!(h.core.status().state, TrackerState::Paused);
    h.run_seconds(60, true);
    assert_eq!(h.rows().len(), 1, "nothing recorded after the restart");

    h.send(|reply| TrackerCommand::Resume { reply });
    h.run_seconds(10, true);
    assert_eq!(h.core.status().state, TrackerState::Tracking);
    assert_eq!(h.rows().len(), 2);
    assert_eq!(
        h.store.load_pause().unwrap(),
        None,
        "resume clears the stored pause"
    );
}

#[test]
fn a_timed_pause_survives_a_restart_and_still_expires() {
    let dir = tempfile::tempdir().unwrap();
    let world = World::new();
    let until;
    {
        let mut h = file_harness(&dir, world.clone());
        h.world.focus("blender.exe");
        h.run_seconds(5, true);
        until = h.world.wall() + 60_000;
        h.send(|reply| TrackerCommand::Pause {
            until_ms: Some(until),
            reply,
        });
        h.send(|reply| TrackerCommand::Shutdown { reply });
    }
    let mut h = file_harness(&dir, world);
    let status = h.core.status();
    assert_eq!(status.state, TrackerState::Paused);
    assert!(status.paused_until.is_some());
    h.run_seconds(50, true);
    assert_eq!(h.core.status().state, TrackerState::Paused);
    h.run_seconds(15, true);
    assert_eq!(h.core.status().state, TrackerState::Tracking);
    assert_eq!(h.store.load_pause().unwrap(), None);
}

#[test]
fn an_expired_pause_does_not_block_tracking_after_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let world = World::new();
    {
        let h = file_harness(&dir, world.clone());
        h.store
            .save_pause(Some(studio_pulse_lib::store::PauseRecord::Until(
                world.wall() - 1,
            )))
            .unwrap();
    }
    let mut h = file_harness(&dir, world);
    h.world.focus("Figma.exe");
    h.run_seconds(5, true);
    assert_eq!(h.core.status().state, TrackerState::Tracking);
}

#[test]
fn a_discarded_interval_is_never_resurrected_by_the_retry_buffer() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("studio-pulse.sqlite3");
    let mut h = file_harness(&dir, World::new());
    h.world.focus("Photoshop.exe");
    // Interval A opens at +1 s; the last input is at +2 s, so A is later cut back to 1 s.
    h.run_seconds(2, true);
    simulate_storage_failure(&path, true);
    // Five minutes without input while every write fails: A is cut back to under the minimum
    // length at the last input and discarded; an idle interval B starts there.
    h.run_seconds(305, false);
    assert_eq!(h.core.status().state, TrackerState::Idle);
    simulate_storage_failure(&path, false);
    h.run_seconds(3, false); // storage recovers; buffers flush
    h.run_seconds(20, true); // the user is back
    h.world.focus_nothing();
    h.run_seconds(3, true);
    h.send(|reply| TrackerCommand::Shutdown { reply });

    let rows = h.rows();
    assert_eq!(open_rows(&rows), 0, "no stray open row: {rows:#?}");
    assert_no_overlaps(&rows);
    let active: f64 = rows.iter().map(|r| r.active_seconds).sum();
    let idle: f64 = rows.iter().map(|r| r.idle_seconds).sum();
    assert!(idle >= 300.0, "idle {idle} s recorded as idle");
    assert!(
        active <= 25.0,
        "idle time must not become active ({active} s)"
    );
}

#[test]
fn deleting_old_history_keeps_recent_writes_that_were_waiting_to_be_retried() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("studio-pulse.sqlite3");
    let mut h = file_harness(&dir, World::new());
    h.world.focus("Photoshop.exe");
    h.run_seconds(30, true);
    simulate_storage_failure(&path, true);
    h.world.focus("blender.exe"); // Photoshop closes; the close is buffered
    h.run_seconds(5, true);
    simulate_storage_failure(&path, false);
    let cutoff = h.world.wall() - 30 * 24 * 60 * 60 * 1000;
    let deleted = h.send(|reply| TrackerCommand::DeleteHistory {
        before_ms: Some(cutoff),
        reply,
    });
    assert_eq!(deleted, Ok(0));
    h.run_seconds(30, true);
    h.send(|reply| TrackerCommand::Shutdown { reply });

    let rows = h.rows();
    assert_eq!(open_rows(&rows), 0, "{rows:#?}");
    let photoshop = rows
        .iter()
        .find(|r| r.application_id == "adobe-photoshop")
        .expect("Photoshop interval kept");
    assert_eq!(reason(photoshop), Some(EndReason::AppSwitch));
    assert!(rows.iter().any(|r| r.application_id == "blender"));
    assert_no_overlaps(&rows);
}

// ---- opt-in terminal detection ------------------------------------------------------------------

const WINDOWS_TERMINAL: &str = r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1.23.12811.0_x64__8wekyb3d8bbwe\WindowsTerminal.exe";
const CLAUDE_CODE_CLI: &str = r"C:\Users\dell\.local\bin\claude.exe";

/// Enable exactly `ids` and hand the tracker the new registry.
fn enable_only(h: &mut Harness, ids: &[&str]) {
    let ids: Vec<String> = ids.iter().map(|id| (*id).to_string()).collect();
    h.store.set_enabled_applications(&ids).unwrap();
    *h.registry.write().unwrap() = registry_from(&h.store);
    h.core.handle(TrackerCommand::RegistryChanged);
}

/// Windows Terminal (100) in front, with a PowerShell tab (200).
fn terminal_in_front(h: &Harness) {
    h.world.spawn(100, 4, WINDOWS_TERMINAL, 10);
    h.world
        .spawn(200, 100, r"C:\Program Files\PowerShell\7\pwsh.exe", 11);
    h.world.focus_process(100);
}

fn ids(rows: &[TrackingEventRecord]) -> Vec<(&str, &str)> {
    rows.iter()
        .map(|r| (r.application_id.as_str(), r.application_name.as_str()))
        .collect()
}

#[test]
fn terminal_detection_is_off_by_default_and_the_terminal_is_tracked_as_a_window() {
    let mut h = harness();
    assert!(!h.settings.read().unwrap().tracking.detect_terminal_tools);
    enable_only(&mut h, &["terminal", "claude-code"]);
    terminal_in_front(&h);
    h.world.spawn(300, 200, CLAUDE_CODE_CLI, 12);
    h.run_seconds(10, true);
    assert_eq!(ids(&h.rows()), [("terminal", "Terminal")]);
    assert_eq!(
        h.world.snapshots(),
        0,
        "the process list is never read while off"
    );
}

#[test]
fn with_detection_on_a_cli_in_the_front_terminal_is_credited() {
    let mut h = harness();
    enable_only(&mut h, &["terminal", "claude-code"]);
    h.update_settings(|s| s.tracking.detect_terminal_tools = true);
    terminal_in_front(&h);

    // No tool running yet: the terminal itself.
    h.run_seconds(6, true);
    // Claude Code starts in the tab: credited within the reuse window.
    h.world.spawn(300, 200, CLAUDE_CODE_CLI, 12);
    h.run_seconds(10, true);
    // It exits: back to the terminal.
    h.world.exit(300);
    h.run_seconds(10, true);
    h.send(|reply| TrackerCommand::Shutdown { reply });

    let rows = h.rows();
    assert_eq!(
        ids(&rows),
        [
            ("terminal", "Terminal"),
            ("claude-code", "Claude Code"),
            ("terminal", "Terminal")
        ]
    );
    assert_eq!(reason(&rows[0]), Some(EndReason::AppSwitch));
    assert_no_overlaps(&rows);
    // At most one snapshot per reuse window (3 s) while the same terminal is in front.
    assert!(
        h.world.snapshots() <= 10,
        "{} snapshots",
        h.world.snapshots()
    );
}

#[test]
fn a_cli_is_credited_even_with_the_terminal_app_off_and_nothing_else_is() {
    let mut h = harness();
    enable_only(&mut h, &["claude-code"]);
    h.update_settings(|s| s.tracking.detect_terminal_tools = true);
    terminal_in_front(&h);
    h.world.spawn(300, 200, CLAUDE_CODE_CLI, 12);
    h.run_seconds(10, true);
    h.world.exit(300);
    h.run_seconds(10, true);
    let rows = h.rows();
    assert_eq!(ids(&rows), [("claude-code", "Claude Code")]);
    assert_eq!(reason(&rows[0]), Some(EndReason::Untracked));
    assert_eq!(h.core.status().state, TrackerState::Untracked);
}

#[test]
fn switching_detection_off_or_the_tool_off_takes_effect_at_once() {
    let mut h = harness();
    enable_only(&mut h, &["terminal", "claude-code"]);
    h.update_settings(|s| s.tracking.detect_terminal_tools = true);
    terminal_in_front(&h);
    h.world.spawn(300, 200, CLAUDE_CODE_CLI, 12);
    h.run_seconds(5, true);
    h.update_settings(|s| s.tracking.detect_terminal_tools = false);
    h.run_seconds(5, true);
    h.update_settings(|s| s.tracking.detect_terminal_tools = true);
    h.run_seconds(5, true);
    enable_only(&mut h, &["terminal"]);
    h.run_seconds(5, true);
    h.send(|reply| TrackerCommand::Shutdown { reply });
    let rows = h.rows();
    let apps: Vec<&str> = rows.iter().map(|r| r.application_id.as_str()).collect();
    assert_eq!(apps, ["claude-code", "terminal", "claude-code", "terminal"]);
    assert_no_overlaps(&rows);
}

// --- Studio Pulse's own window in front ---------------------------------------------------

#[test]
fn looking_at_studio_pulse_names_the_last_tracked_app_and_records_nothing() {
    let mut h = harness();
    h.world.focus("Photoshop.exe");
    h.run_seconds(10, true);
    assert!(!h.core.status().own_window_in_front);
    assert_eq!(h.core.status().last_tracked, None, "Photoshop is current");

    h.world.focus_studio_pulse();
    h.run_seconds(30, true);

    let status = h.core.status();
    assert_eq!(status.state, TrackerState::Untracked);
    assert_eq!(status.current, None);
    assert!(status.own_window_in_front);
    let last = status.last_tracked.expect("the app used before");
    assert_eq!(last.application_id, "adobe-photoshop");
    assert_eq!(last.application_name, "Adobe Photoshop");

    // The interval ended when Studio Pulse came to the front, and the status says the same.
    let rows = h.rows();
    assert_eq!(rows.len(), 1);
    assert_eq!(reason(&rows[0]), Some(EndReason::Untracked));
    assert_eq!(rows[0].state, "closed");
    assert!(rows[0].ended_at_ms <= h.world.wall() - 29_000);
    assert_eq!(last.started_at, rows[0].started_at);
    assert_eq!(last.ended_at, rows[0].ended_at);

    // Back to work: the live session takes over again.
    h.world.focus("Photoshop.exe");
    h.run_seconds(3, true);
    let status = h.core.status();
    assert_eq!(status.state, TrackerState::Tracking);
    assert!(!status.own_window_in_front);
    assert_eq!(status.last_tracked, None);
}

#[test]
fn the_shell_is_told_once_when_studio_pulse_comes_to_the_front() {
    let mut h = harness();
    h.world.focus("Photoshop.exe");
    h.run_seconds(10, true);
    // A browser first, so the state itself does not change when Studio Pulse follows.
    h.world.focus("chrome.exe");
    h.run_seconds(5, true);
    let other = h.core.status();
    assert_eq!(other.state, TrackerState::Untracked);
    assert!(!other.own_window_in_front);
    assert_eq!(
        other.last_tracked, None,
        "only shown in Studio Pulse itself"
    );

    let before = h.observer.statuses.lock().unwrap().len();
    h.world.focus_studio_pulse();
    h.run_seconds(10, true);
    let statuses = h.observer.statuses.lock().unwrap().clone();
    assert_eq!(statuses.len(), before + 1);
    let last = statuses[before].last_tracked.clone().expect("last app");
    assert_eq!(last.application_id, "adobe-photoshop");
}

#[test]
fn a_glimpse_of_another_app_does_not_replace_the_last_tracked_one() {
    let mut h = harness();
    h.world.focus("Photoshop.exe");
    h.run_seconds(10, true);
    h.world.focus("blender.exe");
    h.run_seconds(1, true);
    h.world.focus_studio_pulse();
    h.run_seconds(3, true);
    let last = h.core.status().last_tracked.expect("last app");
    assert_eq!(last.application_id, "adobe-photoshop");
    assert_eq!(h.rows().len(), 1, "the glimpse was too short to record");
}

#[test]
fn nothing_is_named_before_an_app_was_tracked() {
    let mut h = harness();
    h.world.focus_studio_pulse();
    h.run_seconds(5, true);
    let status = h.core.status();
    assert_eq!(status.state, TrackerState::Untracked);
    assert!(status.own_window_in_front);
    assert_eq!(status.last_tracked, None);
}

#[test]
fn deleting_history_also_forgets_the_last_tracked_app() {
    let mut h = harness();
    h.world.focus("Photoshop.exe");
    h.run_seconds(10, true);
    h.world.focus_studio_pulse();
    h.run_seconds(5, true);
    let ended = h.rows()[0].ended_at_ms;

    // A delete that stops before it keeps it.
    h.send(|reply| TrackerCommand::DeleteHistory {
        before_ms: Some(ended - 1),
        reply,
    })
    .unwrap();
    assert!(h.core.status().last_tracked.is_some());

    h.send(|reply| TrackerCommand::DeleteHistory {
        before_ms: Some(ended),
        reply,
    })
    .unwrap();
    assert_eq!(h.rows().len(), 0);
    assert_eq!(h.core.status().last_tracked, None);

    h.world.focus("Photoshop.exe");
    h.run_seconds(10, true);
    h.world.focus_studio_pulse();
    h.run_seconds(5, true);
    assert!(h.core.status().last_tracked.is_some());
    h.send(|reply| TrackerCommand::DeleteHistory {
        before_ms: None,
        reply,
    })
    .unwrap();
    assert_eq!(h.core.status().last_tracked, None);
    h.run_seconds(3, true);
    assert_eq!(h.core.status().last_tracked, None);
}

#[test]
fn switching_the_last_tracked_app_off_stops_naming_it() {
    let mut h = harness();
    h.world.focus("Photoshop.exe");
    h.run_seconds(10, true);
    h.world.focus_studio_pulse();
    h.run_seconds(5, true);
    assert!(h.core.status().last_tracked.is_some());
    enable_only(&mut h, &["blender"]);
    assert_eq!(h.core.status().last_tracked, None);
}

#[test]
fn a_pause_set_from_studio_pulse_is_shown_as_a_pause() {
    let mut h = harness();
    h.world.focus("Photoshop.exe");
    h.run_seconds(10, true);
    h.world.focus_studio_pulse();
    h.run_seconds(5, true);
    h.send(|reply| TrackerCommand::Pause {
        until_ms: None,
        reply,
    });
    let status = h.core.status();
    assert_eq!(status.state, TrackerState::Paused);
    assert_eq!(status.last_tracked, None);
    h.send(|reply| TrackerCommand::Resume { reply });
    h.run_seconds(1, true);
    assert!(h.core.status().last_tracked.is_some());
}

#[test]
fn the_last_session_is_the_active_one_not_the_idle_time_after_it() {
    let mut h = harness();
    h.world.focus("Photoshop.exe");
    h.run_seconds(60, true);
    // Six minutes without input: past the five-minute threshold, so an idle interval opens.
    h.run_seconds(360, false);
    assert_eq!(h.core.status().state, TrackerState::Idle);
    h.world.focus_studio_pulse();
    h.run_seconds(3, true);
    let last = h.core.status().last_tracked.expect("last app");
    let rows = h.rows();
    let active = rows
        .iter()
        .find(|r| r.kind == IntervalKind::Active)
        .unwrap();
    assert!(rows.iter().any(|r| r.kind == IntervalKind::Idle));
    assert_eq!(last.started_at, active.started_at);
    assert_eq!(last.ended_at, active.ended_at);
}
