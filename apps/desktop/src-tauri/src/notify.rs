//! OS notifications with the app's own name and icon, and the sender's avatar.
//!
//! On Windows the notification plugin only names the app when it runs from an install
//! (in `tauri dev` the toast says "Windows PowerShell"), so toasts are sent here: the
//! app ID is registered under HKCU with its display name and icon, and each toast shows
//! the avatar the page drew. On Linux they go straight to the notification server over
//! D-Bus, since the plugin drops the hints that name the app and show the avatar.

use serde::Deserialize;
use std::{
    path::{Path, PathBuf},
    time::SystemTime,
};
use tauri::{AppHandle, Manager, Runtime};

#[derive(Deserialize)]
pub struct Avatar {
    /// File name stem: the page derives it from what the image shows.
    key: String,
    /// PNG bytes.
    png: Vec<u8>,
}

#[tauri::command]
pub async fn show_notification<R: Runtime>(
    app: AppHandle<R>,
    title: String,
    body: String,
    avatar: Option<Avatar>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || imp::show(&app, &title, &body, avatar))
        .await
        .map_err(|error| error.to_string())?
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
    use super::{avatar_file, icon_file, Avatar};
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
                crate::tray::show_main(&app);
                Ok(())
            })
            .show()
            .map_err(|error| error.to_string())
    }
}

#[cfg(not(windows))]
mod imp {
    use super::{avatar_file, icon_file, Avatar};
    use gio::glib::{ToVariant, Variant, VariantTy};
    use gio::prelude::FileExt;
    use std::collections::HashMap;
    use std::sync::OnceLock;
    use tauri::{AppHandle, Runtime};
    use tauri_plugin_notification::NotificationExt;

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
        let actions: Vec<String> = Vec::new();
        let args = (name, 0u32, icon(app), title, body, actions, hints, -1i32).to_variant();
        bus()?
            .call_sync(
                Some("org.freedesktop.Notifications"),
                "/org/freedesktop/Notifications",
                "org.freedesktop.Notifications",
                "Notify",
                Some(&args),
                VariantTy::new("(u)").ok(),
                gio::DBusCallFlags::NONE,
                5000,
                gio::Cancellable::NONE,
            )
            .map(|_| ())
            .map_err(|error| error.to_string())
    }

    pub fn show<R: Runtime>(
        app: &AppHandle<R>,
        title: &str,
        body: &str,
        avatar: Option<Avatar>,
    ) -> Result<(), String> {
        let Err(error) = notify(app, title, body, avatar) else {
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
    use super::{prune_avatars, safe_key};
    use std::time::{Duration, SystemTime};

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
