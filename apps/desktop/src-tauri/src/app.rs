use crate::{
    browser, call, camera, discord_rpc, game_overlay, notify, overlay, pip, ptt, room_chat, screen,
    sounds, tray,
};
use disc_audio::{AudioAction, AudioDevices, AudioEngine, AudioStatus};
use tauri::Manager;

#[tauri::command]
async fn list_audio_devices(engine: tauri::State<'_, AudioEngine>) -> Result<AudioDevices, String> {
    let engine = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || engine.devices())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn get_audio_status(engine: tauri::State<'_, AudioEngine>) -> Result<AudioStatus, String> {
    let engine = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || engine.status())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn audio_action(
    engine: tauri::State<'_, AudioEngine>,
    action: AudioAction,
) -> Result<AudioStatus, String> {
    let engine = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || engine.action(action))
        .await
        .map_err(|error| error.to_string())?
}

/// Saves the theme template in the Downloads folder and shows it in the file
/// manager. The webview ignores `<a download>`, so the file is written here.
///
/// Errors are stable codes the page shows in the app language
/// (`src/lib/nativeError.ts`); the details go to the log.
#[tauri::command]
fn save_theme_template<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    contents: String,
) -> Result<String, String> {
    const MAX_BYTES: usize = 200 * 1024;
    // The app checks the theme again when it is imported; this only keeps
    // the command from writing anything other than a small JSON object.
    if contents.len() > MAX_BYTES || !contents.trim_start().starts_with('{') {
        return Err("theme_template_invalid".into());
    }
    save_json(&app, "tema-noxxie", &contents)
}

/// Saves the copy of the account's data (`GET /api/me/export`) in the
/// Downloads folder and shows it in the file manager, like the theme template.
#[tauri::command]
fn save_data_export<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    contents: String,
) -> Result<String, String> {
    // Everything someone ever wrote fits easily; this only bounds the write.
    const MAX_BYTES: usize = 512 * 1024 * 1024;
    if contents.len() > MAX_BYTES || !contents.trim_start().starts_with('{') {
        return Err("data_export_invalid".into());
    }
    save_json(&app, "noxxie-meus-dados", &contents)
}

/// Writes `{stem}.json` (or `{stem} (2).json`…) in Downloads and reveals it.
fn save_json<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    stem: &str,
    contents: &str,
) -> Result<String, String> {
    let folder = downloads(app)?;
    let mut path = folder.join(format!("{stem}.json"));
    let mut copy = 2;
    while path.exists() {
        path = folder.join(format!("{stem} ({copy}).json"));
        copy += 1;
    }
    std::fs::write(&path, contents).map_err(|error| {
        eprintln!("Não foi possível salvar {stem}.json: {error}");
        "write_failed".to_string()
    })?;
    let _ = tauri_plugin_opener::reveal_item_in_dir(&path);
    Ok(path.display().to_string())
}

/// The Downloads folder (or Documents, where there is none).
fn downloads<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<std::path::PathBuf, String> {
    let paths = app.path();
    paths
        .download_dir()
        .or_else(|_| paths.document_dir())
        .map_err(|_| "downloads_folder_missing".to_string())
}

/// Media that "Fazer download" may save: what the chat shows as an image or video.
const MEDIA_EXTENSIONS: [&str; 8] = ["png", "jpg", "jpeg", "gif", "webp", "avif", "mp4", "webm"];

/// A file name safe for any file system, from the name the chat shows. Only
/// media extensions are kept, so nothing saved here can run as a program.
fn media_file_name(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    // Windows drops trailing dots and spaces; a leading dot would hide the file.
    let cleaned = cleaned.trim().trim_end_matches(['.', ' ']);
    let (stem, extension) = cleaned.rsplit_once('.')?;
    let stem = stem.trim().trim_start_matches('.').trim();
    let extension = extension.to_ascii_lowercase();
    if !MEDIA_EXTENSIONS.contains(&extension.as_str()) {
        return None;
    }
    let stem: String = stem.trim().chars().take(100).collect();
    let stem = if stem.is_empty() {
        "imagem".into()
    } else {
        stem
    };
    Some(format!("{stem}.{extension}"))
}

