//! One desktop per Home (BLIND-04). A second desktop for the same Home would bring a second tray
//! item, fight over the global shortcuts and put every copied item on the shelf twice.
//!
//! The first desktop holds an exclusive lock on `run/desktop.lock` in its Home for as long as it
//! runs (the system drops it when the process ends, however it ends) and listens on
//! `run/desktop.sock`. A later start for the same Home finds the lock taken, asks the first one
//! over that socket to bring its window forward, and quits before it builds any window or tray.
//! Another Home (an isolated test Home, `MOLIS_WORK_HOME`) has its own lock and runs alongside.
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::os::unix::io::AsRawFd;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

const ACTIVATE: &str = "activate\n";
/// `sun_path` holds 104 bytes on macOS, 108 on Linux.
const SOCKET_PATH_MAX: usize = 103;

/// The lock this desktop holds; dropping it (or the process ending) lets another start.
pub(crate) struct Instance {
    _lock: File,
    socket: PathBuf,
}

pub(crate) enum Start {
    First(Instance),
    /// Another desktop for this Home runs; it has been asked to show its window.
    AlreadyRunning,
}

fn run_dir(home: &Path) -> PathBuf {
    home.join("run")
}

/// Takes this Home's desktop lock, or hands over to the desktop that has it.
pub(crate) fn start(home: &Path) -> std::io::Result<Start> {
    let run = run_dir(home);
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&run)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .mode(0o600)
        .open(run.join("desktop.lock"))?;
    let socket = run.join("desktop.sock");
    // SAFETY: `flock` on a descriptor this function owns; no memory is shared with the call.
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        let error = std::io::Error::last_os_error();
        if error.raw_os_error() != Some(libc::EWOULDBLOCK) {
            return Err(error);
        }
        ask_to_activate(&socket);
        return Ok(Start::AlreadyRunning);
    }
    Ok(Start::First(Instance {
        _lock: lock,
        socket,
    }))
}

fn ask_to_activate(socket: &Path) {
    if let Ok(mut stream) = UnixStream::connect(socket) {
        let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
        let _ = stream.write_all(ACTIVATE.as_bytes());
    }
}

impl Instance {
    /// Listens for later starts of this Home's desktop; `activate` runs for each one. Holding the
    /// lock, this desktop is the only one that may replace the socket file.
    pub(crate) fn listen(&self, activate: impl Fn() + Send + 'static) {
        if self.socket.as_os_str().len() > SOCKET_PATH_MAX {
            eprintln!("Molis Work desktop socket path too long; a second start only quits");
            return;
        }
        let _ = std::fs::remove_file(&self.socket);
        let listener = match UnixListener::bind(&self.socket) {
            Ok(listener) => listener,
            Err(error) => {
                eprintln!("Molis Work desktop socket unavailable: {error}");
                return;
            }
        };
        let _ = std::thread::Builder::new()
            .name("molis-work-single-instance".into())
            .spawn(move || {
                for stream in listener.incoming().flatten() {
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
                    let mut line = String::new();
                    // At most a line's worth is read, so a same-user peer that trickles bytes cannot
                    // hold the loop.
                    if BufReader::new(stream.take(16)).read_line(&mut line).is_ok()
                        && line == ACTIVATE
                    {
                        activate();
                    }
                }
            });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn home() -> PathBuf {
        // Short, so the socket path fits `sun_path` on every system.
        PathBuf::from(format!(
            "/tmp/mw-si-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .subsec_nanos()
        ))
    }

    #[test]
    fn blind04_a_second_start_for_the_same_home_activates_the_first_and_quits() {
        let home = home();
        let Start::First(first) = start(&home).unwrap() else {
            panic!("the first start takes the lock");
        };
        let (shown, seen) = mpsc::channel();
        first.listen(move || {
            let _ = shown.send(());
        });
        assert!(matches!(start(&home).unwrap(), Start::AlreadyRunning));
        seen.recv_timeout(Duration::from_secs(5))
            .expect("the running desktop is asked to show its window");

        let other = home.with_file_name(format!(
            "{}-qa",
            home.file_name().unwrap().to_string_lossy()
        ));
        let Start::First(_isolated) = start(&other).unwrap() else {
            panic!("another Home runs alongside");
        };

        drop(first);
        // Another test of this binary may have started a process while the lock was open: until
        // that child runs its program (which closes the inherited descriptor) it shares the lock,
        // so the lock is free once those starts have finished, not at the very instant of `drop`.
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        let released = loop {
            match start(&home).unwrap() {
                Start::First(_) => break true,
                Start::AlreadyRunning if std::time::Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(10))
                }
                Start::AlreadyRunning => break false,
            }
        };
        assert!(released, "the lock goes with the desktop that held it");
        std::fs::remove_dir_all(&home).unwrap();
        std::fs::remove_dir_all(&other).unwrap();
    }
}
