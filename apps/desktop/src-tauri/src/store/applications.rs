//! The `applications` table: seeding, listing, editing and resetting the registry.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension, Row, Transaction};
use serde::Deserialize;

use crate::registry::{
    AppCategory, ApplicationDefinition, ApplicationInput, DefaultApplication, ProcessMatcher,
};
use crate::tracker::EpochMs;

use super::format::iso_from_ms;
use super::{invalid_column, to_i64, SeedReport, StoreError, StoreResult};

/// Gap between consecutive `sort_order` values (built-in `i` gets `i * SORT_STEP`).
const SORT_STEP: i64 = 10;

/// Prefix of generated custom application ids: `custom-` + 8 lowercase hex characters.
const CUSTOM_ID_PREFIX: &str = "custom-";

/// Attempts at drawing an unused custom id before giving up (a collision needs ~65k customs).
const CUSTOM_ID_ATTEMPTS: usize = 8;

const SELECT_APPLICATION: &str = "SELECT id, display_name, category, matchers_json, enabled,
        include_in_reports, built_in, sort_order, created_at_ms, updated_at_ms
    FROM applications";

/// Columns written for a built-in with its default definition (`?5` = `enabled_by_default`,
/// `?6` = the `sort_order` value or step, see below). Its matchers are the defaults, so
/// `matchers_customised` is 0.
const INSERT_BUILT_IN: &str = "INSERT INTO applications (
        id, display_name, category, matchers_json, enabled, include_in_reports, built_in,
        sort_order, created_at_ms, updated_at_ms, matchers_customised)";

/// Seeding: a missing built-in goes after every existing row (`?6` = [`SORT_STEP`]), so a
/// built-in added by an update lands at the end of the user's list, after their custom
/// applications. On a fresh database this is `i * SORT_STEP`. An existing row (and any user
/// edit of it) wins.
const SEED_VALUES: &str = "VALUES (?1, ?2, ?3, ?4, ?5, 1, 1,
        (SELECT COALESCE(MAX(sort_order) + ?6, 0) FROM applications), ?7, ?7, 0)
    ON CONFLICT(id) DO NOTHING";

/// Reset: the default definition overwrites the row (`?6` = `i * SORT_STEP`; `created_at_ms`
/// is kept).
///
/// A row Reset leaves switched off gets `updated_at_ms = created_at_ms`: it now holds nothing the
/// user chose, so it reads as unchanged since it was seeded, and the registry's newcomer rule
/// applies to it again. Otherwise a built-in added by an update after a custom application on the
/// same program would start shadowing that custom application once the user pressed Reset, though
/// Reset keeps custom applications as they are. A row Reset leaves on gets `now`.
const RESTORE_VALUES: &str = "VALUES (?1, ?2, ?3, ?4, ?5, 1, 1, ?6, ?7, ?7, 0)
    ON CONFLICT(id) DO UPDATE SET
        display_name = excluded.display_name,
        category = excluded.category,
        matchers_json = excluded.matchers_json,
        enabled = excluded.enabled,
        include_in_reports = 1,
        built_in = 1,
        sort_order = excluded.sort_order,
        updated_at_ms = CASE WHEN excluded.enabled = 1
            THEN excluded.updated_at_ms ELSE created_at_ms END,
        matchers_customised = 0";

/// How [`write_built_ins`] writes each default.
#[derive(Clone, Copy)]
enum BuiltInWrite {
    /// Insert missing ids after the last row; leave existing rows alone.
    Seed,
    /// Overwrite (or insert) with the default definition at `i * SORT_STEP`.
    Restore,
}

/// Insert built-ins missing by id, then refresh the matchers of existing built-ins nobody has
/// edited (see [`refresh_matchers`]), in the caller's transaction. Everything else in an existing
/// row, and every user edit, is left alone.
///
/// `enable_new` is false once the user has completed onboarding: a built-in added by a later
/// release is then inserted disabled, so nothing starts being tracked without the user opting
/// in. Before onboarding, `enabled_by_default` pre-selects the onboarding checklist.
pub(super) fn seed(
    tx: &Transaction<'_>,
    defaults: &[DefaultApplication],
    enable_new: bool,
    now: EpochMs,
) -> StoreResult<SeedReport> {
    let added = write_built_ins(tx, defaults, BuiltInWrite::Seed, enable_new, now)?;
    let refreshed = refresh_matchers(tx, defaults)?;
    Ok(SeedReport { added, refreshed })
}

