//! Local SQLite persistence (WAL). Schema: `migrations/*.sql`, docs/architecture.md §6.
//!
//! All SQL uses bound parameters. The tracker's upsert never modifies a closed row
//! (`ON CONFLICT(id) DO UPDATE … WHERE tracking_events.state = 'open'`), so replays are no-ops.
//!
//! Layout:
//! - this file: the public API, connection setup and locking;
//! - `schema`: PRAGMAs and migrations;
//! - `preferences`, `applications`, `events`: the SQL for each table group;
//! - `format`: ISO timestamps and the CSV / JSON exports (pure functions).
//!
//! Every public method takes the connection lock once. Writes that touch more than one row run
//! in a single `BEGIN IMMEDIATE` transaction, so they are all-or-nothing.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use rusqlite::{Connection, Transaction, TransactionBehavior};
use serde::Serialize;

use crate::registry::{ApplicationDefinition, ApplicationInput, DefaultApplication};
use crate::settings::Settings;
use crate::tracker::{EndReason, EpochMs, Interval, IntervalKind};

mod applications;
mod events;
mod format;
mod preferences;
mod schema;
mod sync_ledger;

pub use events::record_from_interval;
pub use format::{export_csv, export_json, iso_from_ms, EXPORT_FORMAT};

/// Ordered migrations, embedded at compile time. Index + 1 = `PRAGMA user_version` after applying.
pub const MIGRATIONS: &[&str] = &[
    include_str!("../../migrations/0001_init.sql"),
    include_str!("../../migrations/0002_sync_outbox.sql"),
    include_str!("../../migrations/0003_ai_tools.sql"),
];

/// Every column of `tracking_events`, exactly as stored (shown verbatim in Privacy settings).
/// A test keeps this in lockstep with the schema.
pub const STORED_TRACKING_FIELDS: &[&str] = &[
    "id",
    "device_id",
    "user_id",
    "application_id",
    "application_name",
    "kind",
    "started_at_ms",
    "ended_at_ms",
    "active_ms",
    "idle_ms",
    "state",
    "end_reason",
    "project_id",
    "task_id",
    "source",
    "sync_status",
    "revision",
    "created_at_ms",
    "updated_at_ms",
    "workspace_id",
    "synced_at_ms",
    "sync_attempts",
    "last_sync_error",
];

/// A user pause that must survive restarts ("Pause until I resume", "Pause for 1 hour").
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PauseRecord {
    /// Paused until the user resumes.
    UntilResumed,
    /// Paused until this UTC epoch ms.
    Until(EpochMs),
}

/// Everything that can go wrong in the store.
#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    /// SQLite failed, including constraint violations (e.g. a second open interval).
    #[error("sqlite: {0}")]
    Sqlite(#[from] rusqlite::Error),
    /// A JSON document (matchers, settings) could not be serialized.
    #[error("json: {0}")]
    Json(#[from] serde_json::Error),
    /// The database directory could not be created.
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    /// The referenced row does not exist. The message is shown to the user.
    #[error("{0}")]
    NotFound(String),
    /// The request was rejected (validation, a rule, or a poisoned lock). Shown to the user.
    #[error("{0}")]
    Invalid(String),
    /// The database was written by a newer version of the app.
    #[error("database is newer than this app (schema {found}, supported {supported})")]
    UnsupportedSchema {
        /// `PRAGMA user_version` of the file.
        found: i64,
        /// The newest schema this build knows (`MIGRATIONS.len()`).
        supported: i64,
    },
}

/// Result alias for store operations.
pub type StoreResult<T> = Result<T, StoreError>;

/// A stored interval. Serialized shape = `TrackingEvent` in shared-types.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackingEventRecord {
    /// Stable UUIDv7 of the interval (the sync idempotency key).
    pub id: String,
    /// `None` until Phase-2 sign-in.
    pub user_id: Option<String>,
    /// The installation that recorded the interval.
    pub device_id: String,
    /// Registry id of the application.
    pub application_id: String,
    /// Display-name snapshot taken when the interval opened.
    pub application_name: String,
    /// Active or idle; the whole duration is one or the other.
    pub kind: IntervalKind,
    /// ISO-8601 UTC with milliseconds.
    pub started_at: String,
    /// ISO-8601 UTC with milliseconds (exclusive end).
    pub ended_at: String,
    /// Seconds with millisecond precision. Always `active_seconds + idle_seconds`.
    pub duration_seconds: f64,
    /// Seconds of active time (the whole duration for `kind = active`, else 0).
    pub active_seconds: f64,
    /// Seconds of idle time (the whole duration for `kind = idle`, else 0).
    pub idle_seconds: f64,
    /// Phase-3 attribution; always `None` in Phase 1.
    pub project_id: Option<String>,
    /// Phase-3 attribution; always `None` in Phase 1.
    pub task_id: Option<String>,
    /// `automatic` | `manual`.
    pub source: String,
    /// `pending` | `synced` | `failed`.
    pub sync_status: String,
    /// `open` | `closed`.
    pub state: String,
    /// Why the interval closed; `None` exactly while it is open.
    pub end_reason: Option<EndReason>,
    /// Bumped on every update of an open row (the Phase-2 sync keeps the highest).
    pub revision: i64,
    /// `started_at` as UTC epoch milliseconds (not serialized).
    #[serde(skip)]
    pub started_at_ms: EpochMs,
    /// `ended_at` as UTC epoch milliseconds (not serialized).
    #[serde(skip)]
    pub ended_at_ms: EpochMs,
}

/// Serialized shape = `DataSummary` in shared-types.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataSummary {
    /// This installation's device id.
    pub device_id: String,
    /// The database file, or `:memory:`.
    pub database_path: String,
    /// Every stored interval.
    pub event_count: i64,
    /// Intervals still being recorded (at most one per device).
    pub open_event_count: i64,
    /// Closed intervals not yet synced (the Phase-2 outbox).
    pub pending_sync_count: i64,
    /// Rows in the application registry.
    pub application_count: i64,
    /// Earliest `started_at` (ISO-8601), if any interval is stored.
    pub oldest_event_at: Option<String>,
    /// Latest `ended_at` (ISO-8601), if any interval is stored.
    pub newest_event_at: Option<String>,
    /// [`STORED_TRACKING_FIELDS`].
    pub stored_fields: Vec<String>,
}

/// What seeding the built-in applications changed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SeedReport {
    /// Built-ins inserted because no row had their id (first run, or added by an update).
    pub added: usize,
    /// Built-ins nobody had edited whose matchers were replaced by the current defaults.
    pub refreshed: usize,
}

