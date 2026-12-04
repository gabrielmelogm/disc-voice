//! The overlay over games in GNOME Shell on Wayland, where no app may know
//! which window is in front nor keep a window above a fullscreen game, and
//! GNOME has no layer-shell. A Shell extension of this app does both
//! (gnome-extension/extension.js): this module installs it, says whether it
//! runs, and talks to it on the session bus (`dev.noxxie.GnomeOverlay`).
//!
//! GNOME loads a newly installed extension only in a new session (on
//! Wayland the Shell can't restart): installing it asks the person to log
//! out and back in, then to turn it on, which this app does through
//! `org.gnome.Shell.Extensions`.
//!
//! In the Flatpak this needs `--talk-name=dev.noxxie.GnomeOverlay`,
//! `--talk-name=org.gnome.Shell.Extensions` and write access to the
//! extension's own folder in `~/.local/share/gnome-shell/extensions`.

use gio::{glib, prelude::*};
use serde::Serialize;
use std::path::PathBuf;

pub const UUID: &str = "noxxie-overlay@noxxie.dev";
/// The extension's `VERSION` (and `version` in its metadata): an older one
/// running is updated.
pub const VERSION: u32 = 2;

const NAME: &str = "dev.noxxie.GnomeOverlay";
const PATH: &str = "/dev/noxxie/GnomeOverlay";
const INTERFACE: &str = "dev.noxxie.GnomeOverlay";

const EXTENSIONS: &str = "org.gnome.Shell.Extensions";
const EXTENSIONS_PATH: &str = "/org/gnome/Shell/Extensions";

const DBUS: &str = "org.freedesktop.DBus";
const DBUS_PATH: &str = "/org/freedesktop/DBus";

const METADATA: &str = include_str!("../gnome-extension/metadata.json");
const SOURCE: &str = include_str!("../gnome-extension/extension.js");

/// Longest answer accepted from the extension.
const MAX_REPLY: usize = 256 * 1024;
const TIMEOUT_MS: i32 = 1_000;

/// Where the extension stands, for the settings.
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Setup {
    /// Runs, in this version: the overlay works.
    Ready,
    /// Not installed.
    Missing,
    /// Installed (or updated) after the session started: GNOME loads it
    /// only after logging out and back in.
    Relogin,
    /// Installed and loaded, but off.
    Disabled,
    /// GNOME refused it (an error, or a GNOME version it doesn't declare).
    Error,
}

/// The extension's state in `GetExtensionInfo` (GNOME 45+: `ENABLED`/`ACTIVE`
/// is 1, `DISABLED`/`INACTIVE` 2, `ERROR` 3, `OUT_OF_DATE` 4, `INITIALIZED` 6).
fn setup_of(running: Option<u32>, known: Option<(u32, u32)>, installed: Option<u32>) -> Setup {
    if running.is_some_and(|version| version >= VERSION) {
        return Setup::Ready;
    }
    match (known, installed) {
        // Not on disk: whatever the Shell remembers, it must be installed.
        (_, None) => Setup::Missing,
        // On disk but unknown to this session, or newer than what runs.
        (None, Some(_)) => Setup::Relogin,
        (Some((_, version)), Some(installed)) if version < installed => Setup::Relogin,
        (Some(_), Some(installed)) if installed < VERSION => Setup::Missing,
        (Some((3 | 4, _)), _) => Setup::Error,
        // Loaded and on, yet not answering: it starts with the session.
        (Some((1, _)), _) => Setup::Relogin,
        (Some(_), _) => Setup::Disabled,
    }
}

fn bus() -> Option<gio::DBusConnection> {
    gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).ok()
}

fn call(
    destination: &str,
    path: &str,
    interface: &str,
    method: &str,
    parameters: Option<glib::Variant>,
    reply: &str,
) -> Result<glib::Variant, String> {
    let bus = bus().ok_or("no session bus")?;
    bus.call_sync(
        Some(destination),
        path,
        interface,
        method,
        parameters.as_ref(),
        Some(glib::VariantTy::new(reply).map_err(|error| error.to_string())?),
        gio::DBusCallFlags::NONE,
        TIMEOUT_MS,
        gio::Cancellable::NONE,
    )
    .map_err(|error| error.to_string())
}

fn has_owner(name: &str) -> bool {
    call(
        DBUS,
        DBUS_PATH,
        DBUS,
        "NameHasOwner",
        Some((name,).to_variant()),
        "(b)",
    )
    .ok()
    .and_then(|reply| reply.child_value(0).get::<bool>())
    .unwrap_or(false)
}

/// Whether this is a GNOME Shell session.
pub fn running() -> bool {
    let desktop = std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default();
    desktop
        .split(':')
        .any(|name| name.eq_ignore_ascii_case("GNOME"))
        || has_owner(EXTENSIONS)
}

fn call_extension(
    method: &str,
    parameters: Option<glib::Variant>,
    reply: &str,
) -> Result<glib::Variant, String> {
    call(NAME, PATH, INTERFACE, method, parameters, reply)
}

/// The version of the extension running, if it does.
fn running_version() -> Option<u32> {
    if !has_owner(NAME) {
        return None;
    }
    call_extension("Version", None, "(u)")
        .ok()
        .and_then(|reply| reply.child_value(0).get::<u32>())
}

/// What this session's Shell knows of the extension: its state and version
/// (D-Bus doubles, small whole numbers).
fn known() -> Option<(u32, u32)> {
    let reply = call(
        EXTENSIONS,
        EXTENSIONS_PATH,
        EXTENSIONS,
        "GetExtensionInfo",
        Some((UUID,).to_variant()),
        "(a{sv})",
    )
    .ok()?;
    let info = glib::VariantDict::new(Some(&reply.child_value(0)));
    // An unknown extension comes back as an empty dictionary.
    let state = info.lookup::<f64>("state").ok().flatten()?;
    let version = info.lookup::<f64>("version").ok().flatten().unwrap_or(0.0);
    Some((state as u32, version as u32))
}

