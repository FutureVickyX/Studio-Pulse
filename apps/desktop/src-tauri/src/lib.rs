//! Studio Pulse desktop core.
//!
//! Module map (docs/architecture.md §3):
//! - [`tracker`]  pure accounting engine + background service
//! - [`platform`] Win32 probes (foreground process, idle, session state)
//! - [`registry`] application definitions and process matching
//! - [`store`]    local SQLite persistence
//! - [`startup`]  launch-at-login registration
//! - [`browser_sign_in`] waits for the website to sign the app in
//! - [`settings`] user settings
//! - `commands`, `tray`, `window_manager`, `app_state`: the Tauri shell

pub mod browser_sign_in;
pub mod cloud;
pub mod error;
pub mod platform;
pub mod registry;
pub mod settings;
pub mod startup;
pub mod store;
pub mod tracker;
pub mod workspace_link;

mod app_state;
mod commands;
mod tray;
mod window_manager;

use std::sync::{Arc, RwLock};

use tauri::{AppHandle, Emitter, Manager, RunEvent};
use tauri_plugin_notification::NotificationExt;

use crate::app_state::AppState;
use crate::cloud::account::AccountManager;
use crate::cloud::api::{LiveInterval, RemoteApi};
use crate::cloud::credentials::{CredentialStore, MemoryCredentialStore, WindowsCredentialStore};
use crate::cloud::ledger::SyncLedger;
use crate::cloud::sync::{SyncCommand, SyncCore, SyncHandle, SyncSettings};
use crate::registry::Registry;
use crate::settings::Settings;
use crate::startup::StartupConfig;
use crate::store::Store;
use crate::tracker::service::{
    self, CurrentInterval, SystemClock, TrackerCommand, TrackerCore, TrackerDeps, TrackerObserver,
    TrackerState, TrackerStatus,
};

/// Database file inside the app data directory (`%APPDATA%\com.studiopulse.desktop`).
pub const DATABASE_FILE: &str = "studio-pulse.sqlite3";
/// Tracker poll period.
const POLL_MS: u64 = 1_000;

/// Bridges tracker callbacks to Tauri events, the tray, notifications and the sync service.
struct ShellObserver {
    app: AppHandle,
    settings: Arc<RwLock<Settings>>,
    sync: SyncHandle,
}

impl ShellObserver {
    fn notifications_enabled(&self) -> bool {
        match self.settings.read() {
            Ok(s) => s.tracking.notifications,
            Err(poisoned) => poisoned.into_inner().tracking.notifications,
        }
    }
}

impl TrackerObserver for ShellObserver {
    fn status_changed(&self, status: &TrackerStatus) {
        tray::update(&self.app, status);
        let _ = self.app.emit(commands::EVENT_TRACKER_STATUS, status);
        self.sync.send(SyncCommand::Recording(
            status.current.as_ref().map(live_interval),
        ));
    }

    fn events_changed(&self) {
        let at = store::iso_from_ms(chrono::Utc::now().timestamp_millis());
        let _ = self.app.emit(
            commands::EVENT_EVENTS_CHANGED,
            serde_json::json!({ "at": at }),
        );
        // New or closed intervals may be ready to upload (debounced by the sync thread).
        self.sync.send(SyncCommand::Kick);
    }

    fn auto_resumed(&self) {
        if self.notifications_enabled() {
            notify(&self.app, "Tracking resumed", "Your timed pause has ended.");
        }
    }
}

fn live_interval(current: &CurrentInterval) -> LiveInterval {
    LiveInterval {
        entry_id: current.event_id.clone(),
        application_id: current.application_id.clone(),
        application_name: current.application_name.clone(),
        kind: current.kind,
        started_at: current.started_at.clone(),
    }
}

fn notify(app: &AppHandle, title: &str, body: &str) {
    if let Err(err) = app.notification().builder().title(title).body(body).show() {
        log::debug!("notification failed: {err}");
    }
}

/// `%APPDATA%\com.studiopulse.desktop`. Development builds honour `STUDIO_PULSE_DATA_DIR` so
/// end-to-end tests never touch a real installation's data; release builds ignore it.
fn data_directory(app: &tauri::App) -> tauri::Result<std::path::PathBuf> {
    if cfg!(debug_assertions) {
        if let Some(dir) = std::env::var_os("STUDIO_PULSE_DATA_DIR").filter(|d| !d.is_empty()) {
            return Ok(std::path::PathBuf::from(dir));
        }
    }
    app.path().app_data_dir()
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// A small xorshift generator for backoff jitter (no cryptographic use).
fn jitter_source() -> Box<dyn FnMut() -> f64 + Send> {
    let mut state = (now_ms() as u64) | 1;
    Box::new(move || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state >> 11) as f64 / (1u64 << 53) as f64
    })
}