/// Result of closing intervals left open by a crash or power loss.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RecoveryReport {
    /// Open rows closed at their last checkpoint with reason `recovered`.
    pub closed: usize,
    /// Open rows deleted because they were shorter than the minimum interval.
    pub discarded: usize,
}

/// The local database. One connection behind a mutex; `Send + Sync`, shared as `Arc<Store>`.
pub struct Store {
    conn: Mutex<Connection>,
    path: Option<PathBuf>,
}

/// `busy_timeout` for the connection, in milliseconds.
const BUSY_TIMEOUT_MS: u64 = 5_000;

/// Message of the error returned when a thread panicked while holding the connection.
const POISONED: &str = "database lock poisoned";

impl Store {
    /// Open (creating parent directories), enable WAL + foreign keys + busy timeout, migrate.
    ///
    /// Fails with [`StoreError::UnsupportedSchema`] when the file was written by a newer app;
    /// such a file is left untouched.
    pub fn open(path: &Path) -> StoreResult<Self> {
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent)?;
        }
        let mut conn = Connection::open(path)?;
        schema::configure(&conn, true)?;
        schema::migrate(&mut conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            path: Some(path.to_path_buf()),
        })
    }

    /// A private, fully migrated in-memory database (tests and fallbacks).
    pub fn open_in_memory() -> StoreResult<Self> {
        let mut conn = Connection::open_in_memory()?;
        schema::configure(&conn, false)?;
        schema::migrate(&mut conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            path: None,
        })
    }

    /// The database file, or `None` for an in-memory store.
    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    /// `PRAGMA user_version`: the number of migrations applied.
    pub fn schema_version(&self) -> StoreResult<i64> {
        self.with_conn(schema::user_version)
    }

    /// This installation's device id (UUIDv4), created on first call and stable afterwards.
    pub fn device_id(&self) -> StoreResult<String> {
        self.with_conn(preferences::device_id)
    }

    // ---- settings ------------------------------------------------------------------------

    /// Stored settings, or defaults if none are stored. An invalid stored document is logged and
    /// replaced by defaults: never a crash. The invalid document stays on disk until the next
    /// [`Store::save_settings`].
    pub fn load_settings(&self) -> StoreResult<Settings> {
        self.with_conn(preferences::load_settings)
    }

    /// Validates, then stores. An invalid document → [`StoreError::Invalid`], nothing written.
    pub fn save_settings(&self, settings: &Settings) -> StoreResult<()> {
        self.with_conn(|conn| preferences::save_settings(conn, settings, now_ms()))
    }

    // ---- applications --------------------------------------------------------------------

    /// Run at every start, in one transaction: insert built-in applications missing by id (first
    /// run, or new built-ins after an upgrade), then refresh the matchers of built-ins whose
    /// matchers nobody has edited (`matchers_customised = 0`) to the current defaults. Nothing
    /// else in an existing row changes: name, category, enabled state, report inclusion, sort
    /// order and timestamps stay, and custom applications and customised matchers are never
    /// touched. Returns what changed.
    ///
    /// Consent: once onboarding is complete, newly added built-ins are inserted **disabled**, so
    /// an upgrade never starts tracking an application the user did not choose.
    pub fn seed_default_applications(&self) -> StoreResult<SeedReport> {
        self.seed_applications(&crate::registry::default_applications())
    }

    /// [`Store::seed_default_applications`] with an explicit list of built-ins (the embedded
    /// registry in production; fixtures in tests). Each inserted built-in gets
    /// `sort_order = max(sort_order) + 10`, so on a fresh database built-in `i` gets `i * 10`
    /// and a built-in added by an update lands after every existing row.
    /// A definition that violates the schema fails the whole call: nothing is skipped silently.
    pub fn seed_applications(&self, defaults: &[DefaultApplication]) -> StoreResult<SeedReport> {
        let now = now_ms();
        self.write(|tx| {
            let onboarded = preferences::load_settings(tx)?.onboarding.completed;
            applications::seed(tx, defaults, !onboarded, now)
        })
    }

    /// Ordered by sort_order, then display name.
    pub fn list_applications(&self) -> StoreResult<Vec<ApplicationDefinition>> {
        self.with_conn(applications::list)
    }

    /// Validates (registry::validate_input). `id: None` creates `custom-<8 hex>` (built_in = false,
    /// sort_order after the last row). An existing id updates the row: built-ins keep
    /// `built_in = true`. An unknown id → `NotFound`.
    pub fn save_application(&self, input: &ApplicationInput) -> StoreResult<ApplicationDefinition> {
        self.save_application_with(input, crate::registry::validate_input)
    }

    /// [`Store::save_application`] with an explicit validator. The validator's error becomes
    /// [`StoreError::Invalid`] and nothing is written. Production code uses
    /// `save_application`, which validates with `registry::validate_input`.
    pub fn save_application_with<V>(
        &self,
        input: &ApplicationInput,
        validate: V,
    ) -> StoreResult<ApplicationDefinition>
    where
        V: FnOnce(&ApplicationInput) -> Result<(), String>,
    {
        validate(input).map_err(StoreError::Invalid)?;
        let now = now_ms();
        let defaults = crate::registry::default_applications();
        self.write(|tx| applications::save(tx, input, &defaults, now))
    }

    /// Custom applications only. Built-ins → `Invalid` (disable them instead). Tracking history
    /// is kept (it carries the name snapshot).
    pub fn delete_application(&self, id: &str) -> StoreResult<()> {
        self.write(|tx| applications::delete(tx, id))
    }

    /// Restore every built-in to its default definition. Optionally delete custom applications.
    pub fn reset_applications(
        &self,
        remove_custom: bool,
    ) -> StoreResult<Vec<ApplicationDefinition>> {
        self.reset_applications_to(&crate::registry::default_applications(), remove_custom)
    }

    /// [`Store::reset_applications`] with an explicit list of built-ins. In one transaction:
    /// every built-in in `defaults` is rewritten to its default definition (name, category,
    /// matchers, `enabled_by_default`, included in reports, `sort_order = i * 10`) or inserted
    /// if missing; custom rows are deleted when `remove_custom`. Built-in rows that are no longer
    /// in `defaults` are left as they are. A built-in left switched off gets
    /// `updated_at = created_at`, so the registry's newcomer rule treats it as never changed and
    /// a kept custom application on the same program keeps its time. Returns the resulting list.
    pub fn reset_applications_to(
        &self,
        defaults: &[DefaultApplication],
        remove_custom: bool,
    ) -> StoreResult<Vec<ApplicationDefinition>> {
        let now = now_ms();
        self.write(|tx| applications::reset(tx, defaults, remove_custom, now))
    }

    /// Onboarding: `enabled = (id ∈ ids)` for every application. Unknown ids → `Invalid`.
    pub fn set_enabled_applications(&self, ids: &[String]) -> StoreResult<()> {
        let now = now_ms();
        self.write(|tx| applications::set_enabled(tx, ids, now))
    }

    // ---- tracking ------------------------------------------------------------------------

    /// Close every `open` row at its stored `ended_at_ms` with reason `recovered`. Delete those
    /// shorter than `min_interval_ms`. Run once at startup before the tracker starts.
    pub fn recover_open_intervals(&self, min_interval_ms: i64) -> StoreResult<RecoveryReport> {
        let now = now_ms();
        let report = self.write(|tx| events::recover_open(tx, min_interval_ms, now))?;
        if report != RecoveryReport::default() {
            log::info!(
                "recovered intervals left open by an unclean exit: {} closed, {} discarded",
                report.closed,
                report.discarded
            );
        }
        Ok(report)
    }

    /// Latest `ended_at_ms` on this device, or `None` when there are no rows.
    pub fn high_water_ms(&self, device_id: &str) -> StoreResult<Option<EpochMs>> {
        self.with_conn(|conn| events::high_water(conn, device_id))
    }

    /// Insert or update intervals in one transaction. Bumps `revision` and `updated_at_ms` on
    /// update. Never modifies a row that is already closed.
    ///
    /// Closed intervals in the batch are written before open ones, so "close A, open B" never
    /// trips the one-open-interval-per-device index whatever order the caller lists them in.
    /// An inconsistent interval (ends before it starts, `open` disagreeing with `end_reason`)
    /// fails the whole batch with [`StoreError::Invalid`]. A second open interval for a device
    /// that already has one fails with a SQLite constraint error; nothing is written.
    pub fn upsert_intervals(&self, device_id: &str, intervals: &[Interval]) -> StoreResult<()> {
        if intervals.is_empty() {
            return Ok(());
        }
        let now = now_ms();
        self.write(|tx| events::upsert(tx, device_id, intervals, now))
    }

    /// Delete rows with these ids **only if they are still open**. Returns rows deleted.
    pub fn discard_open_intervals(&self, ids: &[String]) -> StoreResult<usize> {
        if ids.is_empty() {
            return Ok(0);
        }
        self.write(|tx| events::discard_open(tx, ids))
    }

    /// Intervals overlapping `[from_ms, to_ms)`, ordered by start (then id). Intervals that only
    /// touch an endpoint are excluded; an empty or inverted range returns nothing.
    pub fn list_events(
        &self,
        from_ms: EpochMs,
        to_ms: EpochMs,
    ) -> StoreResult<Vec<TrackingEventRecord>> {
        self.with_conn(|conn| events::list_range(conn, from_ms, to_ms))
    }

    /// Every interval, ordered by start (for export).
    pub fn list_all_events(&self) -> StoreResult<Vec<TrackingEventRecord>> {
        self.with_conn(events::list_all)
    }

    /// `None` deletes every row (the caller resets the engine). `Some(t)` deletes closed rows
    /// that ended at or before `t`. Returns rows deleted.
    ///
    /// Deleted data does not linger: `secure_delete` zeroes the freed pages, and a
    /// `wal_checkpoint(TRUNCATE)` afterwards empties the write-ahead log, which still held the
    /// pre-delete page images.
    pub fn delete_events(&self, before_ms: Option<EpochMs>) -> StoreResult<u64> {
        let deleted = self.write(|tx| events::delete(tx, before_ms))?;
        if self.path.is_some() {
            self.with_conn(|conn| {
                conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
                Ok(())
            })?;
        }
        Ok(deleted)
    }

    // ---- tracker pause -------------------------------------------------------------------

    /// The persisted user pause, if any (restored by the tracker at startup).
    pub fn load_pause(&self) -> StoreResult<Option<PauseRecord>> {
        self.with_conn(preferences::load_pause)
    }

    /// Persist (`Some`) or clear (`None`) the user pause.
    pub fn save_pause(&self, pause: Option<PauseRecord>) -> StoreResult<()> {
        self.with_conn(|conn| preferences::save_pause(conn, pause))
    }

    /// Counts and bounds for the Privacy settings page.
    pub fn data_summary(&self) -> StoreResult<DataSummary> {
        let database_path = self
            .path
            .as_deref()
            .map_or_else(|| ":memory:".to_owned(), |p| p.display().to_string());
        self.with_conn(|conn| {
            let device_id = preferences::device_id(conn)?;
            events::summary(conn, device_id, database_path)
        })
    }

    // ---- internals -----------------------------------------------------------------------

    /// The connection, or `Invalid` if a thread panicked while holding it.
    fn lock(&self) -> StoreResult<MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| StoreError::Invalid(POISONED.to_owned()))
    }

    /// Run `f` on the connection in autocommit mode (reads and single-statement writes).
    fn with_conn<T>(&self, f: impl FnOnce(&Connection) -> StoreResult<T>) -> StoreResult<T> {
        let conn = self.lock()?;
        f(&conn)
    }

    /// Run `f` in one `BEGIN IMMEDIATE` transaction; committed only if `f` succeeds.
    fn write<T>(&self, f: impl FnOnce(&Transaction<'_>) -> StoreResult<T>) -> StoreResult<T> {
        let mut conn = self.lock()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let value = f(&tx)?;
        tx.commit()?;
        Ok(value)
    }
}