/// Give every built-in row whose matchers nobody has edited (`built_in = 1`,
/// `matchers_customised = 0`) the matchers of its entry in `defaults`, where they differ (compared
/// as matcher lists, not as text). Returns the rows changed.
///
/// Only `matchers_json` changes. Display name, category (users can recategorise a built-in),
/// enabled state, report inclusion, sort order and both timestamps stay as they are:
/// `updated_at_ms` means "the user changed this row", and the registry's newcomer rule reads it.
/// Custom applications, customised built-ins and rows whose id is not in `defaults` are never
/// touched. A non-customised row always held the defaults of the release that wrote it, so
/// replacing them loses nothing the user chose.
fn refresh_matchers(tx: &Transaction<'_>, defaults: &[DefaultApplication]) -> StoreResult<usize> {
    let mut select = tx.prepare_cached(
        "SELECT matchers_json FROM applications
         WHERE id = ?1 AND built_in = 1 AND matchers_customised = 0",
    )?;
    let mut update =
        tx.prepare_cached("UPDATE applications SET matchers_json = ?2 WHERE id = ?1")?;
    let mut refreshed = 0;
    for app in defaults {
        let stored: Option<String> = select
            .query_row(params![app.id], |row| row.get(0))
            .optional()?;
        let Some(stored) = stored else {
            continue;
        };
        let current = serde_json::from_str::<Vec<ProcessMatcher>>(&stored)
            .is_ok_and(|matchers| matchers == app.matchers);
        if !current {
            refreshed += update.execute(params![app.id, serde_json::to_string(&app.matchers)?])?;
        }
    }
    Ok(refreshed)
}

/// Rewrite every built-in in `defaults` to its default definition (inserting missing ones) and
/// optionally delete custom rows, in the caller's transaction. Returns the resulting list. A
/// built-in left switched off reads as unchanged since it was created (see [`RESTORE_VALUES`]).
pub(super) fn reset(
    tx: &Transaction<'_>,
    defaults: &[DefaultApplication],
    remove_custom: bool,
    now: EpochMs,
) -> StoreResult<Vec<ApplicationDefinition>> {
    write_built_ins(tx, defaults, BuiltInWrite::Restore, true, now)?;
    if remove_custom {
        tx.execute("DELETE FROM applications WHERE built_in = 0", [])?;
    }
    list(tx)
}

/// Write each default with [`INSERT_BUILT_IN`] and the values of `mode`. Returns the rows
/// changed. `allow_enabled = false` writes every row disabled regardless of
/// `enabled_by_default`.
fn write_built_ins(
    tx: &Transaction<'_>,
    defaults: &[DefaultApplication],
    mode: BuiltInWrite,
    allow_enabled: bool,
    now: EpochMs,
) -> StoreResult<usize> {
    let values = match mode {
        BuiltInWrite::Seed => SEED_VALUES,
        BuiltInWrite::Restore => RESTORE_VALUES,
    };
    let mut stmt = tx.prepare_cached(&format!("{INSERT_BUILT_IN} {values}"))?;
    let mut changed = 0;
    for (index, app) in defaults.iter().enumerate() {
        let sort = match mode {
            BuiltInWrite::Seed => SORT_STEP,
            BuiltInWrite::Restore => built_in_sort_order(index),
        };
        changed += stmt.execute(params![
            app.id,
            app.display_name,
            app.category.as_str(),
            serde_json::to_string(&app.matchers)?,
            app.enabled_by_default && allow_enabled,
            sort,
            now,
        ])?;
    }
    Ok(changed)
}

/// Whether an application's matchers count as customised: always for a custom application, and
/// for a built-in whose matchers differ from its default in `defaults` (or that has none).
fn is_customised(
    id: &str,
    built_in: bool,
    matchers: &[ProcessMatcher],
    defaults: &HashMap<&str, &[ProcessMatcher]>,
) -> bool {
    !built_in || defaults.get(id).is_none_or(|default| *default != matchers)
}

fn default_matchers(defaults: &[DefaultApplication]) -> HashMap<&str, &[ProcessMatcher]> {
    defaults
        .iter()
        .map(|app| (app.id.as_str(), app.matchers.as_slice()))
        .collect()
}

