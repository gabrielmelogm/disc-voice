//! WebView2 setup. Out of the box WebView2 answers the browser's own
//! shortcuts (Ctrl+P prints, Ctrl+F finds, Ctrl+R and F5 reload, Ctrl+U shows
//! the source, Ctrl+J opens downloads...), which make no sense in the app and
//! clash with its own shortcuts. Turning them off keeps the editing keys
//! (copy, paste, cut, undo, select all) working.

use tauri::{Manager, Runtime, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
use windows_core::Interface;

pub fn disable_browser_shortcuts<R: Runtime>(app: &tauri::App<R>) {
    for window in app.webview_windows().values() {
        disable_browser_shortcuts_in(window);
    }
}

/// The same for one window, such as one opened later (the room chat).
pub fn disable_browser_shortcuts_in<R: Runtime>(window: &WebviewWindow<R>) {
    let _ = window.with_webview(|webview| {
        // SAFETY: COM calls on the window's own controller, from its thread.
        unsafe {
            let Ok(core) = webview.controller().CoreWebView2() else {
                return;
            };
            let Ok(settings) = core.Settings() else {
                return;
            };
            if let Ok(settings) = settings.cast::<ICoreWebView2Settings3>() {
                let _ = settings.SetAreBrowserAcceleratorKeysEnabled(false);
            }
        }
    });
}
