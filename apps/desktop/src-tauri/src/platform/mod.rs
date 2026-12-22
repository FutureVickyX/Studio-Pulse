//! OS-dependent probes. Only this module talks to Win32 for tracking purposes.
//!
//! Privacy boundary: the probe returns the foreground process image (file name and path) and the
//! time since the last input event. Only when the user turns on terminal detection, and only
//! while a terminal (or a console program named like an enabled tool) is in front, it also reads
//! the running-process list (process ids, parent ids and image file names), the creation time of
//! the process in front and of each process started from it, and, for a process whose name could
//! be an enabled tool, its image path and its program file's header (console or windowed;
//! `tracker::terminal`). It never reads window titles, window contents, command lines,
//! keystrokes or clipboard data. Names and paths are used in memory for registry matching and
//! never stored with records or logged.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

use serde::Serialize;

use crate::tracker::SessionState;

#[cfg(windows)]
mod win32;

/// The process that owns a window.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessInfo {
    pub pid: u32,
    /// Image file name, e.g. `Photoshop.exe`.
    pub exe_name: String,
    /// Full image path, e.g. `C:\Program Files\Adobe\Adobe Photoshop 2025\Photoshop.exe`.
    pub exe_path: String,
}

/// One row of the running-process list: what a process snapshot reports without opening the
/// process. Used in memory by terminal detection only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessEntry {
    pub pid: u32,
    /// The process that created this one. Windows does not update it when the parent exits, so
    /// the pid may since have been reused (terminal detection checks creation times).
    pub parent_pid: u32,
    /// Image file name, e.g. `claude.exe`.
    pub exe_name: String,
}

/// System observations needed by the tracker. Implementations must be cheap: the tracker calls
/// the first three methods once per second. The process methods below them are called only by
/// opt-in terminal detection (see `tracker::terminal` for when); they default to "not
/// available" so probes that do not support it need not implement them.
pub trait SystemProbe: Send {
    /// The process owning the foreground window. Returns `None` when there is no foreground window
    /// or the process can't be queried. `ApplicationFrameHost.exe` (UWP host) is resolved to the
    /// hosted app's process, and the ghost window Windows shows for a hung app (owned by dwm.exe)
    /// to the hung app's process, so a freeze is not reported as a switch away from the app.
    fn foreground_process(&mut self) -> Option<ProcessInfo>;

    /// Milliseconds since the last keyboard or mouse input, system-wide (`GetLastInputInfo`), or
    /// `None` if the query failed.
    fn idle_ms(&mut self) -> Option<u64>;

    /// Lock screen, screen saver or disconnected session. Returns `Unknown` if the query failed.
    fn session_state(&mut self) -> SessionState;

    /// Every running process's id, parent id and image file name, from one snapshot, or `None`
    /// if the snapshot failed or the platform does not support it.
    fn process_table(&mut self) -> Option<Vec<ProcessEntry>> {
        None
    }

    /// Creation time of `pid` (FILETIME ticks on Windows), or `None` if it cannot be opened
    /// (exited, protected, or elevated while Studio Pulse is not).
    fn process_created(&mut self, pid: u32) -> Option<u64> {
        let _ = pid;
        None
    }

    /// Full image path of `pid`, only if it is still the process created at `created`.
    fn process_image_path(&mut self, pid: u32, created: u64) -> Option<String> {
        let _ = (pid, created);
        None
    }

    /// Whether the program file at `path` is a console program (see [`is_console_image`]), or
    /// `None` if that cannot be told.
    fn image_is_console(&mut self, path: &str) -> Option<bool> {
        let _ = path;
        None
    }
}

/// `IMAGE_SUBSYSTEM_WINDOWS_CUI`: the PE optional header's subsystem for a console program.
const IMAGE_SUBSYSTEM_WINDOWS_CUI: u16 = 3;

/// Whether the program file at `path` is a console program: its PE header names the Windows
/// console subsystem, as for `claude.exe` or `codex.exe`. `Some(false)` for any other image (a
/// windowed app such as the Claude desktop app); `None` when the file cannot be read or is not
/// a PE image. Reads the file's headers only (at most a few hundred bytes); never runs it.
pub fn is_console_image(path: &str) -> Option<bool> {
    let file = File::open(path).ok()?;
    pe_subsystem(file).map(|subsystem| subsystem == IMAGE_SUBSYSTEM_WINDOWS_CUI)
}

/// The `Subsystem` field of a PE image's optional header, or `None` when `image` is not a PE
/// image. Layout: the DOS header's `e_lfanew` (offset 0x3C) points to `PE\0\0`, a 20-byte COFF
/// header (`SizeOfOptionalHeader` at offset 16), then the optional header, whose `Subsystem` is
/// at offset 68 in both PE32 and PE32+.
fn pe_subsystem(mut image: impl Read + Seek) -> Option<u16> {
    const SUBSYSTEM_OFFSET: usize = 68;
    let mut dos = [0_u8; 64];
    image.read_exact(&mut dos).ok()?;
    if dos[..2] != *b"MZ" {
        return None;
    }
    let e_lfanew = u32::from_le_bytes([dos[0x3C], dos[0x3D], dos[0x3E], dos[0x3F]]);
    image.seek(SeekFrom::Start(u64::from(e_lfanew))).ok()?;
    // Signature (4) + COFF header (20) + optional header up to and including `Subsystem`.
    let mut header = [0_u8; 24 + SUBSYSTEM_OFFSET + 2];
    image.read_exact(&mut header).ok()?;
    if header[..4] != *b"PE\0\0" {
        return None;
    }
    let optional_size = usize::from(u16::from_le_bytes([header[20], header[21]]));
    let magic = u16::from_le_bytes([header[24], header[25]]);
    // 0x10B: PE32; 0x20B: PE32+.
    if optional_size < SUBSYSTEM_OFFSET + 2 || !matches!(magic, 0x10B | 0x20B) {
        return None;
    }
    let at = 24 + SUBSYSTEM_OFFSET;
    Some(u16::from_le_bytes([header[at], header[at + 1]]))
}

