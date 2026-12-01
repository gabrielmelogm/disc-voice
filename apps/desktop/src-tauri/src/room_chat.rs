//! The chat of a voice room popped out of the call into a window of its own
//! (`index.html#room-chat/<server>/<channel>`), one per room. The page signs
//! in with the saved session and keeps its own realtime connection; when the
//! window goes away, the main window hears `room-chat-closed` and docks the
//! chat back next to the call.

use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder, WindowEvent};

/// Labels of these windows; the capability `room-chat` matches `room-chat-*`.
pub const PREFIX: &str = "room-chat-";
const CLOSED: &str = "room-chat-closed";
const MAIN: &str = "main";
const MAX_TITLE: usize = 100;

/// Ids come from the API as UUIDs; anything else never reaches a URL or a label.
fn is_uuid(value: &str) -> bool {
    value.len() == 36
        && value.char_indices().all(|(index, char)| match index {
            8 | 13 | 18 | 23 => char == '-',
            _ => char.is_ascii_hexdigit(),
        })
}

fn label(channel_id: &str) -> String {
    format!("{PREFIX}{}", channel_id.to_ascii_lowercase())
}

/// Opens the room's chat in its own window, or brings it to the front when
/// already open. Async: building a window in a synchronous command deadlocks
/// on Windows.
#[tauri::command]
pub async fn room_chat_open<R: Runtime>(
    app: AppHandle<R>,
    server_id: String,
    channel_id: String,
    title: String,
) -> Result<(), String> {
    if !is_uuid(&server_id) || !is_uuid(&channel_id) {
        return Err("invalid id".into());
    }
    let label = label(&channel_id);
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.unminimize();
        let _ = window.show();
        return window.set_focus().map_err(|error| error.to_string());
    }
    let title: String = title.chars().take(MAX_TITLE).collect();
    let url = format!(
        "index.html#room-chat/{}/{}",
        server_id.to_ascii_lowercase(),
        channel_id.to_ascii_lowercase()
    );
    let builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
        .title(if title.trim().is_empty() {
            "noxxie".into()
        } else {
            title
        })
        .inner_size(420.0, 680.0)
        // The page's own minimum width (`body` in base.css).
        .min_inner_size(360.0, 420.0)
        .use_https_scheme(true)
        .disable_drag_drop_handler()
        .background_color(tauri::window::Color(0x1b, 0x1b, 0x1b, 0xff));
    // On Windows the page draws its own title bar, like the main window.
    #[cfg(windows)]
    let builder = builder.decorations(false).shadow(true);
    let window = builder.build().map_err(|error| error.to_string())?;
    #[cfg(windows)]
    crate::webview2::disable_browser_shortcuts_in(&window);
    let channel = channel_id.to_ascii_lowercase();
    let handle = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            let _ = handle.emit_to(MAIN, CLOSED, channel.clone());
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_uuids() {
        assert!(is_uuid("0b9f6c4e-8a1d-4f2e-9c3b-7d5e6f708192"));
        assert!(is_uuid("0B9F6C4E-8A1D-4F2E-9C3B-7D5E6F708192"));
        assert!(!is_uuid(""));
        assert!(!is_uuid("0b9f6c4e-8a1d-4f2e-9c3b-7d5e6f70819"));
        assert!(!is_uuid("0b9f6c4e-8a1d-4f2e-9c3b/7d5e6f708192"));
        assert!(!is_uuid("../../../../etc/passwd-aaaaaaaaaaaaaaa"));
    }

    #[test]
    fn labels_match_the_capability() {
        assert_eq!(
            label("0B9F6C4E-8A1D-4F2E-9C3B-7D5E6F708192"),
            "room-chat-0b9f6c4e-8a1d-4f2e-9c3b-7d5e6f708192"
        );
    }
}