/// The extension's folder in the person's data folder. Inside the Flatpak,
/// `XDG_DATA_HOME` is the app's own: the Shell reads the host's.
fn folder() -> Option<PathBuf> {
    let home = || std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share"));
    let data = if std::env::var_os("FLATPAK_ID").is_some() {
        home()?
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .or_else(home)?
    };
    Some(data.join("gnome-shell/extensions").join(UUID))
}

/// The version in the metadata on disk.
fn installed_version() -> Option<u32> {
    let metadata = std::fs::read_to_string(folder()?.join("metadata.json")).ok()?;
    metadata_version(&metadata)
}

fn metadata_version(metadata: &str) -> Option<u32> {
    serde_json::from_str::<serde_json::Value>(metadata)
        .ok()?
        .get("version")?
        .as_u64()
        .and_then(|version| u32::try_from(version).ok())
}

/// Where the extension stands. Blocks on D-Bus, up to a few seconds.
pub fn setup() -> Setup {
    setup_of(running_version(), known(), installed_version())
}

/// Writes the extension to its folder and asks GNOME to turn it on (which
/// works once a new session loaded it).
pub fn install() -> Result<Setup, String> {
    let folder = folder().ok_or("no home folder")?;
    std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    std::fs::write(folder.join("metadata.json"), METADATA).map_err(|error| error.to_string())?;
    std::fs::write(folder.join("extension.js"), SOURCE).map_err(|error| error.to_string())?;
    let _ = enable();
    Ok(setup())
}

/// Turns the extension on, when this session's Shell loaded it.
pub fn enable() -> Result<Setup, String> {
    let enabled = call(
        EXTENSIONS,
        EXTENSIONS_PATH,
        EXTENSIONS,
        "EnableExtension",
        Some((UUID,).to_variant()),
        "(b)",
    )?
    .child_value(0)
    .get::<bool>()
    .unwrap_or(false);
    if !enabled {
        return Err("gnome_extension_not_enabled".into());
    }
    // The Shell enables it on its own loop: it answers a moment later.
    for _ in 0..10 {
        if running_version().is_some() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    Ok(setup())
}

fn string_reply(method: &str) -> Option<String> {
    call_extension(method, None, "(s)")
        .ok()?
        .child_value(0)
        .str()
        .filter(|json| json.len() <= MAX_REPLY)
        .map(str::to_owned)
}

/// The focused window, as the extension reports it (game_overlay.rs, `wm::Report`).
pub fn active() -> Option<String> {
    string_reply("Active")
}

/// The open windows, as the extension lists them (`wm::App`).
pub fn windows() -> Option<String> {
    string_reply("Windows")
}

/// Names the overlay's window (by its title) for the extension to keep above everything.
pub fn track(title: &str) -> Result<(), String> {
    call_extension("Track", Some((title,).to_variant()), "()").map(|_| ())
}

/// Puts the overlay's window over the game's monitor (logical pixels).
pub fn place(rect: crate::game_overlay::Rect) -> Result<(), String> {
    call_extension(
        "Place",
        Some((rect.x, rect.y, rect.width, rect.height).to_variant()),
        "()",
    )
    .map(|_| ())
}

pub fn untrack() {
    let _ = call_extension("Untrack", None, "()");
}

/// The overlay takes the focus and the mouse, or gives them back to the game.
pub fn interactive(on: bool) -> Result<(), String> {
    call_extension("SetInteractive", Some((on,).to_variant()), "()").map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_metadata_matches_this_version() {
        assert_eq!(metadata_version(METADATA), Some(VERSION));
        let metadata: serde_json::Value = serde_json::from_str(METADATA).unwrap();
        assert_eq!(metadata["uuid"], UUID);
        assert!(SOURCE.contains(&format!("const VERSION = {VERSION};")));
        assert!(SOURCE.contains(&format!("const BUS_NAME = '{NAME}';")));
        assert!(SOURCE.contains(&format!("const OBJECT_PATH = '{PATH}';")));
    }

    #[test]
    fn running_in_this_version_is_ready() {
        assert_eq!(
            setup_of(Some(VERSION), Some((1, VERSION)), Some(VERSION)),
            Setup::Ready
        );
    }

    #[test]
    fn missing_until_written_to_disk() {
        assert_eq!(setup_of(None, None, None), Setup::Missing);
        // Removed by hand: the Shell still remembers it.
        assert_eq!(setup_of(None, Some((2, 1)), None), Setup::Missing);
    }

    #[test]
    fn a_new_session_loads_what_was_written() {
        assert_eq!(setup_of(None, None, Some(VERSION)), Setup::Relogin);
        // An update written over an older version that still runs.
        assert_eq!(
            setup_of(Some(0), Some((1, 0)), Some(VERSION)),
            Setup::Relogin
        );
    }

    #[test]
    fn an_older_version_on_disk_is_installed_again() {
        assert_eq!(setup_of(Some(0), Some((1, 0)), Some(0)), Setup::Missing);
    }

    #[test]
    fn loaded_but_off_or_refused() {
        assert_eq!(
            setup_of(None, Some((2, VERSION)), Some(VERSION)),
            Setup::Disabled
        );
        assert_eq!(
            setup_of(None, Some((6, VERSION)), Some(VERSION)),
            Setup::Disabled
        );
        assert_eq!(
            setup_of(None, Some((3, VERSION)), Some(VERSION)),
            Setup::Error
        );
        assert_eq!(
            setup_of(None, Some((4, VERSION)), Some(VERSION)),
            Setup::Error
        );
    }
}