/// Platform probe for the current OS.
pub fn create_probe() -> Box<dyn SystemProbe> {
    #[cfg(windows)]
    {
        Box::new(win32::Win32Probe::new())
    }
    #[cfg(not(windows))]
    {
        Box::new(UnsupportedProbe)
    }
}

/// Processes that currently own a visible, unowned top-level window, de-duplicated by image path
/// and sorted by exe name. Used only by the "add application" picker.
pub fn running_applications() -> Vec<ProcessInfo> {
    #[cfg(windows)]
    {
        win32::running_applications()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

/// Image name and path of the process `pid`, or `None` if it has exited, is protected, or runs
/// elevated while we do not. Reads only the image path; never window titles or process memory.
pub fn process_info(pid: u32) -> Option<ProcessInfo> {
    #[cfg(windows)]
    {
        win32::process_info(pid)
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
        None
    }
}

/// The file-name component of an image path (`C:\Apps\Figma.exe` → `Figma.exe`). Accepts both
/// `\` and `/` separators so it behaves the same on every OS; returns the whole input when it
/// contains no separator.
pub fn exe_name_from_path(path: &str) -> &str {
    path.rsplit(['\\', '/']).next().unwrap_or(path)
}

/// Stand-in for non-Windows builds so the pure modules and their tests compile anywhere.
/// Studio Pulse does not claim tracking support on other platforms.
#[cfg(not(windows))]
pub struct UnsupportedProbe;

#[cfg(not(windows))]
impl SystemProbe for UnsupportedProbe {
    fn foreground_process(&mut self) -> Option<ProcessInfo> {
        None
    }

    fn idle_ms(&mut self) -> Option<u64> {
        None
    }

    fn session_state(&mut self) -> SessionState {
        SessionState::Unknown
    }
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;

    /// A minimal PE image: DOS header pointing at offset 0x80, `PE\0\0`, a COFF header and an
    /// optional header of `optional_size` bytes with `magic` and `subsystem`.
    fn pe_image(magic: u16, subsystem: u16, optional_size: u16) -> Vec<u8> {
        let mut image = vec![0_u8; 0x80];
        image[..2].copy_from_slice(b"MZ");
        image[0x3C..0x40].copy_from_slice(&0x80_u32.to_le_bytes());
        image.extend_from_slice(b"PE\0\0");
        let mut coff = [0_u8; 20];
        coff[16..18].copy_from_slice(&optional_size.to_le_bytes());
        image.extend_from_slice(&coff);
        let mut optional = vec![0_u8; usize::from(optional_size.max(70))];
        optional[..2].copy_from_slice(&magic.to_le_bytes());
        optional[68..70].copy_from_slice(&subsystem.to_le_bytes());
        image.extend_from_slice(&optional);
        image
    }

    #[test]
    fn the_pe_subsystem_tells_console_programs_from_windowed_ones() {
        // PE32+ console (a 64-bit CLI) and PE32 windowed (a 32-bit GUI app).
        assert_eq!(pe_subsystem(Cursor::new(pe_image(0x20B, 3, 240))), Some(3));
        assert_eq!(pe_subsystem(Cursor::new(pe_image(0x10B, 2, 224))), Some(2));
        // Not a PE image: no MZ, no PE signature, unknown magic, optional header too short,
        // truncated, `e_lfanew` past the end.
        let mut no_mz = pe_image(0x20B, 3, 240);
        no_mz[0] = b'X';
        assert_eq!(pe_subsystem(Cursor::new(no_mz)), None);
        let mut no_pe = pe_image(0x20B, 3, 240);
        no_pe[0x80] = b'X';
        assert_eq!(pe_subsystem(Cursor::new(no_pe)), None);
        assert_eq!(pe_subsystem(Cursor::new(pe_image(0x107, 3, 240))), None);
        assert_eq!(pe_subsystem(Cursor::new(pe_image(0x20B, 3, 60))), None);
        let truncated = pe_image(0x20B, 3, 240)[..0x80 + 60].to_vec();
        assert_eq!(pe_subsystem(Cursor::new(truncated)), None);
        let mut far = pe_image(0x20B, 3, 240);
        far[0x3C..0x40].copy_from_slice(&0x00FF_FFFF_u32.to_le_bytes());
        assert_eq!(pe_subsystem(Cursor::new(far)), None);
        assert_eq!(pe_subsystem(Cursor::new(Vec::new())), None);
    }

    #[test]
    fn a_missing_program_file_is_not_known_to_be_a_console_program() {
        assert_eq!(
            is_console_image(r"C:\definitely\not\here\studio-pulse-missing.exe"),
            None
        );
    }

    /// The test binary itself is a console program.
    #[cfg(windows)]
    #[test]
    fn this_test_binary_is_a_console_program() {
        let exe = std::env::current_exe().expect("current exe");
        assert_eq!(is_console_image(exe.to_str().unwrap()), Some(true));
    }

    #[test]
    fn exe_name_is_the_last_path_component() {
        assert_eq!(
            exe_name_from_path(r"C:\Program Files\Adobe\Photoshop.exe"),
            "Photoshop.exe"
        );
        assert_eq!(exe_name_from_path("C:/tools/blender.exe"), "blender.exe");
        assert_eq!(exe_name_from_path("Figma.exe"), "Figma.exe");
        assert_eq!(exe_name_from_path(r"\\?\C:\a\b c\Code.exe"), "Code.exe");
        assert_eq!(exe_name_from_path(""), "");
    }
}
