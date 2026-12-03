//! What KDE Plasma's window manager (KWin) knows about the windows, on
//! Wayland, where no app may look at the windows of the others.
//!
//! KWin runs JavaScript scripts that see every window. A script is loaded
//! through KWin's D-Bus scripting interface (as `kdotool` does), and reports
//! back by calling a method of an object this app exports on the session bus.
//! Only calls from KWin itself are accepted. The script stays loaded until
//! its `Script` drops; a script left behind by a crash is replaced the next
//! time, by name.
//!
//! In the Flatpak this needs `--talk-name=org.kde.KWin`, and the script file
//! must be where KWin can read it: the app's folder of `XDG_RUNTIME_DIR`,
//! which the sandbox shares with the host at the same path.

use gio::{glib, prelude::*};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::Duration,
};

const KWIN: &str = "org.kde.KWin";
const SCRIPTING_PATH: &str = "/Scripting";
const SCRIPTING: &str = "org.kde.kwin.Scripting";
const SCRIPT: &str = "org.kde.kwin.Script";
const DBUS: &str = "org.freedesktop.DBus";
const DBUS_PATH: &str = "/org/freedesktop/DBus";

/// The object the scripts call: `Report(s json)`.
const PATH: &str = "/dev/noxxie/KWin";
const INTERFACE: &str = "dev.noxxie.KWin";
const INTROSPECTION: &str = r#"<node>
  <interface name="dev.noxxie.KWin">
    <method name="Report"><arg type="s" name="json" direction="in"/></method>
  </interface>
</node>"#;

/// In the script's source, replaced by what the script calls.
const SERVICE_SLOT: &str = "__SERVICE__";
const PATH_SLOT: &str = "__PATH__";
const INTERFACE_SLOT: &str = "__INTERFACE__";

/// Longest report accepted from a script.
const MAX_REPORT: usize = 256 * 1024;
const TIMEOUT_MS: i32 = 5_000;

/// Whether KWin is on the session bus (a Plasma session). Blocks up to a second.
pub fn available() -> bool {
    let Ok(bus) = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE) else {
        return false;
    };
    bus.call_sync(
        Some(DBUS),
        DBUS_PATH,
        DBUS,
        "NameHasOwner",
        Some(&(KWIN,).to_variant()),
        Some(glib::VariantTy::new("(b)").expect("valid type")),
        gio::DBusCallFlags::NONE,
        1_000,
        gio::Cancellable::NONE,
    )
    .ok()
    .and_then(|reply| reply.child_value(0).get::<bool>())
    .unwrap_or(false)
}

/// A script loaded in KWin; dropping it unloads it.
pub struct Script {
    stop: Arc<AtomicBool>,
    /// The thread's own context, to wake it up when the script drops.
    context: glib::MainContext,
    thread: Option<JoinHandle<()>>,
}

