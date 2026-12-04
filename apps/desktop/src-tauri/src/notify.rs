//! OS notifications with the app's own name and icon, and the sender's avatar.
//!
//! On Windows the notification plugin only names the app when it runs from an install
//! (in `tauri dev` the toast says "Windows PowerShell"), so toasts are sent here: the
//! app ID is registered under HKCU with its display name and icon, and each toast shows
//! the avatar the page drew. On Linux they go straight to the notification server over
//! D-Bus, since the plugin drops the hints that name the app and show the avatar.

use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
    time::SystemTime,
};
use tauri::{AppHandle, Emitter, Manager, Runtime};

#[derive(Deserialize)]
pub struct Avatar {
    /// File name stem: the page derives it from what the image shows.
    key: String,
    /// PNG bytes.
    png: Vec<u8>,
}

/// Where a click on the notification takes the user: the message that raised it.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Target {
    Dm {
        channel_id: String,
        message_id: String,
    },
    Channel {
        server_id: String,
        channel_id: String,
        message_id: String,
    },
}

impl Target {
    /// Reads the page's target; anything malformed is dropped and the notification
    /// only opens the app.
    fn parse(value: serde_json::Value) -> Option<Self> {
        let target: Self = serde_json::from_value(value).ok()?;
        target.valid().then_some(target)
    }

    fn valid(&self) -> bool {
        match self {
            Self::Dm {
                channel_id,
                message_id,
            } => is_uuid(channel_id) && is_message_id(message_id),
            Self::Channel {
                server_id,
                channel_id,
                message_id,
            } => is_uuid(server_id) && is_uuid(channel_id) && is_message_id(message_id),
        }
    }
}

/// Servers and channels are UUIDs: 8-4-4-4-12 hex digits.
fn is_uuid(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, byte)| match i {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

/// Messages are positive 64-bit numbers.
fn is_message_id(id: &str) -> bool {
    (1..=20).contains(&id.len())
        && id.bytes().all(|byte| byte.is_ascii_digit())
        && id.parse::<i64>().is_ok_and(|id| id > 0)
}

/// Brings the app back and, when the notification came from a message, tells the page
/// to open it.
fn open_target<R: Runtime>(app: &AppHandle<R>, target: Option<Target>) {
    crate::tray::show_main(app);
    if let Some(target) = target {
        let _ = app.emit("notification-clicked", target);
    }
}

#[tauri::command]
pub async fn show_notification<R: Runtime>(
    app: AppHandle<R>,
    title: String,
    body: String,
    avatar: Option<Avatar>,
    target: Option<serde_json::Value>,
) -> Result<(), String> {
    let target = target.and_then(Target::parse);
    tauri::async_runtime::spawn_blocking(move || imp::show(&app, &title, &body, avatar, target))
        .await
        .map_err(|error| error.to_string())?
}

/// How many notifications remember where their click goes; the oldest are forgotten.
#[cfg_attr(windows, allow(dead_code))]
const MAX_PENDING: usize = 50;

/// The targets of the notifications on screen, by the ID the notification server gave them.
#[cfg_attr(windows, allow(dead_code))]
#[derive(Default)]
struct Pending(VecDeque<(u32, Target)>);

#[cfg_attr(windows, allow(dead_code))]
impl Pending {
    fn remember(&mut self, id: u32, target: Target) {
        self.forget(id);
        if self.0.len() >= MAX_PENDING {
            self.0.pop_front();
        }
        self.0.push_back((id, target));
    }

    fn take(&mut self, id: u32) -> Option<Target> {
        let index = self.0.iter().position(|(known, _)| *known == id)?;
        self.0.remove(index).map(|(_, target)| target)
    }

    fn forget(&mut self, id: u32) {
        self.0.retain(|(known, _)| *known != id);
    }
}

/// Prepares the OS to show the app's notifications; failures only lose the branding.
pub fn manage<R: Runtime>(app: &tauri::App<R>) {
    imp::register(app.handle());
}

/// Keeps a file name to letters, digits and dashes so the page cannot pick a path.
fn safe_key(key: &str) -> Option<String> {
    let key: String = key
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(64)
        .collect();
    (!key.is_empty()).then_some(key)
}

const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
const MAX_AVATAR_BYTES: usize = 256 * 1024;
const ICON: &[u8] = include_bytes!("../icons/128x128@2x.png");

/// Where the app icon and the avatars are saved. In a Flatpak it is under
/// `~/.var/app/<app id>`, which the notification server outside the sandbox can read.
fn folder<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())?
        .join("notifications");
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

