//! What this device is recording right now, shared with the sync workspace
//! (docs/supabase.md §Live activity).
//!
//! Closed intervals are uploaded by [`super::sync`]; this says which one is still open, so the
//! web app can show it and count its seconds. It runs on the sync thread, after the upload of the
//! interval that just ended, and never holds that upload up: a failure here is only tried again.

use std::time::Duration;

use super::account::{AccountError, AccountManager, AccountState};
use super::api::{LiveInterval, RemoteApi, RemoteError};
use super::ledger::SyncLedger;
use crate::tracker::EpochMs;

/// Repeat the row this often while something is recorded. The server stops showing it 90 seconds
/// after the last signal, so two may be lost.
pub const HEARTBEAT: Duration = Duration::from_secs(30);
/// After an answer no retry can change (no such function yet, not a member), wait this long.
const REFUSED_WAIT_MS: EpochMs = 10 * 60_000;

/// What the server was last told.
struct Shared {
    workspace_id: String,
    interval: Option<LiveInterval>,
}

#[derive(Default)]
pub(super) struct Live {
    /// `None` keeps live activity off (no device to report for).
    pub(super) device_id: Option<String>,
    pub(super) current: Option<LiveInterval>,
    /// Closed intervals reached the server since it was last told.
    pub(super) uploaded: bool,
    shared: Option<Shared>,
    refused_until_ms: Option<EpochMs>,
}

pub(super) struct Connection<'a> {
    pub(super) api: &'a dyn RemoteApi,
    pub(super) account: &'a AccountManager,
    pub(super) ledger: &'a dyn SyncLedger,
    pub(super) now_ms: EpochMs,
}

/// What [`Live::share`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShareOutcome {
    /// Nothing to say, or nobody to say it to.
    Skipped,
    Sent,
    Failed,
}

impl Live {
    /// The account or workspace changed: an earlier refusal may no longer hold.
    pub(super) fn forget_refusal(&mut self) {
        self.refused_until_ms = None;
    }

    /// Tell the selected workspace what is being recorded now.
    pub(super) fn share(&mut self, on: &Connection<'_>) -> ShareOutcome {
        let Some(device_id) = self.device_id.clone() else {
            return ShareOutcome::Skipped;
        };
        let account = on.account.status();
        let (AccountState::SignedIn, Some(user_id)) = (account.state, account.user_id) else {
            self.shared = None;
            return ShareOutcome::Skipped;
        };
        let workspace_id = match on.ledger.sync_workspace() {
            Ok(workspace_id) => workspace_id,
            Err(err) => {
                log::warn!("live activity: {err}");
                return ShareOutcome::Failed;
            }
        };
        if self
            .shared
            .as_ref()
            .is_some_and(|s| Some(&s.workspace_id) != workspace_id.as_ref())
        {
            self.clear(on);
        }
        let Some(workspace_id) = workspace_id else {
            return ShareOutcome::Skipped;
        };
        if self.refused_until_ms.is_some_and(|until| on.now_ms < until) {
            return ShareOutcome::Skipped;
        }
        // Only what this account will upload: not an interval that began as somebody else, nor one
        // that began while signed out until the upload pass has given it to this account.
        let interval = self.current.clone().filter(|interval| {
            on.ledger
                .interval_owner(&interval.entry_id)
                .is_ok_and(|owner| owner.as_deref() == Some(user_id.as_str()))
        });
        let shown = self.shared.as_ref().is_some_and(|s| s.interval.is_some());
        if interval.is_none() && !shown && !self.uploaded {
            return ShareOutcome::Skipped;
        }
        let sent = send(
            on,
            &user_id,
            &workspace_id,
            &device_id,
            interval.as_ref(),
            self.uploaded,
        );
        match sent {
            Ok(()) => {
                self.uploaded = false;
                self.shared = Some(Shared {
                    workspace_id,
                    interval,
                });
                ShareOutcome::Sent
            }
            Err(err) => {
                log::info!("live activity not shared: {err}");
                if matches!(err, RemoteError::NotFound(_) | RemoteError::Forbidden(_)) {
                    self.refused_until_ms = Some(on.now_ms.saturating_add(REFUSED_WAIT_MS));
                }
                ShareOutcome::Failed
            }
        }
    }

    /// Stop showing this device where it was last shown. Best effort: the row lapses by itself.
    pub(super) fn clear(&mut self, on: &Connection<'_>) {
        let Some(shared) = self.shared.take() else {
            return;
        };
        let (Some(device_id), Some(user_id)) =
            (self.device_id.clone(), on.account.status().user_id)
        else {
            return;
        };
        if shared.interval.is_none() {
            return;
        }
        if let Err(err) = send(on, &user_id, &shared.workspace_id, &device_id, None, false) {
            log::info!("live activity not cleared: {err}");
        }
    }
}

/// One call, with the session refreshed once when it was refused.
fn send(
    on: &Connection<'_>,
    user_id: &str,
    workspace_id: &str,
    device_id: &str,
    interval: Option<&LiveInterval>,
    uploaded: bool,
) -> Result<(), RemoteError> {
    let call = |access: Result<super::account::AccessContext, AccountError>| {
        let ctx = access.map_err(|err| match err {
            AccountError::Remote(err) => err,
            _ => RemoteError::Unauthorized,
        })?;
        if ctx.user_id != user_id {
            return Err(RemoteError::Unauthorized);
        }
        on.api.set_live_activity(
            &ctx.access_token,
            workspace_id,
            device_id,
            interval,
            uploaded,
        )
    };
    match call(on.account.access()) {
        Err(RemoteError::Unauthorized) => call(on.account.handle_unauthorized()),
        result => result,
    }
}
