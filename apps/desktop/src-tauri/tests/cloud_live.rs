//! Live activity: what this device records right now is shown in the sync workspace, only while
//! it is recorded, only when it belongs to the signed-in account, and never at the expense of
//! uploading closed intervals. No network, no database.

mod cloud_common;

use std::sync::mpsc;
use std::time::{Duration, Instant};

use cloud_common::*;
use studio_pulse_lib::cloud::api::{LiveInterval, RemoteError, WorkspaceRole};
use studio_pulse_lib::cloud::ledger::SyncLedger;
use studio_pulse_lib::cloud::live::ShareOutcome;
use studio_pulse_lib::cloud::sync::{spawn, SyncCommand, SyncCore, SyncHandle};
use studio_pulse_lib::store::iso_from_ms;
use studio_pulse_lib::tracker::IntervalKind;

const DEVICE: &str = "0190a7f0-0000-7000-8000-0000000000d1";

fn core(w: &World) -> SyncCore {
    w.core(settings(100)).sharing_as(DEVICE)
}

fn interval(id: &str) -> LiveInterval {
    LiveInterval {
        entry_id: id.into(),
        application_id: "figma".into(),
        application_name: "Figma".into(),
        kind: IntervalKind::Active,
        started_at: iso_from_ms(T0),
    }
}

/// An open interval of the signed-in account.
fn open(w: &World) -> LiveInterval {
    interval(&w.ledger.record_open())
}

/// `(workspace, entry id, uploaded)` of every live call.
fn shown(w: &World) -> Vec<(String, Option<String>, bool)> {
    w.remote
        .live_calls()
        .into_iter()
        .map(|call| match call {
            Call::Live {
                workspace_id,
                device_id,
                entry_id,
                uploaded,
            } => {
                assert_eq!(device_id, DEVICE);
                (workspace_id, entry_id, uploaded)
            }
            _ => unreachable!(),
        })
        .collect()
}

fn ws(id: &str) -> String {
    id.to_owned()
}

#[test]
fn an_open_interval_is_shown_and_cleared_when_recording_stops() {
    let w = World::signed_in_with_workspace();
    let mut core = core(&w);
    assert_eq!(core.share_live(), ShareOutcome::Skipped, "nothing recorded");

    let figma = open(&w);
    core.set_recording(Some(figma.clone()));
    assert_eq!(core.share_live(), ShareOutcome::Sent);
    assert_eq!(core.share_live(), ShareOutcome::Sent, "the heartbeat");
    core.set_recording(None);
    assert_eq!(core.share_live(), ShareOutcome::Sent);
    assert_eq!(core.share_live(), ShareOutcome::Skipped, "said once");
    let id = Some(figma.entry_id);
    assert_eq!(
        shown(&w),
        [
            (ws(WS_A), id.clone(), false),
            (ws(WS_A), id, false),
            (ws(WS_A), None, false)
        ]
    );
}

#[test]
fn an_upload_is_announced_once() {
    let w = World::signed_in_with_workspace();
    let mut core = core(&w);
    w.ledger.record(2);
    core.run_once();
    // Nothing is being recorded, but open pages must hear that new time arrived.
    assert_eq!(core.share_live(), ShareOutcome::Sent);
    assert_eq!(core.share_live(), ShareOutcome::Skipped);
    assert_eq!(shown(&w), [(ws(WS_A), None, true)]);
}

#[test]
fn a_failed_announcement_is_repeated() {
    let w = World::signed_in_with_workspace();
    let mut core = core(&w);
    w.ledger.record(1);
    core.run_once();
    w.remote
        .state()
        .live_failures
        .push_back(RemoteError::Server(503));
    assert_eq!(core.share_live(), ShareOutcome::Failed);
    assert_eq!(core.share_live(), ShareOutcome::Sent);
    assert!(shown(&w).iter().all(|(_, _, uploaded)| *uploaded));
}

#[test]
fn an_interval_that_is_not_this_accounts_is_never_shown() {
    let w = World::signed_in_with_workspace();
    let mut core = core(&w);
    for owner in [None, Some("somebody-else")] {
        // Began while signed out and not yet given to this account, or began as another one.
        let id = w.ledger.record_for(owner, 1).remove(0);
        core.set_recording(Some(interval(&id)));
        assert_eq!(core.share_live(), ShareOutcome::Skipped, "{owner:?}");
    }
    assert!(shown(&w).is_empty());
}