/// Decodes the `%XX` escapes of `encodeURIComponent`.
fn percent_decode(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = value.get(index + 1..index + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Saves media from the chat ("Fazer download") in the Downloads folder and
/// shows it in the file manager. The body is the file; the `x-file-name`
/// header, its name as `encodeURIComponent` gives it.
#[tauri::command]
fn save_media<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    const MAX_BYTES: usize = 64 * 1024 * 1024;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("file_invalid".into());
    };
    if bytes.is_empty() || bytes.len() > MAX_BYTES {
        return Err("file_invalid".into());
    }
    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|value| value.to_str().ok())
        .and_then(percent_decode)
        .and_then(|name| media_file_name(&name))
        .ok_or("media_only")?;
    let folder = downloads(&app)?;
    let (stem, extension) = name.rsplit_once('.').unwrap_or((&name, ""));
    let mut path = folder.join(&name);
    let mut copy = 2;
    while path.exists() {
        path = folder.join(format!("{stem} ({copy}).{extension}"));
        copy += 1;
    }
    std::fs::write(&path, bytes).map_err(|error| {
        eprintln!("Não foi possível salvar o arquivo: {error}");
        "write_failed".to_string()
    })?;
    let _ = tauri_plugin_opener::reveal_item_in_dir(&path);
    Ok(path.display().to_string())
}

/// Largest image "Copiar imagem" decodes (the chat checks the same before sending it).
const MAX_COPY_PIXELS: u64 = 40_000_000;

/// The width and height a PNG declares in its header, read before decoding it
/// so a small file can't claim a huge image.
fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    const SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
    if bytes.len() < 24 || &bytes[..8] != SIGNATURE || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
    let height = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
    Some((width, height))
}