/// Current UTC time in epoch milliseconds, for `created_at_ms` / `updated_at_ms` bookkeeping.
fn now_ms() -> EpochMs {
    chrono::Utc::now().timestamp_millis()
}

/// A row value the schema should have made impossible (corrupt or hand-edited database).
fn invalid_column(index: usize, message: String) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(index, rusqlite::types::Type::Text, message.into())
}

/// Saturating `usize` → `i64` for SQL parameters.
fn to_i64(value: usize) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pragma_i64(store: &Store, name: &str) -> i64 {
        let conn = store.lock().unwrap();
        conn.pragma_query_value(None, name, |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn in_memory_store_is_migrated_and_configured() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(store.schema_version().unwrap(), to_i64(MIGRATIONS.len()));
        assert!(store.path().is_none());
        assert_eq!(pragma_i64(&store, "foreign_keys"), 1);
        assert_eq!(pragma_i64(&store, "busy_timeout"), 5_000);
    }

    #[test]
    fn file_store_uses_wal_and_normal_sync() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join("pulse.sqlite3");
        let store = Store::open(&path).unwrap();
        assert!(path.exists(), "parent directories are created");
        assert_eq!(store.path(), Some(path.as_path()));
        let mode: String = store
            .lock()
            .unwrap()
            .pragma_query_value(None, "journal_mode", |row| row.get(0))
            .unwrap();
        assert_eq!(mode, "wal");
        assert_eq!(pragma_i64(&store, "synchronous"), 1, "NORMAL");
        assert_eq!(pragma_i64(&store, "foreign_keys"), 1);
        assert_eq!(pragma_i64(&store, "busy_timeout"), 5_000);
    }

    #[test]
    fn poisoned_lock_is_an_error_not_a_panic() {
        let store = std::sync::Arc::new(Store::open_in_memory().unwrap());
        let poisoner = std::sync::Arc::clone(&store);
        let joined = std::thread::spawn(move || {
            let _guard = poisoner.conn.lock().unwrap();
            panic!("poison the connection lock");
        })
        .join();
        assert!(joined.is_err());
        match store.device_id() {
            Err(StoreError::Invalid(message)) => assert_eq!(message, POISONED),
            other => panic!("expected Invalid, got {other:?}"),
        }
    }

    #[test]
    fn failed_write_rolls_back_the_whole_transaction() {
        let store = Store::open_in_memory().unwrap();
        let result: StoreResult<()> = store.write(|tx| {
            tx.execute("INSERT INTO meta (key, value) VALUES ('a', '1')", [])?;
            Err(StoreError::Invalid("abort".into()))
        });
        assert!(result.is_err());
        let count: i64 = store
            .with_conn(|conn| {
                let sql = "SELECT COUNT(*) FROM meta WHERE key = 'a'";
                Ok(conn.query_row(sql, [], |r| r.get(0))?)
            })
            .unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    fn corrupt_rows_are_errors_not_panics() {
        let store = Store::open_in_memory().unwrap();
        store
            .with_conn(|conn| {
                conn.execute_batch(
                    "PRAGMA ignore_check_constraints = ON;
                     INSERT INTO tracking_events (id, device_id, application_id,
                         application_name, kind, started_at_ms, ended_at_ms, active_ms, idle_ms,
                         state, end_reason, created_at_ms, updated_at_ms)
                     VALUES ('x', 'd', 'a', 'A', 'busy', 0, 1, 1, 0, 'closed', 'meteor', 0, 0);
                     INSERT INTO applications (id, display_name, category, matchers_json,
                         enabled, include_in_reports, built_in, sort_order, created_at_ms,
                         updated_at_ms)
                     VALUES ('bad', 'Bad', 'design', '{}', 1, 1, 0, 0, 0, 0);
                     PRAGMA ignore_check_constraints = OFF;",
                )?;
                Ok(())
            })
            .unwrap();
        assert!(matches!(
            store.list_all_events(),
            Err(StoreError::Sqlite(_))
        ));
        assert!(matches!(
            store.list_events(0, 10),
            Err(StoreError::Sqlite(_))
        ));
        assert!(matches!(
            store.list_applications(),
            Err(StoreError::Sqlite(_))
        ));
    }

    #[test]
    fn first_custom_application_in_an_empty_table_sorts_at_zero() {
        let store = Store::open_in_memory().unwrap();
        let input = ApplicationInput {
            id: None,
            display_name: "Solo".to_owned(),
            category: crate::registry::AppCategory::Other,
            matchers: vec![crate::registry::ProcessMatcher {
                exe: "solo.exe".to_owned(),
                path_includes: None,
                host: None,
            }],
            enabled: true,
            include_in_reports: true,
        };
        let created = store.save_application_with(&input, |_| Ok(())).unwrap();
        assert_eq!(created.sort_order, 0);
        assert!(!created.built_in);
    }

    // ---- migration 3 (AI tools) ---------------------------------------------------------------

    /// A database at schema version 2 (the release before AI tools), not yet migrated further.
    fn version_2_database() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        schema::configure(&conn, false).unwrap();
        for (index, sql) in MIGRATIONS[..2].iter().enumerate() {
            conn.execute_batch(sql).unwrap();
            conn.pragma_update(None, "user_version", to_i64(index + 1))
                .unwrap();
        }
        conn
    }

    #[allow(clippy::too_many_arguments)]
    fn insert_v2_application(
        conn: &Connection,
        id: &str,
        name: &str,
        category: &str,
        matchers_json: &str,
        enabled: bool,
        include_in_reports: bool,
        built_in: bool,
        sort_order: i64,
    ) {
        conn.execute(
            "INSERT INTO applications (id, display_name, category, matchers_json, enabled,
                 include_in_reports, built_in, sort_order, created_at_ms, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1000, 2000)",
            rusqlite::params![
                id,
                name,
                category,
                matchers_json,
                enabled,
                include_in_reports,
                built_in,
                sort_order
            ],
        )
        .unwrap();
    }

    /// The matchers a version-2 build seeded for built-in `id` (the frozen list migration 3
    /// compares with).
    fn v2_matchers_json(id: &str) -> String {
        let app = schema::v2_default_matchers()
            .unwrap()
            .into_iter()
            .find(|app| app.id == id)
            .unwrap();
        serde_json::to_string(&app.matchers).unwrap()
    }

    type RawRow = (
        String,
        String,
        String,
        String,
        bool,
        bool,
        bool,
        i64,
        i64,
        i64,
    );

    fn raw_rows(conn: &Connection) -> Vec<RawRow> {
        let mut stmt = conn
            .prepare(
                "SELECT id, display_name, category, matchers_json, enabled, include_in_reports,
                     built_in, sort_order, created_at_ms, updated_at_ms
                 FROM applications ORDER BY id",
            )
            .unwrap();
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                    r.get(9)?,
                ))
            })
            .unwrap();
        rows.collect::<Result<_, _>>().unwrap()
    }

    #[test]
    fn migration_3_keeps_every_row_and_user_edit_and_initialises_the_flag() {
        let mut conn = version_2_database();
        // Untouched built-in, edited built-in (matchers, name, off, out of reports, moved),
        // built-in with a reformatted but equal matcher list, unknown built-in id, custom app.
        insert_v2_application(
            &conn,
            "figma",
            "Figma",
            "design",
            &v2_matchers_json("figma"),
            true,
            true,
            true,
            0,
        );
        insert_v2_application(
            &conn,
            "blender",
            "Blender (studio)",
            "3d",
            r#"[{"exe":"blender.exe"},{"exe":"blender-studio.exe","pathIncludes":"Studio"}]"#,
            false,
            false,
            true,
            700,
        );
        let vscode_matchers: Vec<crate::registry::ProcessMatcher> =
            serde_json::from_str(&v2_matchers_json("vscode")).unwrap();
        let reformatted = serde_json::to_string_pretty(&vscode_matchers).unwrap();
        insert_v2_application(
            &conn,
            "vscode",
            "VS Code",
            "code",
            &reformatted,
            false,
            true,
            true,
            200,
        );
        insert_v2_application(
            &conn,
            "retired-app",
            "Retired",
            "other",
            r#"[{"exe":"retired.exe"}]"#,
            true,
            true,
            true,
            210,
        );
        insert_v2_application(
            &conn,
            "custom-0a1b2c3d",
            "My Tool",
            "other",
            r#"[{"exe":"tool.exe"}]"#,
            true,
            true,
            false,
            220,
        );
        let before = raw_rows(&conn);

        schema::migrate(&mut conn).unwrap();
        assert_eq!(schema::user_version(&conn).unwrap(), 3);
        assert_eq!(
            raw_rows(&conn),
            before,
            "every row and value is copied unchanged"
        );
        let flag = |id: &str| applications::matchers_customised(&conn, id).unwrap();
        assert_eq!(flag("figma"), Some(false));
        assert_eq!(flag("blender"), Some(true));
        assert_eq!(
            flag("vscode"),
            Some(false),
            "compared as matchers, not as text"
        );
        assert_eq!(flag("retired-app"), Some(true));
        assert_eq!(flag("custom-0a1b2c3d"), Some(true));
    }

    #[test]
    fn migration_3_accepts_the_ai_category_and_keeps_the_strict_checks() {
        let mut conn = version_2_database();
        let ai_before = conn.execute(
            "INSERT INTO applications (id, display_name, category, matchers_json, enabled,
                 include_in_reports, built_in, sort_order, created_at_ms, updated_at_ms)
             VALUES ('x-ai', 'X', 'ai', '[]', 1, 1, 0, 0, 0, 0)",
            [],
        );
        assert!(ai_before.is_err(), "version 2 rejects the ai category");
        schema::migrate(&mut conn).unwrap();
        conn.execute(
            "INSERT INTO applications (id, display_name, category, matchers_json, enabled,
                 include_in_reports, built_in, sort_order, created_at_ms, updated_at_ms)
             VALUES ('x-ai', 'X', 'ai', '[]', 1, 1, 0, 0, 0, 0)",
            [],
        )
        .unwrap();
        for bad in [
            "('y', 'Y', 'ai', '[]', 1, 1, 0, 0, 0, 0, 0)", // id too short
            "('yy', 'Y', 'games', '[]', 1, 1, 0, 0, 0, 0, 0)", // unknown category
            "('yy', 'Y', 'ai', '[]', 1, 1, 0, 0, 0, 0, 2)", // flag not 0/1
            "('yy', 'Y', 'ai', '{}', 1, 1, 0, 0, 0, 0, 0)", // matchers not an array
            "('yy', 'Y', 'ai', '[]', 1, 1, 0, 'zero', 0, 0, 0)", // STRICT types
        ] {
            let sql = format!(
                "INSERT INTO applications (id, display_name, category, matchers_json, enabled,
                     include_in_reports, built_in, sort_order, created_at_ms, updated_at_ms,
                     matchers_customised) VALUES {bad}"
            );
            assert!(conn.execute(&sql, []).is_err(), "{bad}");
        }
        let tables: Vec<String> = {
            let mut stmt = conn
                .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
                .unwrap();
            let rows = stmt.query_map([], |r| r.get(0)).unwrap();
            rows.collect::<Result<_, _>>().unwrap()
        };
        assert_eq!(
            tables,
            ["applications", "meta", "preferences", "tracking_events"]
        );
    }

    #[test]
    fn the_frozen_v2_matchers_list_the_21_original_built_ins() {
        let shipped = schema::v2_default_matchers().unwrap();
        let ids: Vec<&str> = shipped.iter().map(|app| app.id.as_str()).collect();
        let current = crate::registry::default_applications();
        let original: Vec<&str> = current[..21].iter().map(|app| app.id.as_str()).collect();
        // Ids never change and new built-ins are appended, so the first 21 ids are the originals.
        assert_eq!(ids, original);
        assert!(shipped.iter().all(|app| !app.matchers.is_empty()));
    }

    /// Migration 3 can run inside any later release (a user may skip the one that ships it), so
    /// it must judge version-2 rows against what version-2 builds seeded, not against the
    /// running build's defaults.
    #[test]
    fn migration_3_compares_rows_with_the_frozen_v2_matchers_not_this_builds_defaults() {
        let mut conn = version_2_database();
        let shipped = schema::v2_default_matchers().unwrap();
        let current = crate::registry::default_applications();
        for (index, app) in shipped.iter().enumerate() {
            let default = current.iter().find(|entry| entry.id == app.id).unwrap();
            insert_v2_application(
                &conn,
                &app.id,
                &default.display_name,
                default.category.as_str(),
                &serde_json::to_string(&app.matchers).unwrap(),
                default.enabled_by_default,
                true,
                true,
                to_i64(index) * 10,
            );
        }
        // A row holding this build's matchers for a built-in that no version-2 build seeded.
        let claude = current.iter().find(|app| app.id == "claude").unwrap();
        insert_v2_application(
            &conn,
            "claude",
            "Claude",
            "other",
            &serde_json::to_string(&claude.matchers).unwrap(),
            false,
            true,
            true,
            210,
        );

        schema::migrate(&mut conn).unwrap();
        let flag = |id: &str| applications::matchers_customised(&conn, id).unwrap();
        for app in &shipped {
            assert_eq!(flag(&app.id), Some(false), "{}: untouched", app.id);
        }
        assert_eq!(
            flag("claude"),
            Some(true),
            "judged by the version-2 list, not by this build's defaults"
        );

        // A later release changes Figma's matchers; this install skipped every release in
        // between. Its untouched Figma row is refreshed on the first start.
        let store = Store {
            conn: Mutex::new(conn),
            path: None,
        };
        let later = with_matchers(&current, "figma", vec![exe_matcher("Figma Desktop.exe")]);
        let report = store
            .write(|tx| applications::seed(tx, &later, false, 9_000))
            .unwrap();
        assert_eq!(report.refreshed, 1);
        let figma = store
            .list_applications()
            .unwrap()
            .into_iter()
            .find(|app| app.id == "figma")
            .unwrap();
        assert_eq!(figma.matchers, vec![exe_matcher("Figma Desktop.exe")]);
    }

    #[test]
    fn save_and_reset_keep_the_customised_flag_current() {
        let store = Store::open_in_memory().unwrap();
        store.seed_default_applications().unwrap();
        let flag = |id: &str| {
            store
                .with_conn(|conn| applications::matchers_customised(conn, id))
                .unwrap()
        };
        assert_eq!(
            flag("blender"),
            Some(false),
            "seeded rows carry the defaults"
        );
        let blender = store
            .list_applications()
            .unwrap()
            .into_iter()
            .find(|app| app.id == "blender")
            .unwrap();
        let input = |matchers: Vec<crate::registry::ProcessMatcher>, name: &str| ApplicationInput {
            id: Some("blender".to_owned()),
            display_name: name.to_owned(),
            category: blender.category,
            matchers,
            enabled: true,
            include_in_reports: true,
        };
        // Renaming or enabling with the default matchers is not a matcher customisation.
        store
            .save_application(&input(blender.matchers.clone(), "Blender 4"))
            .unwrap();
        assert_eq!(flag("blender"), Some(false));
        let mut edited = blender.matchers.clone();
        edited.push(crate::registry::ProcessMatcher {
            exe: "blender-lts.exe".to_owned(),
            path_includes: None,
            host: None,
        });
        store.save_application(&input(edited, "Blender 4")).unwrap();
        assert_eq!(flag("blender"), Some(true));
        // Saving the defaults again clears it; so does Reset.
        store
            .save_application(&input(blender.matchers.clone(), "Blender"))
            .unwrap();
        assert_eq!(flag("blender"), Some(false));
        let replaced = vec![crate::registry::ProcessMatcher {
            exe: "blender-launcher.exe".to_owned(),
            path_includes: None,
            host: None,
        }];
        store.save_application(&input(replaced, "Blender")).unwrap();
        assert_eq!(flag("blender"), Some(true));
        store.reset_applications(false).unwrap();
        assert_eq!(flag("blender"), Some(false));

        let custom = store
            .save_application(&ApplicationInput {
                id: None,
                display_name: "Mine".to_owned(),
                category: crate::registry::AppCategory::Ai,
                matchers: vec![crate::registry::ProcessMatcher {
                    exe: "mine.exe".to_owned(),
                    path_includes: None,
                    host: Some(crate::registry::MatcherHost::Terminal),
                }],
                enabled: true,
                include_in_reports: true,
            })
            .unwrap();
        assert_eq!(flag(&custom.id), Some(true));
        assert_eq!(custom.category, crate::registry::AppCategory::Ai);
        assert!(custom.matchers[0].is_terminal_tool(), "host round-trips");
    }

    #[test]
    fn built_ins_added_by_an_update_sort_after_every_existing_row() {
        let store = Store::open_in_memory().unwrap();
        let defaults = crate::registry::default_applications();
        let (old, new) = defaults.split_at(21);
        store.seed_applications(old).unwrap();
        let custom = store
            .save_application(&ApplicationInput {
                id: None,
                display_name: "Mine".to_owned(),
                category: crate::registry::AppCategory::Other,
                matchers: vec![crate::registry::ProcessMatcher {
                    exe: "mine.exe".to_owned(),
                    path_includes: None,
                    host: None,
                }],
                enabled: true,
                include_in_reports: true,
            })
            .unwrap();
        assert_eq!(custom.sort_order, 210);
        assert_eq!(store.seed_applications(&defaults).unwrap().added, new.len());
        let apps = store.list_applications().unwrap();
        let order: Vec<(&str, i64)> = apps
            .iter()
            .skip(21)
            .map(|app| (app.id.as_str(), app.sort_order))
            .collect();
        let mut expected = vec![(custom.id.as_str(), 210)];
        expected.extend(
            new.iter()
                .zip(1_i64..)
                .map(|(app, step)| (app.id.as_str(), 210 + step * 10)),
        );
        assert_eq!(order, expected);
        // Seeding again changes nothing.
        assert_eq!(store.seed_applications(&defaults).unwrap().added, 0);
    }

    // ---- matcher refresh on seed --------------------------------------------------------------

    fn exe_matcher(exe: &str) -> crate::registry::ProcessMatcher {
        crate::registry::ProcessMatcher {
            exe: exe.to_owned(),
            path_includes: None,
            host: None,
        }
    }

    /// `defaults` with the matchers of `id` replaced (an older or a later release's registry).
    fn with_matchers(
        defaults: &[DefaultApplication],
        id: &str,
        matchers: Vec<crate::registry::ProcessMatcher>,
    ) -> Vec<DefaultApplication> {
        let mut changed = defaults.to_vec();
        changed
            .iter_mut()
            .find(|app| app.id == id)
            .unwrap()
            .matchers = matchers;
        changed
    }

    /// The id the registry built from `store` (as the tracker builds it at startup) gives `path`.
    fn registry_outcome(store: &Store, path: &str) -> String {
        use crate::registry::{MatchOutcome, Registry};
        let registry = Registry::new(store.list_applications().unwrap());
        match registry.match_process(crate::platform::exe_name_from_path(path), path) {
            MatchOutcome::Tracked(app) => app.id.clone(),
            MatchOutcome::Disabled(app) => format!("disabled:{}", app.id),
            MatchOutcome::Unknown => "unknown".to_owned(),
        }
    }

    #[test]
    fn seeding_refreshes_the_matchers_of_untouched_built_ins_only() {
        use crate::registry::AppCategory;
        const GEMINI: &str = r"C:\Users\dell\AppData\Local\Google\Gemini\Gemini.exe";
        let store = Store::open_in_memory().unwrap();
        let current = crate::registry::default_applications();
        // The release before shipped guessed matchers for three built-ins, and a built-in that
        // has since been retired.
        let mut older = with_matchers(&current, "gemini", vec![exe_matcher("GeminiDesktop.exe")]);
        older = with_matchers(&older, "grok-bot", vec![exe_matcher("GrokBot.exe")]);
        older = with_matchers(&older, "perplexity", vec![exe_matcher("PerplexityApp.exe")]);
        older.push(DefaultApplication {
            id: "retired-tool".to_owned(),
            display_name: "Retired".to_owned(),
            category: AppCategory::Other,
            enabled_by_default: false,
            matchers: vec![exe_matcher("retired.exe")],
        });
        store
            .write(|tx| applications::seed(tx, &older, true, 1_000))
            .unwrap();
        // Onboarding picks Figma and Gemini. Then, in that release, the user renames and
        // recategorises Grok Bot without touching its matchers, and edits Perplexity's matchers.
        let chosen = ["figma".to_owned(), "gemini".to_owned()];
        store
            .write(|tx| applications::set_enabled(tx, &chosen, 2_000))
            .unwrap();
        let row = |id: &str| {
            store
                .list_applications()
                .unwrap()
                .into_iter()
                .find(|app| app.id == id)
                .unwrap()
        };
        let grok = row("grok-bot");
        let rename = ApplicationInput {
            id: Some(grok.id.clone()),
            display_name: "My Grok".to_owned(),
            category: AppCategory::Other,
            matchers: grok.matchers.clone(),
            enabled: grok.enabled,
            include_in_reports: false,
        };
        store
            .write(|tx| applications::save(tx, &rename, &older, 3_000))
            .unwrap();
        let perplexity = row("perplexity");
        let edit = ApplicationInput {
            id: Some(perplexity.id.clone()),
            display_name: perplexity.display_name.clone(),
            category: perplexity.category,
            matchers: vec![exe_matcher("MyPerplexity.exe")],
            enabled: perplexity.enabled,
            include_in_reports: true,
        };
        store
            .write(|tx| applications::save(tx, &edit, &older, 3_000))
            .unwrap();
        let custom = store
            .write(|tx| {
                applications::save(
                    tx,
                    &ApplicationInput {
                        id: None,
                        display_name: "Gemini wrapper".to_owned(),
                        category: AppCategory::Ai,
                        matchers: vec![exe_matcher("GeminiDesktop.exe")],
                        enabled: true,
                        include_in_reports: true,
                    },
                    &older,
                    3_000,
                )
            })
            .unwrap();
        let before = store.list_applications().unwrap();
        assert_eq!(
            registry_outcome(&store, GEMINI),
            "unknown",
            "the guess misses"
        );

        // The next start runs the current release.
        let report = store
            .write(|tx| applications::seed(tx, &current, false, 4_000))
            .unwrap();
        assert_eq!(
            report,
            SeedReport {
                added: 0,
                refreshed: 2
            }
        );
        let after = store.list_applications().unwrap();
        assert_eq!(after.len(), before.len());
        for (old, new) in before.iter().zip(&after) {
            let mut expected = old.clone();
            if matches!(old.id.as_str(), "gemini" | "grok-bot") {
                expected.matchers = current
                    .iter()
                    .find(|app| app.id == old.id)
                    .unwrap()
                    .matchers
                    .clone();
            }
            assert_eq!(
                new, &expected,
                "{}: only untouched matchers change; enabled state, order, name, category and \
                 timestamps stay",
                old.id
            );
        }
        let grok = row("grok-bot");
        assert_eq!(grok.display_name, "My Grok");
        assert_eq!(grok.category, AppCategory::Other);
        assert!(!grok.include_in_reports);
        assert!(row("gemini").enabled);
        assert_eq!(
            row("perplexity").matchers,
            vec![exe_matcher("MyPerplexity.exe")]
        );
        assert_eq!(
            row("retired-tool").matchers,
            vec![exe_matcher("retired.exe")]
        );
        assert_eq!(row(&custom.id), custom);
        let flag = |id: &str| {
            store
                .with_conn(|conn| applications::matchers_customised(conn, id))
                .unwrap()
        };
        assert_eq!(flag("gemini"), Some(false));
        assert_eq!(flag("grok-bot"), Some(false));
        assert_eq!(flag("perplexity"), Some(true));
        // The registry the tracker builds after seeding uses the new matchers.
        assert_eq!(registry_outcome(&store, GEMINI), "gemini");

        // Idempotent: the next start changes nothing.
        let again = store
            .write(|tx| applications::seed(tx, &current, false, 5_000))
            .unwrap();
        assert_eq!(again, SeedReport::default());
        assert_eq!(store.list_applications().unwrap(), after);
    }

    #[test]
    fn refresh_works_after_migration_3_initialised_the_flag() {
        let mut conn = version_2_database();
        insert_v2_application(
            &conn,
            "figma",
            "Figma",
            "design",
            &v2_matchers_json("figma"),
            true,
            true,
            true,
            0,
        );
        insert_v2_application(
            &conn,
            "blender",
            "Blender",
            "3d",
            r#"[{"exe":"blender.exe"},{"exe":"blender-studio.exe"}]"#,
            false,
            true,
            true,
            100,
        );
        insert_v2_application(
            &conn,
            "custom-0a1b2c3d",
            "My Tool",
            "other",
            r#"[{"exe":"tool.exe"}]"#,
            true,
            true,
            false,
            220,
        );
        schema::migrate(&mut conn).unwrap();
        let store = Store {
            conn: Mutex::new(conn),
            path: None,
        };
        let before = store.list_applications().unwrap();
        // A later release fixes Figma's matchers (and Blender's, which the user edited).
        let current = crate::registry::default_applications();
        let mut later = with_matchers(&current, "figma", vec![exe_matcher("Figma Desktop.exe")]);
        later = with_matchers(&later, "blender", vec![exe_matcher("blender-launcher.exe")]);

        let report = store
            .write(|tx| applications::seed(tx, &later, true, 9_000))
            .unwrap();
        assert_eq!(
            report,
            SeedReport {
                added: later.len() - 2,
                refreshed: 1
            }
        );
        let after = store.list_applications().unwrap();
        let find = |apps: &[ApplicationDefinition], id: &str| {
            apps.iter().find(|app| app.id == id).unwrap().clone()
        };
        let mut figma = find(&before, "figma");
        figma.matchers = vec![exe_matcher("Figma Desktop.exe")];
        assert_eq!(find(&after, "figma"), figma, "only the matchers changed");
        assert_eq!(find(&after, "blender"), find(&before, "blender"));
        assert_eq!(
            find(&after, "custom-0a1b2c3d"),
            find(&before, "custom-0a1b2c3d")
        );
        assert_eq!(
            store
                .write(|tx| applications::seed(tx, &later, true, 10_000))
                .unwrap(),
            SeedReport::default()
        );
    }

    /// Store timestamps drive the registry's newcomer rule: a built-in seeded by an update stays
    /// out of the way of an older custom application until the user touches it, and a built-in
    /// that existed before the custom application keeps blocking it.
    #[test]
    fn a_built_in_added_by_an_update_never_shadows_an_older_custom_app() {
        use crate::registry::{MatchOutcome, ProcessMatcher, Registry};
        const CLAUDE: &str =
            r"C:\Program Files\WindowsApps\Claude_19.39161.4.0_x64__pzs8sxrjxfjjc\app\Claude.exe";
        const VSCODE: &str = r"C:\Program Files\Microsoft VS Code\Code.exe";
        let store = Store::open_in_memory().unwrap();
        let defaults = crate::registry::default_applications();
        let (old, _) = defaults.split_at(21);
        let custom = |exe: &str| ApplicationInput {
            id: None,
            display_name: exe.to_owned(),
            category: crate::registry::AppCategory::Other,
            matchers: vec![ProcessMatcher {
                exe: exe.to_owned(),
                path_includes: None,
                host: None,
            }],
            enabled: true,
            include_in_reports: true,
        };
        let outcome = |exe: &str, path: &str| {
            let registry = Registry::new(store.list_applications().unwrap());
            match registry.match_process(exe, path) {
                MatchOutcome::Tracked(app) => app.id.clone(),
                MatchOutcome::Disabled(app) => format!("disabled:{}", app.id),
                MatchOutcome::Unknown => "unknown".to_owned(),
            }
        };
        // First run (VS Code arrives off), then two custom applications, then an update that
        // seeds Claude switched off.
        store
            .write(|tx| applications::seed(tx, old, true, 1_000))
            .unwrap();
        let mine = store
            .write(|tx| applications::save(tx, &custom("Claude.exe"), &defaults, 2_000))
            .unwrap();
        store
            .write(|tx| applications::save(tx, &custom("Code.exe"), &defaults, 2_000))
            .unwrap();
        store
            .write(|tx| applications::seed(tx, &defaults, false, 3_000))
            .unwrap();
        assert_eq!(outcome("Claude.exe", CLAUDE), mine.id);
        // VS Code was there before the custom application: off still means off.
        assert_eq!(outcome("Code.exe", VSCODE), "disabled:vscode");

        // The user switches Claude on (it wins on specificity), then off again.
        let enabled_plus = |extra: Option<&str>| -> Vec<String> {
            store
                .list_applications()
                .unwrap()
                .into_iter()
                .filter(|app| app.enabled && app.id != "claude")
                .map(|app| app.id)
                .chain(extra.map(str::to_owned))
                .collect()
        };
        let with_claude = enabled_plus(Some("claude"));
        store
            .write(|tx| applications::set_enabled(tx, &with_claude, 4_000))
            .unwrap();
        assert_eq!(outcome("Claude.exe", CLAUDE), "claude");
        let without_claude = enabled_plus(None);
        store
            .write(|tx| applications::set_enabled(tx, &without_claude, 5_000))
            .unwrap();
        assert_eq!(outcome("Claude.exe", CLAUDE), "disabled:claude");
    }

    /// Reset keeps custom applications "as they are" (the Reset dialog's promise): a built-in it
    /// leaves switched off must not start shadowing an older custom application on the same
    /// program, even after the user had switched that built-in on and off.
    #[test]
    fn reset_never_lets_a_built_in_it_leaves_off_shadow_an_older_custom_app() {
        const CLAUDE: &str =
            r"C:\Program Files\WindowsApps\Claude_19.39161.4.0_x64__pzs8sxrjxfjjc\app\Claude.exe";
        const VSCODE: &str = r"C:\Program Files\Microsoft VS Code\Code.exe";
        const FIGMA: &str = r"C:\Users\dell\AppData\Local\Figma\app-125.1.4\Figma.exe";
        let store = Store::open_in_memory().unwrap();
        let defaults = crate::registry::default_applications();
        let (old, _) = defaults.split_at(21);
        let custom = |exe: &str| ApplicationInput {
            id: None,
            display_name: exe.to_owned(),
            category: crate::registry::AppCategory::Other,
            matchers: vec![exe_matcher(exe)],
            enabled: true,
            include_in_reports: true,
        };
        let row = |id: &str| {
            store
                .list_applications()
                .unwrap()
                .into_iter()
                .find(|app| app.id == id)
                .unwrap()
        };
        // 0.2.0: first run, then custom applications for Claude and VS Code. Then the update
        // seeds Claude switched off, with a more specific matcher.
        store
            .write(|tx| applications::seed(tx, old, true, 1_000))
            .unwrap();
        let mine = store
            .write(|tx| applications::save(tx, &custom("Claude.exe"), &defaults, 2_000))
            .unwrap();
        store
            .write(|tx| applications::save(tx, &custom("Code.exe"), &defaults, 2_000))
            .unwrap();
        store
            .write(|tx| applications::seed(tx, &defaults, false, 3_000))
            .unwrap();
        assert_eq!(registry_outcome(&store, CLAUDE), mine.id);

        // Reset to defaults, keeping custom applications: still tracked as the custom app.
        store
            .write(|tx| applications::reset(tx, &defaults, false, 4_000))
            .unwrap();
        assert_eq!(registry_outcome(&store, CLAUDE), mine.id);
        let claude = row("claude");
        assert!(!claude.enabled);
        assert_eq!(claude.updated_at, claude.created_at, "off and unchanged");
        // A built-in Reset switches on carries the time of the Reset.
        let figma = row("figma");
        assert!(figma.enabled);
        assert_eq!(figma.updated_at, super::format::iso_from_ms(4_000));
        assert_eq!(registry_outcome(&store, FIGMA), "figma");
        // VS Code existed before the custom application: off still means off after Reset.
        assert_eq!(registry_outcome(&store, VSCODE), "disabled:vscode");
        assert_eq!(
            row(&mine.id),
            mine,
            "the custom application is kept as it was"
        );

        // The user switches Claude on and off again (off now means off), then resets: Reset
        // forgets that choice like every other change to a built-in.
        let enabled_plus = |extra: Option<&str>| -> Vec<String> {
            store
                .list_applications()
                .unwrap()
                .into_iter()
                .filter(|app| app.enabled && app.id != "claude")
                .map(|app| app.id)
                .chain(extra.map(str::to_owned))
                .collect()
        };
        let with_claude = enabled_plus(Some("claude"));
        store
            .write(|tx| applications::set_enabled(tx, &with_claude, 5_000))
            .unwrap();
        assert_eq!(registry_outcome(&store, CLAUDE), "claude");
        let without_claude = enabled_plus(None);
        store
            .write(|tx| applications::set_enabled(tx, &without_claude, 6_000))
            .unwrap();
        assert_eq!(registry_outcome(&store, CLAUDE), "disabled:claude");
        store
            .write(|tx| applications::reset(tx, &defaults, false, 7_000))
            .unwrap();
        assert_eq!(registry_outcome(&store, CLAUDE), mine.id);
        assert_eq!(
            row("claude").created_at,
            claude.created_at,
            "creation time kept"
        );
    }

    #[test]
    fn store_is_send_and_sync() {
        fn assert_send_sync<T: Send + Sync>() {}
        assert_send_sync::<Store>();
    }
}