/// Saves the app icon for a notification server that cannot find it by name.
fn icon_file<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let icon = folder(app)?.join("app-icon.png");
    std::fs::write(&icon, ICON).map_err(|error| error.to_string())?;
    Ok(icon)
}

fn avatar_file<R: Runtime>(app: &AppHandle<R>, avatar: Avatar) -> Option<PathBuf> {
    let key = safe_key(&avatar.key)?;
    if avatar.png.len() > MAX_AVATAR_BYTES || !avatar.png.starts_with(PNG_SIGNATURE) {
        return None;
    }
    let dir = folder(app).ok()?;
    let file = dir.join(format!("avatar-{key}.png"));
    // The key names the picture, so a file already there shows the same thing.
    if file.exists() {
        // Marks it as recently used, so pruning keeps it.
        if let Ok(opened) = std::fs::File::options().append(true).open(&file) {
            let _ = opened.set_modified(SystemTime::now());
        }
    } else {
        let partial = file.with_extension("tmp");
        std::fs::write(&partial, &avatar.png).ok()?;
        std::fs::rename(&partial, &file).ok()?;
        prune_avatars(&dir, MAX_AVATARS);
    }
    Some(file)
}

/// How many avatars stay on disk; the least recently shown go first.
const MAX_AVATARS: usize = 100;

/// Deletes the least recently used avatars past `keep`.
fn prune_avatars(dir: &Path, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut avatars: Vec<(SystemTime, PathBuf)> = entries
        .filter_map(Result::ok)
        .filter(|entry| {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            name.starts_with("avatar-") && name.ends_with(".png")
        })
        .map(|entry| {
            let used = entry
                .metadata()
                .and_then(|metadata| metadata.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH);
            (used, entry.path())
        })
        .collect();
    if avatars.len() <= keep {
        return;
    }
    avatars.sort_by_key(|(used, _)| std::cmp::Reverse(*used));
    for (_, path) in avatars.drain(keep..) {
        let _ = std::fs::remove_file(path);
    }
}

#[cfg(windows)]
mod imp {
    use super::{avatar_file, icon_file, open_target, Avatar, Target};
    use tauri::{AppHandle, Runtime};
    use tauri_winrt_notification::{IconCrop, Toast};
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};

    /// Names the app ID (the same one the installer gives its shortcut) and sets its icon.
    pub fn register<R: Runtime>(app: &AppHandle<R>) {
        let result = (|| -> Result<(), String> {
            let icon = icon_file(app)?;
            let path = format!(
                r"Software\Classes\AppUserModelId\{}",
                app.config().identifier
            );
            let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
                .create_subkey(path)
                .map_err(|error| error.to_string())?;
            let name = app
                .config()
                .product_name
                .clone()
                .unwrap_or_else(|| "noxxie".into());
            key.set_value("DisplayName", &name)
                .map_err(|error| error.to_string())?;
            key.set_value("IconUri", &icon.display().to_string())
                .map_err(|error| error.to_string())?;
            Ok(())
        })();
        if let Err(error) = result {
            eprintln!("Não foi possível registrar as notificações: {error}");
        }
    }

    pub fn show<R: Runtime>(
        app: &AppHandle<R>,
        title: &str,
        body: &str,
        avatar: Option<Avatar>,
        target: Option<Target>,
    ) -> Result<(), String> {
        let mut toast = Toast::new(&app.config().identifier)
            .title(title)
            .text1(body)
            // The page plays the app's own sound.
            .sound(None);
        if let Some(file) = avatar.and_then(|avatar| avatar_file(app, avatar)) {
            toast = toast.icon(&file, IconCrop::Circular, title);
        }
        let app = app.clone();
        toast
            .on_activated(move |_| {
                open_target(&app, target.clone());
                Ok(())
            })
            .show()
            .map_err(|error| error.to_string())
    }
}

