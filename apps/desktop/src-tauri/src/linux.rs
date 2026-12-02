//! WebKitGTK media setup. WebView2 enables media capture and shows its own
//! permission prompt on Windows; WebKitGTK ships with capture and WebRTC off
//! and silently denies any permission request no handler answers. Calls do
//! not depend on it: distribution builds have no RTCPeerConnection even with
//! WebRTC enabled, so calls run in the native engine (disc-call), and the
//! webcam is captured natively (disc-video). Only the microphone is granted
//! to the page.

use std::path::Path;

use tauri::{Manager, Runtime};
use webkit2gtk::{
    ffi, glib::object::Cast, glib::translate::ToGlibPtr, CacheModel, PermissionRequestExt,
    SettingsExt, UserMediaPermissionRequest, UserMediaPermissionRequestExt, WebContextExt,
    WebViewExt,
};

pub fn enable_media<R: Runtime>(app: &tauri::App<R>) -> tauri::Result<()> {
    for window in app.webview_windows().values() {
        window.with_webview(|webview| {
            let webview = webview.inner();
            // Only allow capture for the trusted application origin.
            // WebRTC calls use the microphone; local tests still use PulseAudio.
            webview.connect_permission_request(|view, request| {
                let Some(media) = request.downcast_ref::<UserMediaPermissionRequest>() else {
                    return false;
                };
                let trusted = view
                    .uri()
                    .and_then(|uri| tauri::Url::parse(&uri).ok())
                    .is_some_and(|url| {
                        matches!(
                            (url.scheme(), url.host_str()),
                            ("tauri", Some("localhost"))
                                | ("http" | "https", Some("tauri.localhost"))
                        ) || (cfg!(debug_assertions)
                            && url.scheme() == "http"
                            && url.host_str() == Some("127.0.0.1")
                            && url.port() == Some(1420))
                    });
                if trusted && media.is_for_audio_device() && !media.is_for_video_device() {
                    request.allow();
                } else {
                    request.deny();
                }
                true
            });
            if let Some(settings) = WebViewExt::settings(&webview) {
                if !settings.enables_media_stream() || !settings.enables_webrtc() {
                    settings.set_enable_media_stream(true);
                    settings.set_enable_webrtc(true);
                    // navigator.mediaDevices is exposed when a document is
                    // created, and the first page load may already be under way.
                    webview.reload();
                }
            }
        })?;
    }
    Ok(())
}

/// Keeps less freed memory in the web process. The default `WebBrowser`
/// model holds 32 to 64 MB of decoded resources no page uses anymore (and
/// drops them only after a minute); `DocumentBrowser` holds 12 to 24 MB and
/// keeps the disk cache, which `DocumentViewer` turns off (avatars and
/// attachments would be downloaded again on every visit). The windows share
/// one context, so this covers the ones opened later too.
///
/// The memory pressure settings (`MemoryPressureSettings`) would also make
/// the web process release memory above a limit, but WebKitGTK takes them
/// only when the context is built, and wry builds it without a way to pass
/// them.
pub fn limit_memory<R: Runtime>(app: &tauri::App<R>) -> tauri::Result<()> {
    if let Some(window) = app.webview_windows().values().next() {
        window.with_webview(|webview| {
            if let Some(context) = webview.inner().context() {
                context.set_cache_model(CacheModel::DocumentBrowser);
            }
        })?;
    }
    Ok(())
}

/// Empties the web process's memory cache once the page has dropped its interface in
/// the tray (`set_tray_asleep`): the images of the messages that were on screen stay
/// there, no longer used, until the cache fills, and a hidden page never prunes it
/// (~17 MB with a channel's photos). The disk cache stays, so nothing is downloaded again.
/// The rust bindings have no `clear`, hence the C call.
pub fn release_memory<R: Runtime>(app: &tauri::AppHandle<R>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let _ = window.with_webview(|webview| {
        let Some(manager) = webview
            .inner()
            .context()
            .and_then(|context| context.website_data_manager())
        else {
            return;
        };
        let manager: *mut ffi::WebKitWebsiteDataManager = manager.to_glib_none().0;
        // SAFETY: a live manager, no cancellable and no callback; a time span of 0
        // means all the data of these types.
        unsafe {
            ffi::webkit_website_data_manager_clear(
                manager,
                ffi::WEBKIT_WEBSITE_DATA_MEMORY_CACHE,
                0,
                std::ptr::null_mut(),
                None,
                std::ptr::null_mut(),
            );
        }
    });
}

/// Inside the AppImage, points fontconfig at `usr/share/noxxie/fonts.conf`,
/// which swaps the host's color fonts for the bundled CBDT emoji font: the
/// bundled WebKitGTK aborts drawing COLRv1 fonts with a newer host FreeType.
/// Runs first in `main`, before GTK or any other thread starts. A
/// `FONTCONFIG_FILE` set by the user is kept.
pub fn use_bundled_fonts() {
    if std::env::var_os("FONTCONFIG_FILE").is_some() {
        return;
    }
    let Some(appdir) = std::env::var_os("APPDIR") else {
        return;
    };
    let config = Path::new(&appdir).join("usr/share/noxxie/fonts.conf");
    if config.is_file() {
        std::env::set_var("FONTCONFIG_FILE", config);
    }
}