#[test]
fn an_interval_that_began_while_signed_out_is_shown_once_the_account_has_it() {
    let w = World::signed_in_with_workspace();
    let mut core = core(&w);
    w.ledger.set_account_user(None).unwrap();
    let figma = open(&w);
    w.ledger.set_account_user(Some(&w.user_id)).unwrap();
    core.set_recording(Some(figma.clone()));
    assert_eq!(core.share_live(), ShareOutcome::Skipped);
    // The upload pass gives the account what was recorded while signed out.
    core.run_once();
    assert_eq!(core.share_live(), ShareOutcome::Sent);
    assert_eq!(shown(&w), [(ws(WS_A), Some(figma.entry_id), false)]);
}

#[test]
fn an_interval_that_just_began_is_shown_before_it_is_stored() {
    // The tracker writes an interval to the database only once it is a few seconds long.
    let w = World::signed_in_with_workspace();
    let mut core = core(&w);
    core.set_recording(Some(interval("not-stored-yet")));
    assert_eq!(core.share_live(), ShareOutcome::Sent);
    assert_eq!(
        shown(&w),
        [(ws(WS_A), Some("not-stored-yet".into()), false)]
    );
}

#[test]
fn nothing_is_shown_signed_out_or_without_a_workspace() {
    let w = World::new();
    let mut core = core(&w);
    core.set_recording(Some(open(&w)));
    assert_eq!(core.share_live(), ShareOutcome::Skipped);

    w.account.sign_in(EMAIL, PASSWORD).unwrap(); // no memberships: nothing selected
    core.set_recording(Some(open(&w)));
    assert_eq!(core.share_live(), ShareOutcome::Skipped);
    assert!(shown(&w).is_empty());
}

#[test]
fn changing_workspace_clears_the_one_left_behind() {
    let w = World::signed_in_with_workspace();
    w.remote
        .add_membership(&w.user_id, WS_B, "Studio B", WorkspaceRole::Member);
    w.account.refresh_workspaces().unwrap();
    let mut core = core(&w);
    let figma = open(&w);
    core.set_recording(Some(figma.clone()));
    core.share_live();
    w.account.select_sync_workspace(Some(WS_B)).unwrap();
    core.share_live();
    w.account.select_sync_workspace(None).unwrap();
    assert_eq!(core.share_live(), ShareOutcome::Skipped);
    let id = Some(figma.entry_id);
    assert_eq!(
        shown(&w),
        [
            (ws(WS_A), id.clone(), false),
            (ws(WS_A), None, false),
            (ws(WS_B), id, false),
            (ws(WS_B), None, false)
        ]
    );
}

#[test]
fn an_expired_token_is_renewed_once() {
    let w = World::signed_in_with_workspace();
    let mut core = core(&w);
    core.set_recording(Some(open(&w)));
    w.remote
        .state()
        .live_failures
        .push_back(RemoteError::Unauthorized);
    let before = w.remote.refresh_calls();
    assert_eq!(core.share_live(), ShareOutcome::Sent);
    assert_eq!(w.remote.refresh_calls(), before + 1);
}

#[test]
fn a_project_without_the_function_is_asked_again_only_after_a_while() {
    let w = World::signed_in_with_workspace();
    let mut core = core(&w);
    core.set_recording(Some(open(&w)));
    w.remote
        .state()
        .live_failures
        .push_back(RemoteError::NotFound("missing".into()));
    assert_eq!(core.share_live(), ShareOutcome::Failed);
    assert_eq!(core.share_live(), ShareOutcome::Skipped);
    w.clock.advance(11 * MINUTE);
    assert_eq!(core.share_live(), ShareOutcome::Sent);
    assert_eq!(shown(&w).len(), 2);
}

#[test]
fn a_live_failure_never_touches_the_upload() {
    let w = World::signed_in_with_workspace();
    let ids = w.ledger.record(2);
    let mut core = core(&w);
    core.set_recording(Some(open(&w)));
    w.remote
        .state()
        .live_failures
        .push_back(RemoteError::Network("offline".into()));
    assert_eq!(core.share_live(), ShareOutcome::Failed);
    core.run_once();
    assert_eq!(w.ledger.ids_with(RowStatus::Synced), ids);
    assert_eq!(core.overview().last_error, None);
}

#[test]
fn signing_out_clears_the_row_while_the_session_works() {
    let w = World::signed_in_with_workspace();
    let mut core = core(&w);
    core.set_recording(Some(open(&w)));
    core.share_live();
    core.stop_sharing();
    w.account.sign_out().unwrap();
    assert_eq!(core.share_live(), ShareOutcome::Skipped);
    assert_eq!(shown(&w).last(), Some(&(ws(WS_A), None, false)));
    assert_eq!(shown(&w).len(), 2);
}

// ---- on the sync thread ---------------------------------------------------------------------

fn start(w: &World) -> SyncHandle {
    spawn(core(w), Box::new(|_| {})).expect("spawn the sync thread")
}

