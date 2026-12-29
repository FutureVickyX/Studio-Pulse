//! The `meta` table (device id, pause, sync bookkeeping) and the `preferences` table (settings
//! document).

use rusqlite::{params, Connection, OptionalExtension};

use crate::settings::Settings;
use crate::tracker::EpochMs;

use super::{PauseRecord, StoreError, StoreResult};

const DEVICE_ID_KEY: &str = "device_id";
const SETTINGS_KEY: &str = "settings";
/// `until-resumed` or the UTC epoch ms a timed pause ends. Absent = not paused.
const PAUSE_KEY: &str = "tracker_pause";
const PAUSE_UNTIL_RESUMED: &str = "until-resumed";
/// The signed-in account that owns intervals written from now on. Absent = signed out.
pub(super) const ACCOUNT_USER_KEY: &str = "account_user_id";
/// The account whose sign-in ended by itself and that hasn't signed in since: the workspace stored
/// is still its choice. Absent = nobody.
pub(super) const EXPIRED_ACCOUNT_KEY: &str = "expired_account_user_id";
/// The workspace this device uploads to. Absent = none chosen.
pub(super) const SYNC_WORKSPACE_KEY: &str = "sync_workspace_id";
/// UTC epoch ms of the last sync pass that completed successfully. Absent = never.
pub(super) const LAST_SYNC_SUCCESS_KEY: &str = "last_sync_success_ms";

/// The device id, generated (UUIDv4) and stored on first use.
///
/// Race-safe: the insert is a no-op when another writer got there first, and the value read
/// back is whichever id won.
pub(super) fn device_id(conn: &Connection) -> StoreResult<String> {
    if let Some(id) = read_meta(conn, DEVICE_ID_KEY)? {
        return Ok(id);
    }
    let candidate = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO NOTHING",
        params![DEVICE_ID_KEY, candidate],
    )?;
    read_meta(conn, DEVICE_ID_KEY)?
        .ok_or_else(|| StoreError::Invalid("the device id could not be stored".to_owned()))
}

/// The `meta` value stored under `key`, if any. Cached: the tracker's upsert reads the account
/// on every checkpoint.
pub(super) fn read_meta(conn: &Connection, key: &str) -> StoreResult<Option<String>> {
    Ok(conn
        .prepare_cached("SELECT value FROM meta WHERE key = ?1")?
        .query_row(params![key], |row| row.get(0))
        .optional()?)
}

/// Store (`Some`, replacing any previous value) or remove (`None`) the `meta` value of `key`.
pub(super) fn write_meta(conn: &Connection, key: &str, value: Option<&str>) -> StoreResult<()> {
    match value {
        None => conn.execute("DELETE FROM meta WHERE key = ?1", params![key])?,
        Some(value) => conn.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?,
    };
    Ok(())
}

/// The account that owns intervals written from now on (`None` = signed out). Read by the
/// tracker's upsert inside its own transaction, so a batch is stamped consistently.
pub(super) fn account_user(conn: &Connection) -> StoreResult<Option<String>> {
    read_meta(conn, ACCOUNT_USER_KEY)
}

/// The persisted user pause, if any. An unreadable value is logged and treated as "paused until
/// resumed": when in doubt, do not record.
pub(super) fn load_pause(conn: &Connection) -> StoreResult<Option<PauseRecord>> {
    let Some(value) = read_meta(conn, PAUSE_KEY)? else {
        return Ok(None);
    };
    if value == PAUSE_UNTIL_RESUMED {
        return Ok(Some(PauseRecord::UntilResumed));
    }
    match value.parse::<EpochMs>() {
        Ok(until) => Ok(Some(PauseRecord::Until(until))),
        Err(_) => {
            log::warn!("stored pause state is unreadable; keeping tracking paused");
            Ok(Some(PauseRecord::UntilResumed))
        }
    }
}

/// Persist (`Some`) or clear (`None`) the user pause.
pub(super) fn save_pause(conn: &Connection, pause: Option<PauseRecord>) -> StoreResult<()> {
    let value = pause.map(|record| match record {
        PauseRecord::UntilResumed => PAUSE_UNTIL_RESUMED.to_owned(),
        PauseRecord::Until(until) => until.to_string(),
    });
    write_meta(conn, PAUSE_KEY, value.as_deref())
}

/// Stored settings, or defaults when absent or invalid (logged; the stored document is kept
/// until the next save).
pub(super) fn load_settings(conn: &Connection) -> StoreResult<Settings> {
    let stored: Option<String> = conn
        .query_row(
            "SELECT value_json FROM preferences WHERE key = ?1",
            params![SETTINGS_KEY],
            |row| row.get(0),
        )
        .optional()?;
    let Some(json) = stored else {
        return Ok(Settings::default());
    };
    match parse_settings(&json) {
        Ok(settings) => Ok(settings),
        Err(why) => {
            log::warn!("stored settings are invalid ({why}); using defaults until the next save");
            Ok(Settings::default())
        }
    }
}

/// Lenient parse (missing fields default, unknown fields ignored) followed by range checks.
/// The document must be a JSON object: serde would otherwise accept an array positionally.
fn parse_settings(json: &str) -> Result<Settings, String> {
    let value: serde_json::Value = serde_json::from_str(json).map_err(|err| err.to_string())?;
    if !value.is_object() {
        return Err("the settings document is not a JSON object".to_owned());
    }
    let settings: Settings = serde_json::from_value(value).map_err(|err| err.to_string())?;
    settings.validate()?;
    Ok(settings)
}

/// Validate, then upsert the settings document.
pub(super) fn save_settings(
    conn: &Connection,
    settings: &Settings,
    now: EpochMs,
) -> StoreResult<()> {
    settings.validate().map_err(StoreError::Invalid)?;
    let json = serde_json::to_string(settings)?;
    conn.execute(
        "INSERT INTO preferences (key, value_json, updated_at_ms) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET
             value_json = excluded.value_json,
             updated_at_ms = excluded.updated_at_ms",
        params![SETTINGS_KEY, json, now],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_is_lenient_but_range_checked() {
        let s = parse_settings(r#"{"tracking":{"checkpointSeconds":30},"extra":true}"#).unwrap();
        assert_eq!(s.tracking.checkpoint_seconds, 30);
        assert_eq!(s.general, Settings::default().general);
        assert!(parse_settings(r#"{"tracking":{"checkpointSeconds":1}}"#).is_err());
        assert!(parse_settings(r#"{"tracking":{"checkpointSeconds":"x"}}"#).is_err());
        assert!(parse_settings("[]").is_err());
        assert!(parse_settings("{not json").is_err());
    }
}