/// Phase 2A: the account manager and the sync thread. Without a valid Supabase configuration, or
/// without the website's address, both
/// still exist (state `notConfigured` / phase `disabled`) so the UI can explain why.
fn start_cloud(
    app: &AppHandle,
    store: &Arc<Store>,
    device_id: &str,
) -> std::io::Result<(Arc<AccountManager>, SyncHandle)> {
    let config = cloud::config::with_website(
        cloud::config::load(),
        workspace_link::configured_base().as_deref(),
    );
    let (api, credentials): (Option<Arc<dyn RemoteApi>>, Arc<dyn CredentialStore>) = match &config {
        Ok(cfg) => match cloud::http::SupabaseHttp::new(cfg.clone()) {
            Ok(http) => (
                Some(Arc::new(http) as Arc<dyn RemoteApi>),
                Arc::new(WindowsCredentialStore::new(&cfg.project_ref())),
            ),
            Err(err) => {
                log::error!("could not create the Supabase client: {err}");
                (None, Arc::new(MemoryCredentialStore::default()))
            }
        },
        Err(err) => {
            log::info!("sync disabled: {err}");
            (None, Arc::new(MemoryCredentialStore::default()))
        }
    };
    let ledger: Arc<dyn SyncLedger> = store.clone();
    let account = Arc::new(AccountManager::new(
        config,
        api.clone(),
        credentials,
        Arc::clone(&ledger),
        Box::new(now_ms),
    ));

    let core = SyncCore::new(
        ledger,
        Arc::clone(&account),
        api,
        SyncSettings::default(),
        Box::new(now_ms),
        jitter_source(),
    )
    .sharing_as(device_id);
    let sync_app = app.clone();
    let sync = cloud::sync::spawn(
        core,
        Box::new(move |overview| {
            let _ = sync_app.emit(commands::EVENT_SYNC_STATUS, overview);
        }),
    )?;

    let account_app = app.clone();
    let account_sync = sync.clone();
    account.set_observer(Box::new(move |status| {
        let _ = account_app.emit(commands::EVENT_ACCOUNT_CHANGED, status);
        account_sync.send(SyncCommand::AccountChanged);
    }));

    // Restoring the session may wait on the network: never on the startup path.
    let restoring = Arc::clone(&account);
    std::thread::Builder::new()
        .name("studio-pulse-account-restore".into())
        .spawn(move || restoring.restore())?;

    Ok((account, sync))
}

/// Open the store, recover, build the tracker, tray and windows. Runs inside Tauri's `setup`.
fn initialise(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    window_manager::create_main(&handle)?;
    let data_dir = data_directory(app)?;
    std::fs::create_dir_all(&data_dir)?;
    let store = Arc::new(Store::open(&data_dir.join(DATABASE_FILE))?);
    let device_id = store.device_id()?;
    let seeded = store.seed_default_applications()?;
    let settings = store.load_settings()?;
    let recovery = store
        .recover_open_intervals(i64::from(settings.tracking.minimum_interval_seconds) * 1_000)?;
    log::info!(
        "Studio Pulse {} starting (schema {}, {} built-in app(s) added, {} with refreshed matchers, recovered {} / discarded {} unfinished interval(s))",
        app.package_info().version,
        store.schema_version()?,
        seeded.added,
        seeded.refreshed,
        recovery.closed,
        recovery.discarded
    );

    // Read after seeding, so the tracker starts with the refreshed matchers.
    let registry = Arc::new(RwLock::new(Registry::new(store.list_applications()?)));
    let settings_lock = Arc::new(RwLock::new(settings.clone()));
    let launched_at_login = startup::launched_at_login(std::env::args());

    // The tray must exist before the tracker publishes its first status.
    let tray_state = tray::create(&handle)?;
    app.manage(tray_state);

    let (account, sync) = start_cloud(&handle, &store, &device_id)?;

    let core = TrackerCore::new(TrackerDeps {
        store: Arc::clone(&store),
        probe: platform::create_probe(),
        clock: Box::new(SystemClock::new()),
        registry: Arc::clone(&registry),
        settings: Arc::clone(&settings_lock),
        device_id: device_id.clone(),
        own_pid: std::process::id(),
        observer: Box::new(ShellObserver {
            app: handle.clone(),
            settings: Arc::clone(&settings_lock),
            sync: sync.clone(),
        }),
    })?;
    let initial_status = core.status();
    let tracker = service::spawn(core, POLL_MS)?;
    tray::update(&handle, &initial_status);

    app.manage(AppState {
        store,
        tracker,
        settings: settings_lock,
        registry,
        device_id,
        startup: StartupConfig::default(),
        launched_at_login,
        data_dir,
        account,
        browser_sign_in: Default::default(),
        sync,
    });

    window_manager::apply_theme(&handle, settings.general.theme);
    let view = window_manager::startup_view(&settings, launched_at_login);
    window_manager::apply_startup_view(&handle, view);

    if launched_at_login && settings.tracking.notifications && settings.onboarding.completed {
        // Say what is actually happening: a sign-in launch may start paused (a pause kept from
        // the last session, or "Start tracking automatically" off) or with tracking switched off.
        match initial_status.state {
            TrackerState::Paused => notify(
                &handle,
                "Studio Pulse is running",
                "Tracking is paused. Resume from the tray when you're ready.",
            ),
            TrackerState::Disabled | TrackerState::NotStarted => {}
            _ => notify(
                &handle,
                "Studio Pulse is running",
                "Tracking the apps you chose in the background. Pause any time from the tray.",
            ),
        }
    }
    Ok(())
}