fn sync_now(handle: &SyncHandle) {
    let (reply, done) = mpsc::channel();
    handle.send(SyncCommand::SyncNow { reply });
    done.recv_timeout(Duration::from_secs(10)).unwrap();
}

fn shutdown(handle: &SyncHandle) {
    let (reply, done) = mpsc::channel();
    handle.send(SyncCommand::Shutdown { reply });
    done.recv_timeout(Duration::from_secs(10)).unwrap();
}

fn wait_until(timeout: Duration, mut condition: impl FnMut() -> bool) -> bool {
    let start = Instant::now();
    while start.elapsed() < timeout {
        if condition() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    condition()
}

/// Uploads and live calls, in the order the server saw them.
fn order(w: &World) -> Vec<&'static str> {
    w.remote
        .calls()
        .iter()
        .filter_map(|call| match call {
            Call::Sync { .. } => Some("upload"),
            Call::Live { .. } => Some("live"),
            _ => None,
        })
        .collect()
}

#[test]
fn switching_apps_uploads_what_ended_then_shows_what_began_within_a_second() {
    let w = World::signed_in_with_workspace();
    let handle = start(&w);
    sync_now(&handle);

    // What the tracker sends on a switch, in its order.
    let ended = w.ledger.record(1);
    let next = open(&w);
    let switched = Instant::now();
    handle.send(SyncCommand::Recording(Some(next.clone())));
    handle.send(SyncCommand::Kick);
    assert!(wait_until(Duration::from_secs(5), || !shown(&w).is_empty()));
    assert!(
        switched.elapsed() < Duration::from_secs(1),
        "{:?}",
        switched.elapsed()
    );
    assert_eq!(w.ledger.ids_with(RowStatus::Synced), ended);
    assert_eq!(order(&w), ["upload", "live"]);
    assert_eq!(shown(&w), [(ws(WS_A), Some(next.entry_id), true)]);
    shutdown(&handle);
}

#[test]
fn a_switch_just_before_a_heartbeat_still_uploads_first() {
    let w = World::signed_in_with_workspace();
    let handle = start(&w);
    sync_now(&handle);
    // A live call is already due when the application changes.
    handle.send(SyncCommand::Recording(Some(open(&w))));
    std::thread::sleep(Duration::from_millis(100));
    let ended = w.ledger.record(1);
    let next = open(&w);
    handle.send(SyncCommand::Recording(Some(next.clone())));
    handle.send(SyncCommand::Kick);
    assert!(wait_until(Duration::from_secs(5), || !shown(&w).is_empty()));
    assert_eq!(w.ledger.ids_with(RowStatus::Synced), ended);
    assert_eq!(order(&w), ["upload", "live"]);
    assert_eq!(shown(&w), [(ws(WS_A), Some(next.entry_id), true)]);
    shutdown(&handle);
}

#[test]
fn quitting_uploads_the_last_interval_and_clears_the_row() {
    let w = World::signed_in_with_workspace();
    let handle = start(&w);
    sync_now(&handle);
    handle.send(SyncCommand::Recording(Some(open(&w))));
    assert!(wait_until(Duration::from_secs(5), || shown(&w).len() == 1));

    let last = w.ledger.record(1);
    handle.send(SyncCommand::Recording(None));
    handle.send(SyncCommand::Kick);
    shutdown(&handle);
    assert_eq!(w.ledger.ids_with(RowStatus::Synced), last);
    assert_eq!(shown(&w).last(), Some(&(ws(WS_A), None, true)));
}

#[test]
fn entries_waiting_for_the_network_go_as_soon_as_it_is_back() {
    let w = World::signed_in_with_workspace();
    let ids = w.ledger.record(2);
    w.remote
        .state()
        .sync_failures
        .push_back(RemoteError::Network("offline".into()));
    let handle = spawn(
        w.core(studio_pulse_lib::cloud::sync::SyncSettings {
            base_delay_ms: 600_000,
            max_delay_ms: 600_000,
            ..settings(100)
        })
        .sharing_as(DEVICE),
        Box::new(|_| {}),
    )
    .unwrap();
    sync_now(&handle);
    assert!(w.ledger.ids_with(RowStatus::Synced).is_empty());

    // The next live call gets through: no need to wait ten minutes for the retry.
    handle.send(SyncCommand::Recording(Some(open(&w))));
    assert!(wait_until(Duration::from_secs(5), || {
        w.ledger.ids_with(RowStatus::Synced) == ids
    }));
    shutdown(&handle);
}

#[test]
fn without_a_device_nothing_is_shown() {
    let w = World::signed_in_with_workspace();
    let mut core = w.core(settings(100));
    core.set_recording(Some(open(&w)));
    assert_eq!(core.share_live(), ShareOutcome::Skipped);
}
