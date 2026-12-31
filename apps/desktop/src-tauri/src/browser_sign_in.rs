//! Signing in with the browser, as RFC 8252 describes for apps: the website opens in the default
//! browser, the person signs in there, and the page posts the new session to this computer, where
//! the app is waiting for it. The app never sees the password (docs/architecture.md §7).
//!
//! Anything on this computer, and any website in the browser, can knock while the app waits. So it
//! listens on the loopback address only, for a while, and takes one answer: the one carrying the
//! secret that was in the opened link. Without that, a website could sign the app in as somebody else.

use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use tauri::Url;

/// Long enough to create an account and confirm its address.
const WAIT: Duration = Duration::from_secs(15 * 60);
const POLL: Duration = Duration::from_millis(50);
/// A whole request, however slowly it arrives.
const REQUEST_TIME: Duration = Duration::from_secs(5);
/// Other local sites' cookies come along, as cookies don't tell ports apart.
const MAX_HEAD: usize = 64 * 1024;
const MAX_BODY: usize = 8 * 1024;
const MAX_TOKEN: usize = 4 * 1024;
const MAX_CONNECTIONS: usize = 16;

struct Waiting {
    port: u16,
    state: String,
    until: Instant,
}

pub struct BrowserSignIn {
    wait: Duration,
    waiting: Arc<Mutex<Option<Waiting>>>,
}

impl Default for BrowserSignIn {
    fn default() -> Self {
        Self::new(WAIT)
    }
}

impl BrowserSignIn {
    pub fn new(wait: Duration) -> Self {
        Self {
            wait,
            waiting: Arc::default(),
        }
    }

    /// Wait for the website at `site` (no trailing slash) and return the address to open there.
    /// `finish` gets the session's refresh token and says whether the app is signed in with it.
    /// Already waiting: the time starts over, and every tab opened for it works.
    pub fn begin(
        &self,
        site: &str,
        finish: impl Fn(&str) -> bool + Send + Sync + 'static,
    ) -> std::io::Result<String> {
        let mut waiting = lock(&self.waiting);
        let until = Instant::now() + self.wait;
        if let Some(current) = waiting.as_mut().filter(|w| Instant::now() < w.until) {
            current.until = until;
            return Ok(link(site, current, self.wait));
        }

        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        // 244 random bits from the system.
        let state = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let door = Arc::new(Door {
            port,
            site: site.to_owned(),
            waiting: Arc::clone(&self.waiting),
            finish: Box::new(finish),
        });
        std::thread::Builder::new()
            .name("studio-pulse-browser-sign-in".into())
            .spawn(move || door.listen(&listener))?;
        let current = waiting.insert(Waiting { port, state, until });
        Ok(link(site, current, self.wait))
    }
}

/// The page to open. It knows until when, because it must not ask for a password that nobody waits
/// for any more: another program could have the port by then.
fn link(site: &str, waiting: &Waiting, wait: Duration) -> String {
    let until = (SystemTime::now() + wait)
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |since| since.as_secs());
    format!("{site}/#/app/{}/{}/{until}", waiting.port, waiting.state)
}

struct Door {
    port: u16,
    site: String,
    waiting: Arc<Mutex<Option<Waiting>>>,
    finish: Box<dyn Fn(&str) -> bool + Send + Sync>,
}

