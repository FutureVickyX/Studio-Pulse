//! Signing in with the browser: the app waits on this computer for the website's answer. The
//! browser's side is a plain socket here, so each request is exactly what the test says.

use std::io::{Read, Write};
use std::net::{Shutdown, TcpStream};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use studio_pulse_lib::browser_sign_in::BrowserSignIn;

const SITE: &str = "https://pulse.example.com";
const TOKEN: &str = "refresh-token-from-the-website";

/// One wait for the browser, and the tokens that were handed over.
struct Door {
    sign_in: BrowserSignIn,
    link: String,
    port: u16,
    state: String,
    received: Arc<Mutex<Vec<String>>>,
}

fn open_for(wait: Duration, accepted: bool) -> Door {
    let sign_in = BrowserSignIn::new(wait);
    let received = Arc::new(Mutex::new(Vec::new()));
    let link = begin(&sign_in, &received, accepted);
    let (port, state) = parts(&link);
    Door {
        sign_in,
        link,
        port,
        state,
        received,
    }
}

fn open() -> Door {
    open_for(Duration::from_secs(60), true)
}

fn begin(sign_in: &BrowserSignIn, received: &Arc<Mutex<Vec<String>>>, accepted: bool) -> String {
    let received = Arc::clone(received);
    sign_in
        .begin(SITE, move |token| {
            received.lock().unwrap().push(token.to_owned());
            accepted
        })
        .expect("listen on this computer")
}

fn parts(link: &str) -> (u16, String) {
    let rest = link
        .strip_prefix("https://pulse.example.com/#/app/")
        .expect("a page of the website");
    let parts: Vec<&str> = rest.split('/').collect();
    assert_eq!(parts.len(), 3, "port, secret and deadline");
    (parts[0].parse().expect("a port"), parts[1].to_owned())
}

/// Until when the page may ask for the password: seconds from now.
fn seconds_left(link: &str) -> i64 {
    let until: i64 = link.rsplit('/').next().unwrap().parse().expect("seconds");
    let now = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap();
    until - i64::try_from(now.as_secs()).unwrap()
}

impl Door {
    fn request(&self, line: &str, headers: &[(&str, &str)], body: &str) -> String {
        let mut text = format!("{line} HTTP/1.1\r\n");
        for (name, value) in headers {
            text.push_str(&format!("{name}: {value}\r\n"));
        }
        text.push_str(&format!("Content-Length: {}\r\n\r\n{body}", body.len()));
        self.send(text.as_bytes())
    }

    /// Everything that comes back; empty when the connection is refused or cut.
    fn send(&self, bytes: &[u8]) -> String {
        let Ok(mut stream) = TcpStream::connect(("127.0.0.1", self.port)) else {
            return String::new();
        };
        stream
            .set_read_timeout(Some(Duration::from_secs(8)))
            .unwrap();
        let _ = stream.write_all(bytes);
        let mut answer = Vec::new();
        let _ = stream.read_to_end(&mut answer);
        let _ = stream.shutdown(Shutdown::Both);
        String::from_utf8_lossy(&answer).into_owned()
    }

    fn host(&self) -> String {
        format!("127.0.0.1:{}", self.port)
    }

    /// As a browser posts the website's form.
    fn answer(&self, state: &str, token: &str) -> String {
        self.request(
            "POST /",
            &[
                ("Host", &self.host()),
                ("Origin", "null"),
                ("Content-Type", "application/x-www-form-urlencoded"),
            ],
            &format!("state={state}&token={token}"),
        )
    }

    fn received(&self) -> Vec<String> {
        self.received.lock().unwrap().clone()
    }
}

#[test]
fn the_website_answers_once_and_the_tab_goes_back_to_it() {
    let door = open();
    assert!(door.port >= 1024);
    assert_eq!(door.state.len(), 64);
    assert!(door
        .state
        .bytes()
        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));

    let answer = door.answer(&door.state, TOKEN);
    assert!(answer.starts_with("HTTP/1.1 303 "), "{answer}");
    assert!(
        answer.contains("\r\nLocation: https://pulse.example.com/#/app/done\r\n"),
        "{answer}"
    );
    assert!(answer.contains("\r\nCache-Control: no-store\r\n"));
    assert!(!answer.contains(TOKEN));
    assert_eq!(door.received(), [TOKEN]);

    // The same answer again, as from a reloaded tab, reaches nobody.
    assert!(!door.answer(&door.state, TOKEN).contains("303"));
    assert_eq!(door.received(), [TOKEN]);
}

