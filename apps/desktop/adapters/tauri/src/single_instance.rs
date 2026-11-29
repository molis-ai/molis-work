//! One desktop per Home (BLIND-04). A second launch for the same `MOLIS_WORK_HOME` asks the running
//! one to bring its main window forward and exits, so there is never a second tray, a second set of
//! global hotkeys or a second clipboard watcher. Isolated QA Homes have their own lock and run side
//! by side.
//!
//! The lock (`flock`) and the wake-up socket live in the user's own temporary directory under a
//! name derived from the Home's path, not in the Home, whose layout is the Host's to register. The
//! socket is private to the user (`0600`) and understands one fixed word, `show`; anything else is
//! read and ignored.
use sha2::{Digest, Sha256};
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::{FileTypeExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::io::AsRawFd;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

const SHOW: &[u8] = b"show\n";

/// Held for the life of the process: dropping it releases the Home to the next launch.
pub(crate) struct Instance {
    _lock: Option<File>,
}

pub(crate) enum Claim {
    First(Instance),
    Running,
}

fn key(home: &Path) -> String {
    let resolved = home.canonicalize().unwrap_or_else(|_| home.to_path_buf());
    let digest = Sha256::digest(resolved.as_os_str().as_encoded_bytes());
    digest[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn lock_path(home: &Path) -> PathBuf {
    std::env::temp_dir().join(format!("molis-work-desktop-{}.lock", key(home)))
}

fn socket_path(home: &Path) -> PathBuf {
    std::env::temp_dir().join(format!("molis-work-desktop-{}.sock", key(home)))
}

/// Takes this Home's lock. A lock that cannot be made at all (an unwritable temporary directory)
/// never stops the desktop from starting.
pub(crate) fn claim(home: &Path) -> Claim {
    let Ok(file) = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(lock_path(home))
    else {
        return Claim::First(Instance { _lock: None });
    };
    // SAFETY: `flock` on a descriptor this function owns; no memory is passed.
    let locked = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0;
    if locked {
        return Claim::First(Instance { _lock: Some(file) });
    }
    match std::io::Error::last_os_error().raw_os_error() {
        Some(code) if code == libc::EWOULDBLOCK => Claim::Running,
        _ => Claim::First(Instance { _lock: None }),
    }
}

/// The second launch: asks the running desktop to show its window, for up to about two seconds
/// while that one may still be starting.
pub(crate) fn ask_running_to_show(home: &Path) -> bool {
    let path = socket_path(home);
    for _ in 0..20 {
        if let Ok(mut stream) = UnixStream::connect(&path) {
            let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
            if stream.write_all(SHOW).is_ok() {
                return true;
            }
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    false
}

fn bind(path: &Path) -> std::io::Result<UnixListener> {
    // Only the lock holder gets here, so a socket file left behind is a previous run's.
    if let Ok(metadata) = std::fs::symlink_metadata(path) {
        if metadata.file_type().is_socket() || metadata.file_type().is_symlink() {
            std::fs::remove_file(path)?;
        } else {
            return Err(std::io::Error::other("not a socket"));
        }
    }
    let listener = UnixListener::bind(path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    Ok(listener)
}

/// Whether one connection asked for the window: exactly the fixed word, read with a short limit.
fn asked_to_show(stream: &mut UnixStream) -> bool {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
    let mut buffer = [0_u8; 8];
    let mut read = 0;
    while read < buffer.len() {
        match stream.read(&mut buffer[read..]) {
            Ok(0) => break,
            Ok(count) => read += count,
            Err(_) => break,
        }
        if buffer[..read].ends_with(b"\n") {
            break;
        }
    }
    &buffer[..read] == SHOW
}

fn serve(listener: UnixListener, show: impl Fn()) {
    for stream in listener.incoming() {
        let Ok(mut stream) = stream else {
            continue;
        };
        if asked_to_show(&mut stream) {
            show();
        }
    }
}

/// The first launch: listens for later launches of the same Home on a thread of its own.
pub(crate) fn listen(home: &Path, show: impl Fn() + Send + 'static) {
    let Ok(listener) = bind(&socket_path(home)) else {
        return;
    };
    let _ = std::thread::Builder::new()
        .name("molis-single-instance".into())
        .spawn(move || serve(listener, show));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    fn scratch(name: &str) -> PathBuf {
        let directory = std::env::temp_dir().join(format!(
            "molis-single-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        directory
    }

    // BLIND-04: one desktop per Home; another Home (an isolated QA Home) is not held back.
    #[test]
    fn blind04_one_desktop_per_home_and_other_homes_run_side_by_side() {
        let home = scratch("home");
        let other = scratch("other");
        let Claim::First(first) = claim(&home) else {
            panic!("first launch holds the Home");
        };
        assert!(matches!(claim(&home), Claim::Running));
        let Claim::First(_other) = claim(&other) else {
            panic!("another Home runs side by side");
        };
        drop(first);
        assert!(matches!(claim(&home), Claim::First(_)), "released on exit");
        let _ = std::fs::remove_file(lock_path(&home));
        let _ = std::fs::remove_file(lock_path(&other));
        std::fs::remove_dir_all(&home).unwrap();
        std::fs::remove_dir_all(&other).unwrap();
    }

    // BLIND-04: a second launch wakes the running one; any other word on the socket does nothing.
    #[test]
    fn blind04_the_socket_answers_only_the_fixed_word() {
        let home = scratch("socket");
        let path = socket_path(&home);
        let listener = bind(&path).unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let shown = Arc::new(AtomicUsize::new(0));
        let counter = shown.clone();
        std::thread::spawn(move || {
            serve(listener, move || {
                counter.fetch_add(1, Ordering::SeqCst);
            })
        });
        for refused in [
            &b"open /etc/passwd\n"[..],
            b"show",
            b"SHOW\n",
            b"show\nshow\n",
        ] {
            let mut stream = UnixStream::connect(&path).unwrap();
            stream.write_all(refused).unwrap();
            drop(stream);
        }
        assert!(ask_running_to_show(&home));
        for _ in 0..50 {
            if shown.load(Ordering::SeqCst) > 0 {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(shown.load(Ordering::SeqCst), 1);
        let _ = std::fs::remove_file(&path);
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn blind04_a_planted_regular_file_is_not_removed_for_the_socket() {
        let home = scratch("planted");
        let path = socket_path(&home);
        std::fs::write(&path, "keep").unwrap();
        assert!(bind(&path).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "keep");
        std::fs::remove_file(&path).unwrap();
        std::fs::remove_dir_all(&home).unwrap();
    }
}