/// A built-in's id and matchers as an earlier release shipped them.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub(super) struct ShippedMatchers {
    pub id: String,
    pub matchers: Vec<ProcessMatcher>,
}

/// Set `matchers_customised` on every row by comparing it with `shipped`: the built-ins'
/// matchers as the releases that could have written the rows shipped them (for migration 3, the
/// frozen version-2 list, never this build's defaults, which a later release may change). Run
/// once, right after migration 3 adds the column, in the migration's transaction. A row whose
/// stored matchers do not parse counts as customised, so a later refresh never overwrites it.
pub(super) fn initialise_matchers_customised(
    conn: &Connection,
    shipped: &[ShippedMatchers],
) -> StoreResult<usize> {
    let defaults: HashMap<&str, &[ProcessMatcher]> = shipped
        .iter()
        .map(|app| (app.id.as_str(), app.matchers.as_slice()))
        .collect();
    let rows: Vec<(String, bool, String)> = {
        let mut stmt = conn.prepare("SELECT id, built_in, matchers_json FROM applications")?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        rows.collect::<Result<_, _>>()?
    };
    let mut stmt =
        conn.prepare("UPDATE applications SET matchers_customised = ?2 WHERE id = ?1")?;
    let mut customised = 0;
    for (id, built_in, matchers_json) in rows {
        let flag = match serde_json::from_str::<Vec<ProcessMatcher>>(&matchers_json) {
            Ok(matchers) => is_customised(&id, built_in, &matchers, &defaults),
            Err(_) => true,
        };
        stmt.execute(params![id, flag])?;
        customised += usize::from(flag);
    }
    Ok(customised)
}

/// `matchers_customised` of one row (tests).
#[cfg(test)]
pub(super) fn matchers_customised(conn: &Connection, id: &str) -> StoreResult<Option<bool>> {
    Ok(conn
        .query_row(
            "SELECT matchers_customised FROM applications WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .optional()?)
}

/// `sort_order` of the built-in at `index` in the defaults file.
fn built_in_sort_order(index: usize) -> i64 {
    to_i64(index).saturating_mul(SORT_STEP)
}

/// Every application, ordered by `sort_order`, then display name (case-insensitive), then id.
pub(super) fn list(conn: &Connection) -> StoreResult<Vec<ApplicationDefinition>> {
    let sql = format!("{SELECT_APPLICATION} ORDER BY sort_order, display_name COLLATE NOCASE, id");
    let mut stmt = conn.prepare_cached(&sql)?;
    let rows = stmt.query_map([], map_application)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// One application by id.
fn get(conn: &Connection, id: &str) -> StoreResult<Option<ApplicationDefinition>> {
    let sql = format!("{SELECT_APPLICATION} WHERE id = ?1");
    Ok(conn
        .query_row(&sql, params![id], map_application)
        .optional()?)
}

/// Create (`id: None`) or update (`id: Some`) an application. The input is already validated.
/// `defaults` (the compiled-in registry) decides `matchers_customised`: a built-in saved with
/// matchers that differ from its default is marked customised, one saved with its default
/// matchers is not; a custom application always is.
pub(super) fn save(
    tx: &Transaction<'_>,
    input: &ApplicationInput,
    defaults: &[DefaultApplication],
    now: EpochMs,
) -> StoreResult<ApplicationDefinition> {
    let display_name = input.display_name.trim();
    let matchers_json = serde_json::to_string(&input.matchers)?;
    let id = match &input.id {
        None => {
            let id = unused_custom_id(tx)?;
            tx.execute(
                "INSERT INTO applications (
                    id, display_name, category, matchers_json, enabled, include_in_reports,
                    built_in, sort_order, created_at_ms, updated_at_ms, matchers_customised)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0,
                         (SELECT COALESCE(MAX(sort_order) + ?7, 0) FROM applications), ?8, ?8, 1)",
                params![
                    id,
                    display_name,
                    input.category.as_str(),
                    matchers_json,
                    input.enabled,
                    input.include_in_reports,
                    SORT_STEP,
                    now,
                ],
            )?;
            id
        }
        Some(id) => {
            let built_in: bool = tx
                .query_row(
                    "SELECT built_in FROM applications WHERE id = ?1",
                    params![id],
                    |row| row.get(0),
                )
                .optional()?
                .ok_or_else(|| not_found(id))?;
            let customised =
                is_customised(id, built_in, &input.matchers, &default_matchers(defaults));
            // `built_in`, `sort_order` and `created_at_ms` are deliberately left unchanged.
            let updated = tx.execute(
                "UPDATE applications
                 SET display_name = ?2, category = ?3, matchers_json = ?4, enabled = ?5,
                     include_in_reports = ?6, updated_at_ms = ?7, matchers_customised = ?8
                 WHERE id = ?1",
                params![
                    id,
                    display_name,
                    input.category.as_str(),
                    matchers_json,
                    input.enabled,
                    input.include_in_reports,
                    now,
                    customised,
                ],
            )?;
            if updated == 0 {
                return Err(not_found(id));
            }
            id.clone()
        }
    };
    get(tx, &id)?.ok_or_else(|| not_found(&id))
}

/// A fresh `custom-xxxxxxxx` id that no row uses yet.
fn unused_custom_id(conn: &Connection) -> StoreResult<String> {
    for _ in 0..CUSTOM_ID_ATTEMPTS {
        // The top 32 bits of a UUIDv4 are random (the version bits sit lower down).
        let random = (uuid::Uuid::new_v4().as_u128() >> 96) as u32;
        let candidate = format!("{CUSTOM_ID_PREFIX}{random:08x}");
        let taken: bool = conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM applications WHERE id = ?1)",
            params![candidate],
            |row| row.get(0),
        )?;
        if !taken {
            return Ok(candidate);
        }
    }
    Err(StoreError::Invalid(
        "could not allocate an id for the new application; try again".to_owned(),
    ))
}