#[cfg(not(windows))]
mod imp {
    use super::{avatar_file, icon_file, open_target, Avatar, Pending, Target};
    use gio::glib::{ToVariant, Variant, VariantTy};
    use gio::prelude::FileExt;
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    use tauri::{AppHandle, Runtime};
    use tauri_plugin_notification::NotificationExt;

    const BUS_NAME: &str = "org.freedesktop.Notifications";
    const PATH: &str = "/org/freedesktop/Notifications";

    /// Where each notification on screen leads, until it is clicked or closed.
    static PENDING: Mutex<Pending> = Mutex::new(Pending(std::collections::VecDeque::new()));

    fn pending() -> std::sync::MutexGuard<'static, Pending> {
        PENDING
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Listens for clicks on the app's notifications. GDBus delivers the signals on the
    /// main context of the thread that subscribes, so this runs during `setup`, on the
    /// main thread whose loop GTK runs.
    fn listen<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
        let bus = bus()?;
        let clicked = app.clone();
        bus.signal_subscribe(
            Some(BUS_NAME),
            Some(BUS_NAME),
            Some("ActionInvoked"),
            Some(PATH),
            None,
            gio::DBusSignalFlags::NONE,
            move |_, _, _, _, _, parameters| {
                // (u id, s action_key)
                let (Some(id), Some(action)) = (
                    parameters.child_value(0).get::<u32>(),
                    parameters.child_value(1).get::<String>(),
                ) else {
                    return;
                };
                if action != "default" {
                    return;
                }
                // Another app's notification has an ID this app never stored.
                if let Some(target) = pending().take(id) {
                    open_target(&clicked, Some(target));
                }
            },
        );
        bus.signal_subscribe(
            Some(BUS_NAME),
            Some(BUS_NAME),
            Some("NotificationClosed"),
            Some(PATH),
            None,
            gio::DBusSignalFlags::NONE,
            move |_, _, _, _, _, parameters| {
                // (u id, u reason). A click sends ActionInvoked before this, and a closed
                // notification can no longer be clicked.
                if let Some(id) = parameters.child_value(0).get::<u32>() {
                    pending().forget(id);
                }
            },
        );
        Ok(())
    }

    /// The app's icon: a theme icon name, or the path of a PNG.
    static ICON: OnceLock<String> = OnceLock::new();

    /// The name of the app's desktop file and theme icon: the app ID in a Flatpak (its
    /// manifest renames them, and test builds have IDs of their own), the product name
    /// in the .deb and .rpm.
    fn desktop_entry<R: Runtime>(app: &AppHandle<R>) -> String {
        std::env::var("FLATPAK_ID").unwrap_or_else(|_| {
            app.config()
                .product_name
                .clone()
                .unwrap_or_else(|| "noxxie".into())
        })
    }

    /// An AppImage puts no icon in the theme, so it gets the PNG's path.
    pub fn register<R: Runtime>(app: &AppHandle<R>) {
        let icon = std::env::var_os("APPIMAGE")
            .and_then(|_| icon_file(app).ok())
            .map(|file| file.display().to_string())
            .unwrap_or_else(|| desktop_entry(app));
        let _ = ICON.set(icon);
        if let Err(error) = listen(app) {
            eprintln!("Não foi possível ouvir os cliques nas notificações: {error}");
        }
    }

    fn icon<R: Runtime>(app: &AppHandle<R>) -> String {
        ICON.get().cloned().unwrap_or_else(|| desktop_entry(app))
    }

    /// GNOME takes a notification away once the connection that sent it closes, so they
    /// all go on one session bus connection kept for the whole run.
    fn bus() -> Result<&'static gio::DBusConnection, String> {
        static BUS: OnceLock<gio::DBusConnection> = OnceLock::new();
        if let Some(bus) = BUS.get() {
            return Ok(bus);
        }
        let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE)
            .map_err(|error| error.to_string())?;
        Ok(BUS.get_or_init(|| bus))
    }

    /// Sends the notification to the server of the Desktop Notifications Specification.
    fn notify<R: Runtime>(
        app: &AppHandle<R>,
        title: &str,
        body: &str,
        avatar: Option<Avatar>,
        target: Option<Target>,
    ) -> Result<(), String> {
        let mut hints: HashMap<String, Variant> = HashMap::new();
        // Lets the shell show the app's name and icon and open the app on a click.
        hints.insert("desktop-entry".into(), desktop_entry(app).to_variant());
        // The page plays the app's own sound.
        hints.insert("suppress-sound".into(), true.to_variant());
        if let Some(file) = avatar.and_then(|avatar| avatar_file(app, avatar)) {
            let uri = gio::File::for_path(file).uri().to_string();
            hints.insert("image-path".into(), uri.to_variant());
        }
        let name = app
            .config()
            .product_name
            .clone()
            .unwrap_or_else(|| "noxxie".into());
        // The "default" action is a click on the notification itself. Without a target the
        // shell opens the app through `desktop-entry`, as before.
        let actions: Vec<String> = match target {
            Some(_) => vec!["default".into(), String::new()],
            None => Vec::new(),
        };
        let args = (name, 0u32, icon(app), title, body, actions, hints, -1i32).to_variant();
        let reply = bus()?
            .call_sync(
                Some(BUS_NAME),
                PATH,
                BUS_NAME,
                "Notify",
                Some(&args),
                VariantTy::new("(u)").ok(),
                gio::DBusCallFlags::NONE,
                5000,
                gio::Cancellable::NONE,
            )
            .map_err(|error| error.to_string())?;
        if let (Some(id), Some(target)) = (reply.child_value(0).get::<u32>(), target) {
            pending().remember(id, target);
        }
        Ok(())
    }

    pub fn show<R: Runtime>(
        app: &AppHandle<R>,
        title: &str,
        body: &str,
        avatar: Option<Avatar>,
        target: Option<Target>,
    ) -> Result<(), String> {
        let Err(error) = notify(app, title, body, avatar, target) else {
            return Ok(());
        };
        eprintln!("Não foi possível mostrar a notificação pelo D-Bus: {error}");
        app.notification()
            .builder()
            .title(title)
            .body(body)
            .icon(icon(app))
            .show()
            .map_err(|error| error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::{is_message_id, is_uuid, prune_avatars, safe_key, Pending, Target, MAX_PENDING};
    use serde_json::json;
    use std::time::{Duration, SystemTime};

    const SERVER: &str = "0b9f3c1e-6d2a-4f5b-9c8e-1a2b3c4d5e6f";
    const CHANNEL: &str = "7E1D2C3B-4A59-4687-9A0B-C1D2E3F40516";

    fn dm(message_id: &str) -> Target {
        Target::Dm {
            channel_id: CHANNEL.into(),
            message_id: message_id.into(),
        }
    }

    #[test]
    fn uuids_are_checked_digit_by_digit() {
        assert!(is_uuid(SERVER));
        assert!(is_uuid(CHANNEL));
        assert!(!is_uuid(""));
        assert!(!is_uuid(&SERVER[1..]));
        assert!(!is_uuid(&format!("{SERVER}0")));
        assert!(!is_uuid("0b9f3c1e6-d2a-4f5b-9c8e-1a2b3c4d5e6f"));
        assert!(!is_uuid("0b9f3c1e-6d2a-4f5b-9c8e-1a2b3c4d5e6g"));
        assert!(!is_uuid("../../../../../../../../../etc/passw"));
    }

    #[test]
    fn message_ids_are_positive_64_bit_numbers() {
        assert!(is_message_id("1"));
        assert!(is_message_id("9223372036854775807"));
        assert!(!is_message_id("0"));
        assert!(!is_message_id("-5"));
        assert!(!is_message_id("+5"));
        assert!(!is_message_id("12a"));
        assert!(!is_message_id("1\"]"));
        assert!(!is_message_id(""));
        assert!(!is_message_id("9223372036854775808"));
        assert!(!is_message_id("000000000000000000001"));
    }

    #[test]
    fn reads_the_targets_the_page_sends() {
        assert_eq!(
            Target::parse(json!({ "kind": "dm", "channelId": CHANNEL, "messageId": "42" })),
            Some(dm("42"))
        );
        assert_eq!(
            Target::parse(json!({
                "kind": "channel", "serverId": SERVER, "channelId": CHANNEL, "messageId": "7"
            })),
            Some(Target::Channel {
                server_id: SERVER.into(),
                channel_id: CHANNEL.into(),
                message_id: "7".into(),
            })
        );
        // The click event carries the same shape back to the page.
        assert_eq!(
            serde_json::to_value(dm("42")).unwrap(),
            json!({ "kind": "dm", "channelId": CHANNEL, "messageId": "42" })
        );
    }

    #[test]
    fn drops_targets_it_does_not_trust() {
        let bad = [
            json!({ "kind": "file", "channelId": CHANNEL, "messageId": "1" }),
            json!({ "kind": "dm", "channelId": CHANNEL }),
            json!({ "kind": "channel", "channelId": CHANNEL, "messageId": "1" }),
            json!({ "kind": "dm", "channelId": "../evil", "messageId": "1" }),
            json!({ "kind": "dm", "channelId": CHANNEL, "messageId": "1\"] *" }),
            json!({ "kind": "channel", "serverId": "x", "channelId": CHANNEL, "messageId": "1" }),
            json!({ "kind": "dm", "channelId": CHANNEL, "messageId": 1 }),
            json!("dm"),
            json!(null),
        ];
        for value in bad {
            assert_eq!(Target::parse(value.clone()), None, "{value}");
        }
    }

    #[test]
    fn remembers_a_limited_number_of_targets() {
        let mut pending = Pending::default();
        for id in 0..MAX_PENDING as u32 + 5 {
            pending.remember(id, dm(&(id + 1).to_string()));
        }
        assert_eq!(pending.0.len(), MAX_PENDING);
        // The oldest went first.
        assert_eq!(pending.take(0), None);
        assert_eq!(pending.take(5), Some(dm("6")));
        // A target is used once.
        assert_eq!(pending.take(5), None);
        pending.forget(6);
        assert_eq!(pending.take(6), None);
        assert_eq!(pending.take(7), Some(dm("8")));
        // The same ID again replaces its target.
        pending.remember(8, dm("100"));
        assert_eq!(pending.take(8), Some(dm("100")));
        assert_eq!(pending.take(8), None);
    }

    #[test]
    fn keeps_only_the_most_recently_used_avatars() {
        let dir = std::env::temp_dir().join(format!("noxxie-avatars-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let start = SystemTime::now() - Duration::from_secs(100);
        for i in 0..5_u64 {
            let file = dir.join(format!("avatar-{i}.png"));
            std::fs::write(&file, b"png").unwrap();
            let opened = std::fs::File::options().append(true).open(&file).unwrap();
            opened.set_modified(start + Duration::from_secs(i)).unwrap();
        }
        std::fs::write(dir.join("app-icon.png"), b"png").unwrap();
        prune_avatars(&dir, 3);
        let mut left: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        left.sort();
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(
            left,
            [
                "app-icon.png",
                "avatar-2.png",
                "avatar-3.png",
                "avatar-4.png"
            ]
        );
    }

    #[test]
    fn keys_cannot_leave_the_folder() {
        assert_eq!(safe_key("ab12-cd").as_deref(), Some("ab12-cd"));
        assert_eq!(safe_key("../../evil").as_deref(), Some("evil"));
        assert_eq!(safe_key("..\\"), None);
    }
}