/// Tell the user why Studio Pulse cannot start (the window and tray do not exist yet, and
/// release builds have no console). Runs before the process exits.
fn show_fatal_error(err: &dyn std::error::Error) {
    let detail = if err.to_string().contains("newer than this app") {
        "Your Studio Pulse data was saved by a newer version of the app. Install the latest \
         version of Studio Pulse to keep using it; the data has not been changed."
            .to_string()
    } else {
        format!("{err}")
    };
    let text = format!(
        "Studio Pulse could not start.\n\n{detail}\n\nYour data stays in \
         %APPDATA%\\com.studiopulse.desktop and the log is in \
         %LOCALAPPDATA%\\com.studiopulse.desktop\\logs."
    );
    #[cfg(windows)]
    {
        use windows::core::HSTRING;
        use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
        // SAFETY: both strings are valid, NUL-terminated HSTRINGs that outlive the call; no
        // owner window is needed for a modal error box.
        unsafe {
            MessageBoxW(
                None,
                &HSTRING::from(text),
                &HSTRING::from("Studio Pulse"),
                MB_OK | MB_ICONERROR,
            );
        }
    }
    #[cfg(not(windows))]
    eprintln!("{text}");
}

/// Close the open interval and stop the tracker thread, then stop the sync thread, before the
/// process exits. Pending uploads stay in the local outbox for the next launch.
fn shutdown_tracker(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        if state
            .tracker
            .request(|reply| TrackerCommand::Shutdown { reply })
            .is_none()
        {
            log::warn!("tracker did not confirm shutdown; the last checkpoint will be recovered on next start");
        }
        let (reply, done) = std::sync::mpsc::channel();
        state.sync.send(SyncCommand::Shutdown { reply });
        if done
            .recv_timeout(std::time::Duration::from_secs(3))
            .is_err()
        {
            log::debug!("sync thread did not confirm shutdown");
        }
    }
}

/// Entry point used by `main.rs`.
pub fn run() {
    let log_plugin = tauri_plugin_log::Builder::new()
        .level(log::LevelFilter::Info)
        .targets([
            tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                file_name: Some("studio-pulse".into()),
            }),
            tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
        ])
        .max_file_size(2_000_000)
        .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepOne)
        .build();

    let mut context = tauri::generate_context!();
    if let Some(base) = workspace_link::configured_base() {
        workspace_link::allow_frame(context.config_mut(), &base);
    }

    let app = tauri::Builder::default()
        // Must be registered first: a second launch focuses the running instance and exits.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            window_manager::show_main(app);
        }))
        .plugin(log_plugin)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            if let Err(err) = initialise(app) {
                log::error!("Studio Pulse failed to start: {err}");
                show_fatal_error(err.as_ref());
                // Exit cleanly instead of letting Tauri panic on the setup error.
                std::process::exit(1);
            }
            Ok(())
        })
        .on_window_event(window_manager::handle_main_window_event)
        .invoke_handler(tauri::generate_handler![
            commands::get_tracker_status,
            commands::pause_tracking,
            commands::resume_tracking,
            commands::list_tracking_events,
            commands::get_settings,
            commands::update_settings,
            commands::complete_onboarding,
            commands::get_startup_status,
            commands::set_launch_at_login,
            commands::list_applications,
            commands::save_application,
            commands::delete_application,
            commands::reset_applications,
            commands::list_running_applications,
            commands::pick_executable,
            commands::get_data_summary,
            commands::export_tracking_events,
            commands::delete_tracking_events,
            commands::get_app_info,
            commands::show_main_window,
            commands::hide_indicator,
            commands::quit_app,
            commands::get_account_status,
            commands::start_sign_in,
            commands::sign_out,
            commands::refresh_workspaces,
            commands::create_workspace,
            commands::select_sync_workspace,
            commands::accept_invitation,
            commands::create_invitation,
            commands::create_workspace_pass,
            commands::get_sync_status,
            commands::sync_now,
        ])
        .build(context)
        .expect("error while building Studio Pulse");

    app.run(|app, event| match event {
        // Windows are hidden, not closed, when minimizing to tray. If every window does close,
        // keep running in the tray; explicit quits (`app.exit`) carry an exit code and proceed.
        RunEvent::ExitRequested {
            code: None, api, ..
        } => api.prevent_exit(),
        RunEvent::Exit => shutdown_tracker(app),
        _ => {}
    });
}
