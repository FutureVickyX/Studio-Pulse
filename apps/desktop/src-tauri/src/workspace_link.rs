//! The team workspace (`apps/web`, docs/workspace.md), which the app's page shows in a frame.
//!
//! It is another site, so no native command answers it: capabilities name only the app's own
//! windows, never a remote address (docs/architecture.md §7). The frame may show the configured
//! site alone, and what the site opens in a new window goes to the person's browser.

use tauri::utils::config::{Config, Csp};
use tauri::Url;

/// The build-time variable (debug builds also read it at runtime, like the Supabase settings).
pub const WORKSPACE_URL_ENV: &str = "STUDIO_PULSE_WORKSPACE_URL";

/// `https://…`, or plain `http://` on this computer only; no credentials, query or fragment. The
/// returned base has no trailing slash.
pub fn validate_base(raw: &str) -> Result<String, &'static str> {
    let url = Url::parse(raw.trim()).map_err(|_| "not a URL")?;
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

/// Lets the app's page show the workspace in a frame, and still no other site.
pub fn allow_frame(config: &mut Config, base: &str) {
    let Ok(url) = Url::parse(base) else { return };
    if let Some(Csp::Policy(policy)) = &mut config.app.security.csp {
        policy.push_str("; frame-src ");
        policy.push_str(&url.origin().ascii_serialization());
    }
}

/// What a page may hand to the browser: a web page over https, or one of the workspace's own (which
/// is on this computer while developing). Anything else could start a program.
fn is_web_page(next: &Url, base: Option<&str>) -> bool {
    let own = base
        .and_then(|base| Url::parse(base).ok())
        .is_some_and(|base| base.origin() == next.origin());
    (next.scheme() == "https" || own) && next.username().is_empty() && next.password().is_none()
}

/// A link that asked for a new window. Off the UI thread, which must not wait for the browser.
pub fn open_outside(next: &Url) {
    let address = next.to_string();
    std::thread::spawn(move || {
        if let Err(error) = open_page(&address) {
            log::warn!("{error}");
        }
    });
}

/// Open a web page in the default browser. Don't call this on the UI thread. The errors don't name
/// the address: it can hold a secret (`browser_sign_in`).
pub fn open_page(address: &str) -> Result<(), String> {
    let allowed =
        Url::parse(address).is_ok_and(|next| is_web_page(&next, configured_base().as_deref()));
    if !allowed {
        return Err("a link that isn't a web page was not opened".into());
    }
    // Trying the app out without a tab appearing (docs/testing.md).
    #[cfg(debug_assertions)]
    if let Some(file) = std::env::var_os("STUDIO_PULSE_OPEN_PAGES_IN_FILE") {
        return std::fs::write(file, address).map_err(|error| error.to_string());
    }
    open_in_browser(address)
}

/// Open `url` (checked by `is_web_page`) in the default browser.
#[cfg(windows)]
fn open_in_browser(url: &str) -> Result<(), String> {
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
fn open_in_browser(_url: &str) -> Result<(), String> {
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

    /// The shipped configuration, so a change to its policy is checked too.
    fn shipped() -> Config {
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap()
    }

    fn policy(config: &Config) -> Vec<String> {
        let policy = config.app.security.csp.as_ref().unwrap().to_string();
        policy
            .split(';')
            .map(|part| part.trim().to_owned())
            .collect()
    }

    #[test]
    fn the_app_shows_only_the_workspace_in_a_frame() {
        let mut config = shipped();
        let before = policy(&config);
        assert!(before.contains(&"default-src 'self'".to_owned()));
        assert!(before.contains(&"frame-ancestors 'none'".to_owned()));
        allow_frame(&mut config, "https://studio.example.com/team");
        let mut after = policy(&config);
        assert_eq!(
            after.pop().as_deref(),
            Some("frame-src https://studio.example.com")
        );
        assert_eq!(after, before);
    }

    #[test]
    fn only_web_pages_go_to_the_browser() {
        let page = |next: &str, base| is_web_page(&Url::parse(next).unwrap(), base);
        let live = Some("https://studio.example.com");
        assert!(page("https://studio.example.com/#/settings/team", live));
        assert!(page("https://www.figma.com/design/abc", live));
        assert!(page("https://www.figma.com/design/abc", None));
        let local = Some("http://localhost:5180");
        assert!(page("http://localhost:5180/#/settings/team", local));
        for refused in [
            "http://studio.example.com/",
            "http://localhost:3000/",
            "https://user:pass@studio.example.com/",
            "file:///C:/Windows/System32/calc.exe",
            "javascript:alert(1)",
            "data:text/html,x",
            "about:blank",
            "ms-settings:privacy",
            "search-ms:query=x",
        ] {
            assert!(!page(refused, live), "{refused}");
            assert!(!page(refused, None), "{refused}");
        }
    }
}