/// Delete a custom application. Built-ins can only be disabled.
pub(super) fn delete(tx: &Transaction<'_>, id: &str) -> StoreResult<()> {
    let built_in: Option<bool> = tx
        .query_row(
            "SELECT built_in FROM applications WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .optional()?;
    match built_in {
        None => Err(not_found(id)),
        Some(true) => Err(StoreError::Invalid(
            "built-in applications can be disabled but not deleted".to_owned(),
        )),
        Some(false) => {
            tx.execute("DELETE FROM applications WHERE id = ?1", params![id])?;
            Ok(())
        }
    }
}

/// `enabled = (id ∈ ids)` for every row. Any unknown id rejects the whole call.
pub(super) fn set_enabled(tx: &Transaction<'_>, ids: &[String], now: EpochMs) -> StoreResult<()> {
    let known: HashSet<String> = {
        let mut stmt = tx.prepare_cached("SELECT id FROM applications")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.collect::<Result<_, _>>()?
    };
    if let Some(unknown) = ids.iter().find(|id| !known.contains(id.as_str())) {
        return Err(StoreError::Invalid(format!(
            "unknown application id: {unknown}"
        )));
    }
    let wanted: HashSet<&str> = ids.iter().map(String::as_str).collect();
    let mut stmt = tx.prepare_cached(
        "UPDATE applications SET enabled = ?2, updated_at_ms = ?3 WHERE id = ?1 AND enabled <> ?2",
    )?;
    for id in &known {
        stmt.execute(params![id, wanted.contains(id.as_str()), now])?;
    }
    Ok(())
}

fn not_found(id: &str) -> StoreError {
    StoreError::NotFound(format!("application {id} was not found"))
}

/// Map a [`SELECT_APPLICATION`] row. Values the schema forbids surface as conversion errors.
fn map_application(row: &Row<'_>) -> rusqlite::Result<ApplicationDefinition> {
    let category: String = row.get(2)?;
    let category = AppCategory::parse(&category)
        .ok_or_else(|| invalid_column(2, format!("unknown category {category:?}")))?;
    let matchers_json: String = row.get(3)?;
    let matchers = serde_json::from_str(&matchers_json)
        .map_err(|err| invalid_column(3, format!("invalid matchers: {err}")))?;
    Ok(ApplicationDefinition {
        id: row.get(0)?,
        display_name: row.get(1)?,
        category,
        matchers,
        enabled: row.get(4)?,
        include_in_reports: row.get(5)?,
        built_in: row.get(6)?,
        sort_order: row.get(7)?,
        created_at: iso_from_ms(row.get(8)?),
        updated_at: iso_from_ms(row.get(9)?),
    })
}