impl Door {
    /// Until somebody has signed in or the time is over; the port closes with it.
    fn listen(self: Arc<Self>, listener: &TcpListener) {
        let open = Arc::new(AtomicUsize::new(0));
        while self.still_waiting() {
            let Ok((stream, _)) = listener.accept() else {
                std::thread::sleep(POLL);
                continue;
            };
            // Browsers open spare connections that say nothing: each has its own thread.
            if open.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
                open.fetch_sub(1, Ordering::SeqCst);
                continue;
            }
            let (door, open) = (Arc::clone(&self), Arc::clone(&open));
            std::thread::spawn(move || {
                door.answer(stream);
                open.fetch_sub(1, Ordering::SeqCst);
            });
        }
    }

    fn still_waiting(&self) -> bool {
        let mut waiting = lock(&self.waiting);
        match waiting.as_ref() {
            Some(current) if current.port == self.port => {
                let on_time = Instant::now() < current.until;
                if !on_time {
                    *waiting = None;
                }
                on_time
            }
            _ => false,
        }
    }

    fn answer(&self, mut stream: TcpStream) {
        let token = read_request(&mut stream).and_then(|request| self.accept(&request));
        let response = match token {
            Some(token) => {
                let step = if (self.finish)(&token) {
                    "done"
                } else {
                    "failed"
                };
                format!(
                    "HTTP/1.1 303 See Other\r\nLocation: {}/#/app/{step}\r\n",
                    self.site
                )
            }
            None => "HTTP/1.1 404 Not Found\r\n".to_owned(),
        };
        let _ = stream.set_write_timeout(Some(REQUEST_TIME));
        let _ = write!(
            stream,
            "{response}Cache-Control: no-store\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
    }

    /// The refresh token, when this is the website's answer. It ends the wait, so it is taken once.
    fn accept(&self, request: &Request) -> Option<String> {
        let own = format!("127.0.0.1:{}", self.port);
        let site = Url::parse(&self.site).ok()?.origin().ascii_serialization();
        // The website sends no referrer, which makes browsers say `null` here.
        let from_site = request
            .header("origin")
            .is_none_or(|origin| origin == "null" || origin == site);
        let is_form = request
            .header("content-type")
            .is_some_and(|kind| kind.starts_with("application/x-www-form-urlencoded"));
        if request.line != "POST / HTTP/1.1"
            || request.header("host") != Some(&own)
            || !from_site
            || !is_form
        {
            return None;
        }

        let mut state = String::new();
        let mut token = String::new();
        for (name, value) in Url::parse(&format!("http://form/?{}", request.body))
            .ok()?
            .query_pairs()
        {
            match name.as_ref() {
                "state" => state = value.into_owned(),
                "token" => token = value.into_owned(),
                _ => {}
            }
        }
        let usable = (1..=MAX_TOKEN).contains(&token.len())
            && token.bytes().all(|byte| byte.is_ascii_graphic());
        let mut waiting = lock(&self.waiting);
        let expected = waiting
            .as_ref()
            .filter(|w| w.port == self.port && Instant::now() < w.until)?;
        if !usable || !same(&expected.state, &state) {
            return None;
        }
        *waiting = None;
        Some(token)
    }
}

/// Takes as long for a nearly right secret as for a wrong one.
fn same(expected: &str, given: &str) -> bool {
    expected.len() == given.len()
        && expected
            .bytes()
            .zip(given.bytes())
            .fold(0, |difference, (a, b)| difference | (a ^ b))
            == 0
}

struct Request {
    line: String,
    /// Names in lower case.
    headers: Vec<(String, String)>,
    body: String,
}

impl Request {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(given, _)| given == name)
            .map(|(_, value)| value.as_str())
    }
}

fn read_request(stream: &mut TcpStream) -> Option<Request> {
    // An accepted socket is non-blocking like its listener on Windows.
    stream.set_nonblocking(false).ok()?;
    let until = Instant::now() + REQUEST_TIME;
    let mut received = Vec::new();
    let head = loop {
        if let Some(end) = received.windows(4).position(|four| four == b"\r\n\r\n") {
            break end;
        }
        if received.len() > MAX_HEAD {
            return None;
        }
        read_more(stream, &mut received, until)?;
    };
    let text = std::str::from_utf8(&received[..head]).ok()?;
    let mut lines = text.split("\r\n");
    let line = lines.next()?.to_owned();
    let headers: Vec<(String, String)> = lines
        .filter_map(|line| line.split_once(':'))
        .map(|(name, value)| (name.to_ascii_lowercase(), value.trim().to_owned()))
        .collect();
    let mut request = Request {
        line,
        headers,
        body: String::new(),
    };
    let length: usize = request.header("content-length")?.parse().ok()?;
    if length > MAX_BODY {
        return None;
    }
    let start = head + 4;
    while received.len() < start + length {
        read_more(stream, &mut received, until)?;
    }
    request.body = String::from_utf8(received[start..start + length].to_vec()).ok()?;
    Some(request)
}

fn read_more(stream: &mut TcpStream, received: &mut Vec<u8>, until: Instant) -> Option<()> {
    let left = until.checked_duration_since(Instant::now())?;
    // Zero would mean no limit.
    stream
        .set_read_timeout(Some(left.max(Duration::from_millis(1))))
        .ok()?;
    let mut chunk = [0; 4096];
    match stream.read(&mut chunk) {
        Ok(0) => None,
        Ok(count) => {
            received.extend_from_slice(&chunk[..count]);
            Some(())
        }
        Err(err) if err.kind() == ErrorKind::Interrupted => Some(()),
        Err(_) => None,
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}
