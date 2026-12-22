//! Links from the desktop to the team workspace (`apps/web`, docs/workspace.md).
//!
//! The desktop opens the configured site in a dedicated window with no native capabilities.
//! Only the main tracker may request a route. No URL, credentials, local history or Tauri
//! permissions are shared with the workspace. The system browser is an explicit fallback.

use serde::Deserialize;

/// The build-time variable (debug builds also read it at runtime, like the Supabase settings).
pub const WORKSPACE_URL_ENV: &str = "STUDIO_PULSE_WORKSPACE_URL";

/// Where a link lands in the workspace.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WorkspaceSection {
    Overview,
    Projects,
    Tasks,
    Notes,
    Time,
    Analytics,
    Notifications,
    Automation,
    WorkspaceSettings,
    Security,
}

impl WorkspaceSection {
    /// The workspace's hash route (apps/web/src/lib/router.ts).
    fn route(self) -> &'static str {
        match self {
            Self::Overview => "#/",
            Self::Projects => "#/projects",
            Self::Tasks => "#/tasks",
            Self::Notes => "#/notes",
            Self::Time => "#/time",
            Self::Analytics => "#/analytics",
            Self::Notifications => "#/notifications",
            Self::Automation => "#/automation",
            Self::WorkspaceSettings => "#/settings/workspace",
            Self::Security => "#/settings/security",
        }
    }
}