#[test]
fn a_sign_in_the_app_could_not_use_says_so_in_the_tab() {
    let door = open_for(Duration::from_secs(60), false);
    let answer = door.answer(&door.state, TOKEN);
    assert!(
        answer.contains("\r\nLocation: https://pulse.example.com/#/app/failed\r\n"),
        "{answer}"
    );
}

#[test]
fn what_is_typed_in_a_form_arrives_as_it_was() {
    let door = open();
    door.answer(&door.state, "a%2Bb%2F%3D-_.");
    assert_eq!(door.received(), ["a+b/=-_."]);
}

#[test]
fn anybody_else_is_refused_and_the_wait_goes_on() {
    let door = open();
    let host = door.host();
    let form = ("Content-Type", "application/x-www-form-urlencoded");
    let good = format!("state={}&token={TOKEN}", door.state);
    let own = ("Host", host.as_str());

    let refused = [
        // Another website, guessing or without the secret.
        door.answer(&"0".repeat(64), TOKEN),
        door.answer("", TOKEN),
        door.request("POST /", &[own, form], &format!("token={TOKEN}")),
        // Even with it: only the workspace's own page may send it.
        door.request(
            "POST /",
            &[own, ("Origin", "https://evil.example"), form],
            &good,
        ),
        // A name that was pointed at this computer.
        door.request("POST /", &[("Host", "evil.example"), form], &good),
        door.request("POST /", &[form], &good),
        // Not the form's request.
        door.request(&format!("GET /?{good}"), &[own], ""),
        door.request("POST /other", &[own, form], &good),
        door.request("OPTIONS /", &[own], ""),
        door.request("POST /", &[own, ("Content-Type", "text/plain")], &good),
        // Nothing usable as a sign-in.
        door.answer(&door.state, ""),
        door.answer(&door.state, "with%0Aa+line"),
        door.answer(&door.state, &"t".repeat(5_000)),
        // Too much, or not HTTP at all.
        door.request("POST /", &[own, form], &"x".repeat(200_000)),
        door.send(b"\r\n\r\n"),
        door.send(b"\xff\xfe\x00\x01\r\n\r\n"),
    ];
    for (index, answer) in refused.iter().enumerate() {
        assert!(!answer.contains("303"), "{index}: {answer}");
        assert!(!answer.contains(&door.state), "{index}");
        // Another site must not be able to read, or even notice, more than a refusal.
        assert!(
            !answer.to_ascii_lowercase().contains("access-control-allow"),
            "{index}"
        );
    }
    assert_eq!(door.received(), Vec::<String>::new());

    let answer = door.request("POST /", &[own, ("Origin", SITE), form], &good);
    assert!(answer.contains("/#/app/done"), "{answer}");
    assert_eq!(door.received(), [TOKEN]);
}

#[test]
fn a_connection_that_says_nothing_holds_nobody_up() {
    let door = open();
    // Browsers open spare connections; a stuck one must not delay the answer.
    let _silent: Vec<TcpStream> = (0..3)
        .map(|_| TcpStream::connect(("127.0.0.1", door.port)).unwrap())
        .collect();
    let started = Instant::now();
    assert!(door.answer(&door.state, TOKEN).contains("/#/app/done"));
    assert!(started.elapsed() < Duration::from_secs(2));
}

#[test]
fn asking_twice_waits_once_and_signing_in_again_starts_over() {
    let door = open();
    let again = begin(&door.sign_in, &door.received, true);
    assert_eq!(parts(&again), parts(&door.link), "either tab works");
    door.answer(&door.state, TOKEN);

    let next = begin(&door.sign_in, &door.received, true);
    assert_ne!(parts(&next).1, door.state, "a used secret never comes back");
}

#[test]
fn the_page_knows_until_when_the_app_waits() {
    assert!((58..=60).contains(&seconds_left(&open().link)));
}

#[test]
fn asking_again_starts_the_time_over() {
    let door = open_for(Duration::from_millis(2_500), true);
    std::thread::sleep(Duration::from_millis(1_500));
    let again = begin(&door.sign_in, &door.received, true);
    assert!(
        seconds_left(&again) > seconds_left(&door.link),
        "the new tab has all of it"
    );
    std::thread::sleep(Duration::from_millis(1_500));
    assert!(door.answer(&door.state, TOKEN).contains("/#/app/done"));
}

#[test]
fn nobody_waits_for_ever() {
    let door = open_for(Duration::from_millis(300), true);
    std::thread::sleep(Duration::from_millis(900));
    assert!(TcpStream::connect(("127.0.0.1", door.port)).is_err());
    assert_eq!(door.received(), Vec::<String>::new());
    let next = begin(&door.sign_in, &door.received, true);
    assert_ne!(parts(&next).1, door.state, "a new wait has a new secret");
}