/// "Copiar imagem" in the chat: the body is a PNG, which goes to the system
/// clipboard. The webviews differ in what `ClipboardItem` takes, so the app
/// writes it itself.
#[tauri::command]
fn copy_image<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    const MAX_BYTES: usize = 64 * 1024 * 1024;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("file_invalid".into());
    };
    if bytes.is_empty() || bytes.len() > MAX_BYTES {
        return Err("file_invalid".into());
    }
    match png_size(bytes) {
        Some((width, height))
            if width > 0
                && height > 0
                && u64::from(width) * u64::from(height) <= MAX_COPY_PIXELS => {}
        _ => return Err("file_invalid".into()),
    }
    let image = tauri::image::Image::from_bytes(bytes).map_err(|error| {
        eprintln!("Imagem inválida para copiar: {error}");
        "file_invalid".to_string()
    })?;
    app.clipboard().write_image(&image).map_err(|error| {
        eprintln!("Não foi possível copiar a imagem: {error}");
        "copy_failed".to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_names_are_safe() {
        assert_eq!(
            media_file_name("Gato dançando.GIF").as_deref(),
            Some("Gato dançando.gif")
        );
        assert_eq!(
            media_file_name("../../etc/foto.png").as_deref(),
            Some("_.._etc_foto.png")
        );
        assert_eq!(media_file_name(".webp").as_deref(), Some("imagem.webp"));
        assert_eq!(media_file_name("script.exe"), None);
        assert_eq!(media_file_name("foto.png.exe"), None);
        assert_eq!(media_file_name("sem extensão"), None);
        assert_eq!(
            percent_decode("Gato%20dan%C3%A7ando.gif").as_deref(),
            Some("Gato dançando.gif")
        );
        assert_eq!(percent_decode("%zz"), None);
    }

    #[test]
    fn png_size_reads_the_header() {
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        png.extend_from_slice(&640u32.to_be_bytes());
        png.extend_from_slice(&480u32.to_be_bytes());
        assert_eq!(png_size(&png), Some((640, 480)));
        assert_eq!(png_size(&png[..20]), None);
        assert_eq!(png_size(b"GIF89a not a png at all...."), None);
    }
}

/// The identifier of the published app; other builds do not update themselves.
const RELEASE_IDENTIFIER: &str = "dev.noxxie.desktop";

/// The update platform of this install (`windows-x86_64`, `linux-x86_64`,
/// `linux-x86_64-flatpak`), as the update manifests name it, or `None` when it
/// cannot update itself: a .deb or .rpm is updated by the package manager, and
/// development builds never update, nor builds under another identifier (a
/// test AppImage beside the installed app). The Flatpak cannot replace its own
/// files: it only tells of a new version, and the user installs the new .flatpak.
#[tauri::command]
fn updater_platform<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Option<String> {
    if cfg!(debug_assertions) || app.config().identifier != RELEASE_IDENTIFIER {
        return None;
    }
    #[cfg(target_os = "linux")]
    let os = {
        // Set by Flatpak inside the sandbox.
        if std::env::var_os("FLATPAK_ID").is_some() {
            return Some(format!("linux-{}-flatpak", std::env::consts::ARCH));
        }
        // Set by the AppImage runtime to the path the update replaces.
        std::env::var_os("APPIMAGE")?;
        "linux"
    };
    #[cfg(not(target_os = "linux"))]
    let os = "windows";
    Some(format!("{os}-{}", std::env::consts::ARCH))
}

/// The app's configuration and assets, once in the binary for the app and
/// for the helper of the overlay over games (xwayland_overlay.rs).
pub fn context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

pub fn run() {
    tauri::Builder::default()
        // Opening the app again while it sits in the tray brings back the running one.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            tray::show_main(app)
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_oauth::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            let engine = AudioEngine::new().map_err(std::io::Error::other)?;
            app.manage(engine);
            camera::manage(app).map_err(std::io::Error::other)?;
            screen::manage(app).map_err(std::io::Error::other)?;
            call::manage(app).map_err(std::io::Error::other)?;
            ptt::manage(app);
            game_overlay::manage(app);
            #[cfg(target_os = "linux")]
            crate::xwayland_overlay::manage(app);
            notify::manage(app);
            discord_rpc::manage(app);
            tray::manage(app);
            pip::manage(app);
            // On Windows the frontend draws its own title bar to match the app theme.
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                window.set_decorations(false)?;
                window.set_shadow(true)?;
            }
            // Ctrl+P, Ctrl+F, F5 and the like belong to a browser, not to the app.
            #[cfg(windows)]
            crate::webview2::disable_browser_shortcuts(app);
            #[cfg(target_os = "linux")]
            crate::linux::enable_media(app)?;
            #[cfg(target_os = "linux")]
            crate::linux::limit_memory(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // The call and the connection keep running; Quit in the tray menu exits.
                // Other windows (a popped-out room chat) simply close.
                if window.label() == "main" && tray::hides_on_close(window) {
                    api.prevent_close();
                    // Watching a shared screen, it floats instead of hiding.
                    if !pip::on_close_to_tray(window) {
                        let _ = window.hide();
                    }
                }
            }
            if matches!(event, tauri::WindowEvent::Resized(_)) {
                pip::on_resized(window);
            }
            // Only the main window owns the call; the overlay comes and goes with sharing.
            if matches!(event, tauri::WindowEvent::Destroyed) && window.label() == "main" {
                window.state::<AudioEngine>().shutdown();
                camera::shutdown(window);
                screen::shutdown(window);
                call::shutdown(window);
                discord_rpc::shutdown(window);
                game_overlay::shutdown(window);
            }
        })
        .invoke_handler(tauri::generate_handler![
            list_audio_devices,
            get_audio_status,
            audio_action,
            camera::camera_native,
            camera::native::camera_devices,
            camera::native::camera_start,
            camera::native::camera_start_call,
            camera::native::camera_stop,
            camera::native::camera_frame,
            screen::screen_native,
            screen::native::screen_start,
            screen::native::screen_stop,
            screen::native::screen_frame,
            screen::native::screen_audio_start,
            screen::native::screen_audio_stop,
            call::call_native,
            call::native::call_join,
            call::native::call_leave,
            call::native::call_peers,
            call::native::call_signal,
            call::native::call_mute,
            call::native::call_deafen,
            call::native::call_set_input,
            call::native::call_set_output,
            call::native::call_devices,
            call::native::call_screen_start,
            call::native::call_screen_stop,
            call::native::call_screen_audio_start,
            call::native::call_screen_audio_stop,
            call::native::call_screen_volume,
            call::native::call_input_settings,
            call::native::call_processing,
            call::native::call_push_to_talk,
            call::native::call_output_volume,
            call::native::call_voice_volume,
            call::native::call_meter,
            ptt::ptt_bind,
            ptt::ptt_unbind,
            call::native::call_camera_start,
            call::native::call_camera_stop,
            call::native::call_video_frame,
            notify::show_notification,
            sounds::sound_native,
            sounds::native::play_sound,
            discord_rpc::discord_presence,
            browser::open_url,
            save_theme_template,
            save_data_export,
            save_media,
            copy_image,
            updater_platform,
            overlay::native::overlay_show,
            overlay::native::overlay_hide,
            overlay::native::overlay_interactive,
            room_chat::room_chat_open,
            game_overlay::native::game_overlay_show,
            game_overlay::native::game_overlay_hide,
            game_overlay::native::game_overlay_interactive,
            game_overlay::native::game_list_apps,
            game_overlay::native::game_overlay_supported,
            game_overlay::native::game_overlay_setup,
            game_overlay::native::game_overlay_gnome_mode,
            game_overlay::game_watch_start,
            game_overlay::game_watch_stop,
            game_overlay::game_overlay_bind,
            game_overlay::game_overlay_unbind,
            pip::set_pip_ready,
            pip::pip_exit,
            tray::tray_supported,
            tray::set_close_to_tray,
            tray::set_tray_status,
            tray::set_tray_labels,
            tray::set_tray_asleep,
        ])
        .run(context())
        .expect("Não foi possível iniciar o noxxie");
}