/// `https://…`, or plain `http://` on this computer only; no credentials, query or fragment. The
/// returned base has no trailing slash.
pub fn validate_base(raw: &str) -> Result<String, &'static str> {
    let url = reqwest::Url::parse(raw.trim()).map_err(|_| "not a URL")?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    match url.scheme() {
        "https" => {}
        "http" if local => {}
        _ => return Err("must be https (or http on localhost)"),
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err("has no host");
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("must not contain credentials");
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("must not contain a query or fragment");
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

/// The configured base URL, if any and valid (an invalid value is logged once and ignored).
pub fn configured_base() -> Option<String> {
    let raw = option_env!("STUDIO_PULSE_WORKSPACE_URL")
        .map(str::to_owned)
        .or_else(|| {
            if cfg!(debug_assertions) {
                std::env::var(WORKSPACE_URL_ENV).ok()
            } else {
                None
            }
        })
        .filter(|value| !value.trim().is_empty())?;
    match validate_base(&raw) {
        Ok(base) => Some(base),
        Err(reason) => {
            log::warn!("{WORKSPACE_URL_ENV} ignored: {reason}");
            None
        }
    }
}

pub fn link(base: &str, section: WorkspaceSection) -> String {
    format!("{base}/{}", section.route())
}

// A dedicated label, absent from both capabilities files. Never navigate this webview
// to the tracker origin or let an external redirect replace the workspace.
const WORKSPACE: &str = "team-workspace";

fn same_site(base: &tauri::Url, next: &tauri::Url) -> bool {
    base.origin() == next.origin() && next.username().is_empty() && next.password().is_none()
}

/// Called off the UI thread because WebView2 window creation blocks on the event loop.
pub fn open_window(app: &tauri::AppHandle, url: &str) -> Result<(), String> {
    use tauri::{webview::NewWindowResponse, Manager, Theme, WebviewUrl, WebviewWindowBuilder};
    let target = tauri::Url::parse(url).map_err(|_| "Invalid team workspace address.")?;
    let failed = |_| "Couldn’t open the workspace window. Try Open in browser.".to_string();
    if let Some(window) = app.get_webview_window(WORKSPACE) {
        // Hash-only navigation keeps the workspace session and active React app intact.
        window.navigate(target).map_err(failed)?;
        window.unminimize().map_err(failed)?;
        window.show().map_err(failed)?;
        return window.set_focus().map_err(failed);
    }
    WebviewWindowBuilder::new(app, WORKSPACE, WebviewUrl::External(target.clone()))
        .title("Studio Pulse — Workspace")
        .inner_size(1240.0, 820.0)
        .min_inner_size(760.0, 540.0)
        .center()
        .theme(Some(Theme::Dark))
        .background_color(tauri::window::Color(15, 4, 18, 255))
        .disable_drag_drop_handler()
        .on_navigation(move |next| same_site(&target, next))
        // Project resources use ordinary HTTPS links in a separate WebView2 popup.
        // No ShellExecute or native permissions are available to the site.
        .on_new_window(|next, _| {
            if next.scheme() == "https" && next.username().is_empty() && next.password().is_none() {
                NewWindowResponse::Allow
            } else {
                NewWindowResponse::Deny
            }
        })
        .build()
        .map(|_| ())
        .map_err(failed)
}

/// Open `url` (a validated workspace link) in the default browser.
#[cfg(windows)]
pub fn open_in_browser(url: &str) -> Result<(), String> {
    use windows::core::{w, HSTRING, PCWSTR};
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let target = HSTRING::from(url);
    // SAFETY: every pointer is a NUL-terminated UTF-16 string that outlives the call; the other
    // arguments are null. ShellExecuteW copies what it needs.
    let result = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            &target,
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    // Values above 32 mean success (documented HINSTANCE convention).
    if result.0 as isize > 32 {
        Ok(())
    } else {
        Err(format!(
            "Windows could not open the browser (code {})",
            result.0 as isize
        ))
    }
}

#[cfg(not(windows))]
pub fn open_in_browser(_url: &str) -> Result<(), String> {
    Err("opening the browser is only implemented on Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_https_and_local_http() {
        assert_eq!(
            validate_base("https://studio.example.com/").as_deref(),
            Ok("https://studio.example.com")
        );
        assert_eq!(
            validate_base(" https://studio.example.com/team/ ").as_deref(),
            Ok("https://studio.example.com/team")
        );
        assert_eq!(
            validate_base("http://localhost:5180").as_deref(),
            Ok("http://localhost:5180")
        );
        assert_eq!(
            validate_base("http://127.0.0.1:5180/").as_deref(),
            Ok("http://127.0.0.1:5180")
        );
    }

    #[test]
    fn refuses_anything_else() {
        for bad in [
            "",
            "studio.example.com",
            "http://studio.example.com",
            "ftp://studio.example.com",
            "file:///C:/Windows/System32/calc.exe",
            "javascript:alert(1)",
            "https://user:pass@studio.example.com",
            "https://studio.example.com/?x=1",
            "https://studio.example.com/#/tasks",
            "C:\\Windows\\System32\\calc.exe",
        ] {
            assert!(validate_base(bad).is_err(), "{bad} should be refused");
        }
    }

    #[test]
    fn links_are_the_base_plus_a_fixed_route() {
        let base = "https://studio.example.com";
        assert_eq!(
            link(base, WorkspaceSection::Overview),
            "https://studio.example.com/#/"
        );
        assert_eq!(
            link(base, WorkspaceSection::Tasks),
            "https://studio.example.com/#/tasks"
        );
        assert_eq!(
            link(base, WorkspaceSection::Projects),
            "https://studio.example.com/#/projects"
        );
        assert_eq!(
            link(base, WorkspaceSection::Notes),
            "https://studio.example.com/#/notes"
        );
        assert_eq!(
            link(base, WorkspaceSection::Time),
            "https://studio.example.com/#/time"
        );
    }

    #[test]
    fn workspace_navigation_is_pinned_to_the_configured_origin() {
        let base = tauri::Url::parse("https://studio.example.com/#/").unwrap();
        assert!(same_site(&base, &base.join("#/tasks").unwrap()));
        for next in [
            "https://studio.example.com.example.org",
            "https://studio.example.com:3000/",
            "http://studio.example.com",
            "https://user@studio.example.com",
            "http://tauri.localhost/",
            "tauri://localhost/",
            "file:///C:/",
        ] {
            assert!(
                !same_site(&base, &tauri::Url::parse(next).unwrap()),
                "{next}"
            );
        }
    }

    #[test]
    fn workspace_tools_use_fixed_routes() {
        for (name, route) in [
            ("analytics", "analytics"),
            ("notifications", "notifications"),
            ("automation", "automation"),
            ("workspaceSettings", "settings/workspace"),
            ("security", "settings/security"),
        ] {
            let section = serde_json::from_value(serde_json::json!(name)).unwrap();
            assert_eq!(
                link("https://studio.example.com", section),
                format!("https://studio.example.com/#/{route}")
            );
        }
    }

    #[test]
    fn sections_deserialize_from_camel_case_only() {
        assert_eq!(
            serde_json::from_str::<WorkspaceSection>("\"tasks\"").unwrap(),
            WorkspaceSection::Tasks
        );
        assert!(serde_json::from_str::<WorkspaceSection>("\"https://evil.example\"").is_err());
    }
}