impl Drop for Script {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        // Also stops a thread that has not blocked yet: its next wait returns at once.
        self.context.wakeup();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

type OnReport = Box<dyn Fn(String) + Send>;

/// Loads `source` in KWin as `name` and runs it; every report it sends
/// arrives on `on_report`, on a thread of this module, until the `Script`
/// drops. `source` calls `callDBus(__SERVICE__, __PATH__, __INTERFACE__,
/// "Report", json)`.
pub fn start(name: String, source: String, on_report: OnReport) -> Result<Script, String> {
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    let context = glib::MainContext::new();
    let own = context.clone();
    let (ready_tx, ready_rx) = mpsc::sync_channel(1);
    let thread = thread::Builder::new()
        .name("noxxie-kwin".into())
        .spawn(move || run(name, source, on_report, flag, own, ready_tx))
        .map_err(|error| error.to_string())?;
    let mut script = Script {
        stop,
        context,
        thread: Some(thread),
    };
    match ready_rx.recv() {
        Ok(Ok(())) => Ok(script),
        Ok(Err(error)) => Err(error),
        Err(_) => {
            script.thread.take();
            Err("kwin_script_failed".into())
        }
    }
}

/// Runs a script that reports once, and returns that report.
pub fn ask(name: String, source: String, timeout: Duration) -> Result<String, String> {
    let (tx, rx) = mpsc::channel();
    let _script = start(
        name,
        source,
        Box::new(move |report| {
            let _ = tx.send(report);
        }),
    )?;
    rx.recv_timeout(timeout)
        .map_err(|_| "kwin_no_answer".to_string())
}

fn run(
    name: String,
    source: String,
    on_report: OnReport,
    stop: Arc<AtomicBool>,
    context: glib::MainContext,
    ready: mpsc::SyncSender<Result<(), String>>,
) {
    let _ = context.with_thread_default(|| {
        let loaded = match load(&name, &source, on_report) {
            Ok(loaded) => loaded,
            Err(error) => {
                eprintln!("noxxie: kwin script {name}: {error}");
                // Frees the object's handlers, if it was registered.
                while context.iteration(false) {}
                let _ = ready.send(Err("kwin_script_failed".into()));
                return;
            }
        };
        let _ = ready.send(Ok(()));
        // Sleeps until a D-Bus message or the wakeup from `Drop`, instead of
        // polling every few milliseconds.
        while !stop.load(Ordering::Relaxed) {
            context.iteration(true);
        }
        unload(&loaded.connection, &name);
        loaded
            .connection
            .unregister_object(loaded.registration)
            .ok();
        // GDBus frees the object's handlers from this context: let it,
        // before the context goes away.
        while context.iteration(false) {}
        let _ = std::fs::remove_file(&loaded.file);
    });
}

struct Loaded {
    connection: gio::DBusConnection,
    registration: gio::RegistrationId,
    file: PathBuf,
}

/// A connection of our own, so its calls arrive on this thread's context.
fn connect() -> Result<gio::DBusConnection, String> {
    let address = gio::dbus_address_get_for_bus_sync(gio::BusType::Session, gio::Cancellable::NONE)
        .map_err(|error| error.to_string())?;
    gio::DBusConnection::for_address_sync(
        &address,
        gio::DBusConnectionFlags::AUTHENTICATION_CLIENT
            | gio::DBusConnectionFlags::MESSAGE_BUS_CONNECTION,
        None,
        gio::Cancellable::NONE,
    )
    .map_err(|error| error.to_string())
}

fn call(
    connection: &gio::DBusConnection,
    destination: &str,
    path: &str,
    interface: &str,
    method: &str,
    parameters: glib::Variant,
) -> Result<glib::Variant, String> {
    connection
        .call_sync(
            Some(destination),
            path,
            interface,
            method,
            Some(&parameters),
            None,
            gio::DBusCallFlags::NONE,
            TIMEOUT_MS,
            gio::Cancellable::NONE,
        )
        .map_err(|error| error.to_string())
}

fn unload(connection: &gio::DBusConnection, name: &str) {
    let _ = call(
        connection,
        KWIN,
        SCRIPTING_PATH,
        SCRIPTING,
        "unloadScript",
        (name,).to_variant(),
    );
}

/// Where KWin can read the script: the app's runtime folder, shared with the
/// host inside the Flatpak.
fn script_dir() -> Result<PathBuf, String> {
    let runtime = std::env::var_os("XDG_RUNTIME_DIR").ok_or("XDG_RUNTIME_DIR unset")?;
    let mut dir = PathBuf::from(runtime);
    if let Some(app) = std::env::var_os("FLATPAK_ID") {
        dir.push("app");
        dir.push(app);
    }
    Ok(dir)
}

/// The script's source with what it calls filled in.
pub fn fill(source: &str, service: &str) -> String {
    let quote = |text: &str| serde_json::to_string(text).unwrap_or_default();
    source
        .replace(SERVICE_SLOT, &quote(service))
        .replace(PATH_SLOT, &quote(PATH))
        .replace(INTERFACE_SLOT, &quote(INTERFACE))
}

fn load(name: &str, source: &str, on_report: OnReport) -> Result<Loaded, String> {
    let connection = connect()?;
    let service = connection
        .unique_name()
        .ok_or("no unique name on the session bus")?
        .to_string();
    // Only KWin may report.
    let kwin = call(
        &connection,
        DBUS,
        DBUS_PATH,
        DBUS,
        "GetNameOwner",
        (KWIN,).to_variant(),
    )?
    .child_value(0)
    .str()
    .map(str::to_owned)
    .ok_or("KWin has no owner")?;
    let node = gio::DBusNodeInfo::for_xml(INTROSPECTION).map_err(|error| error.to_string())?;
    let interface = node
        .lookup_interface(INTERFACE)
        .ok_or("introspection without the interface")?;
    // The callbacks must be Sync; they only ever run on this thread.
    let on_report = Mutex::new(on_report);
    let registration = connection
        .register_object(
            PATH,
            &interface,
            move |_, sender, _, _, method, parameters, invocation| {
                if sender != kwin || method != "Report" {
                    invocation.return_dbus_error("org.freedesktop.DBus.Error.AccessDenied", "");
                    return;
                }
                let report = parameters.child_value(0).str().map(str::to_owned);
                invocation.return_value(None);
                if let Some(report) = report.filter(|report| report.len() <= MAX_REPORT) {
                    let on_report = on_report
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    on_report(report);
                }
            },
            |_, _, _, _, _| ().to_variant(),
            |_, _, _, _, _, _| false,
        )
        .map_err(|error| error.to_string())?;
    let loaded = (|| -> Result<PathBuf, String> {
        let dir = script_dir()?;
        std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
        let file = dir.join(format!("{name}.js"));
        std::fs::write(&file, fill(source, &service)).map_err(|error| error.to_string())?;
        let path = file.to_str().ok_or("script path is not UTF-8")?;
        // One left behind (a crash) under the same name.
        unload(&connection, name);
        let id = call(
            &connection,
            KWIN,
            SCRIPTING_PATH,
            SCRIPTING,
            "loadScript",
            (path, name).to_variant(),
        )?
        .child_value(0)
        .get::<i32>()
        .ok_or("loadScript without an id")?;
        if id < 0 {
            return Err("KWin refused the script".into());
        }
        // Plasma 6 names the script's object /Scripting/Script<id>; Plasma 5, /<id>.
        let ran = call(
            &connection,
            KWIN,
            &format!("{SCRIPTING_PATH}/Script{id}"),
            SCRIPT,
            "run",
            ().to_variant(),
        )
        .or_else(|_| {
            call(
                &connection,
                KWIN,
                &format!("/{id}"),
                SCRIPT,
                "run",
                ().to_variant(),
            )
        });
        if let Err(error) = ran {
            unload(&connection, name);
            return Err(error);
        }
        Ok(file)
    })();
    match loaded {
        Ok(file) => Ok(Loaded {
            connection,
            registration,
            file,
        }),
        Err(error) => {
            connection.unregister_object(registration).ok();
            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scripts_call_back_this_connection() {
        let source = "callDBus(__SERVICE__, __PATH__, __INTERFACE__, \"Report\", x);";
        assert_eq!(
            fill(source, ":1.42"),
            "callDBus(\":1.42\", \"/dev/noxxie/KWin\", \"dev.noxxie.KWin\", \"Report\", x);"
        );
    }
}
