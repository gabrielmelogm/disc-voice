//! The overlay over games in GNOME on Wayland, without any extension: through
//! XWayland, which GNOME runs for X11 apps, and so for nearly every game
//! (Steam, Proton, Wine and most native ones).
//!
//! GNOME shows which X11 window has the focus on XWayland's root window
//! (x11_windows.rs reads it), and stacks X11 override-redirect windows above
//! every other, a fullscreen game included. A Wayland window has neither, and
//! GTK talks to one display only: the overlay runs in a helper process of
//! this same binary (`--game-overlay-xwayland`), with GDK on X11, that opens
//! the overlay's window only (game_overlay.rs, `show_x11`).
//!
//! The app and the helper speak in JSON lines: the helper's stdin carries
//! where to show the overlay, the interactive mode and the page's state
//! (`game-overlay-state`, which the main window emits as for an overlay of
//! its own); its stdout carries the page's events back (`game-overlay-ready`
//! and `game-overlay-input`). The helper ends when its stdin closes, with the app.
//!
//! In the Flatpak this needs `--socket=x11` besides `--socket=wayland`.

use crate::game_overlay::{native, GameOverlay, Rect, LABEL};
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Listener, Manager, Runtime};

/// The argument that starts the helper.
pub const ARG: &str = "--game-overlay-xwayland";

const STATE: &str = "game-overlay-state";
const READY: &str = "game-overlay-ready";
const INPUT: &str = "game-overlay-input";
const MAIN: &str = "main";

/// Longest line read from the other side.
const MAX_LINE: usize = 256 * 1024;

/// From the app to the helper.
#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Order {
    Show { monitor: Rect },
    Interactive { on: bool },
    State { payload: serde_json::Value },
}

/// From the helper to the app.
#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Event {
    Ready,
    Input { payload: serde_json::Value },
}

/// One JSON line; `None` for anything else (GTK and WebKit may print too).
fn parse<T: for<'de> Deserialize<'de>>(line: &str) -> Option<T> {
    if line.len() > MAX_LINE {
        return None;
    }
    serde_json::from_str(line.trim()).ok()
}

fn line<T: Serialize>(message: &T) -> Option<String> {
    serde_json::to_string(message).ok().map(|json| json + "\n")
}

// The app's side.

struct Helper {
    child: Child,
    stdin: ChildStdin,
}

static HELPER: Mutex<Option<Helper>> = Mutex::new(None);

fn helper() -> std::sync::MutexGuard<'static, Option<Helper>> {
    HELPER
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Forwards to the helper, while it runs, what the main window sends the overlay.
pub fn manage<R: Runtime>(app: &tauri::App<R>) {
    app.listen_any(STATE, |event| {
        if helper().is_none() {
            return;
        }
        if let Ok(payload) = serde_json::from_str(event.payload()) {
            let _ = send(&Order::State { payload });
        }
    });
}

fn send(order: &Order) -> Result<(), String> {
    let mut current = helper();
    let Some(running) = current.as_mut() else {
        return Err("game_overlay_closed".into());
    };
    let text = line(order).ok_or("game_overlay_failed")?;
    let written = running
        .stdin
        .write_all(text.as_bytes())
        .and_then(|()| running.stdin.flush());
    if let Err(error) = written {
        eprintln!("noxxie: xwayland overlay: {error}");
        if let Some(gone) = current.take() {
            stop(gone);
        }
        return Err("game_overlay_failed".into());
    }
    Ok(())
}

fn stop(mut gone: Helper) {
    drop(gone.stdin);
    // Its stdin closed, it quits; never left behind anyway.
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(2));
        if gone.child.try_wait().ok().flatten().is_none() {
            let _ = gone.child.kill();
        }
        let _ = gone.child.wait();
    });
}

fn spawn<R: Runtime>(app: &AppHandle<R>) -> Result<Helper, String> {
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    let mut child = Command::new(exe)
        .arg(ARG)
        .env("GDK_BACKEND", "x11")
        // WebKit's DMA-BUF renderer finds no GBM buffer on XWayland (NVIDIA's
        // driver at least): it renders whole frames to shared memory instead.
        // Not WEBKIT_DISABLE_DMABUF_RENDERER: the older renderer it falls back
        // to fills the transparent window in steps, and GNOME showed the
        // overlay half drawn (the widget cut, a ring without its middle).
        .env("WEBKIT_DMABUF_RENDERER_FORCE_SHM", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .map_err(|error| error.to_string())?;
    let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        let _ = child.kill();
        return Err("helper without pipes".into());
    };
    let app = app.clone();
    std::thread::Builder::new()
        .name("noxxie-xwayland-overlay".into())
        .spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                match parse::<Event>(&line) {
                    Some(Event::Ready) => {
                        let _ = app.emit(READY, ());
                    }
                    Some(Event::Input { payload }) => {
                        let _ = app.emit_to(MAIN, INPUT, payload);
                    }
                    None => {}
                }
            }
        })
        .map_err(|error| error.to_string())?;
    Ok(Helper { child, stdin })
}

/// Whether the overlay is open through the helper.
pub fn running() -> bool {
    helper().is_some()
}

/// Shows the overlay over `monitor` (XWayland's pixels), starting the helper if needed.
pub fn show<R: Runtime>(app: &AppHandle<R>, monitor: Rect) -> Result<(), String> {
    {
        let mut current = helper();
        let alive = current
            .as_mut()
            .is_some_and(|running| running.child.try_wait().ok().flatten().is_none());
        if !alive {
            if let Some(gone) = current.take() {
                stop(gone);
            }
            *current = Some(spawn(app).map_err(|error| {
                eprintln!("noxxie: xwayland overlay: {error}");
                "game_overlay_failed".to_string()
            })?);
        }
    }
    send(&Order::Show { monitor })
}

pub fn hide() {
    if let Some(gone) = helper().take() {
        stop(gone);
    }
}

pub fn interactive(on: bool) -> Result<(), String> {
    if !running() {
        return Ok(());
    }
    send(&Order::Interactive { on })
}

// The helper's side.

/// Runs the helper: a Tauri app without windows of its own, which opens the
/// overlay's window when the app asks, on X11.
pub fn run_helper() {
    let mut context = crate::app::context();
    // Not the main window: only the overlay's, on demand.
    context.config_mut().app.windows.clear();
    let built = tauri::Builder::default()
        .setup(|app| {
            crate::game_overlay::manage(app);
            let out = Arc::new(Mutex::new(std::io::stdout()));
            let write = move |event: &Event| {
                if let Some(text) = line(event) {
                    let mut out = out.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                    let _ = out.write_all(text.as_bytes()).and_then(|()| out.flush());
                }
            };
            let ready = write.clone();
            app.listen_any(READY, move |_| ready(&Event::Ready));
            app.listen_any(INPUT, move |event| {
                if let Ok(payload) = serde_json::from_str(event.payload()) {
                    write(&Event::Input { payload });
                }
            });
            let handle = app.handle().clone();
            std::thread::Builder::new()
                .name("noxxie-xwayland-orders".into())
                .spawn(move || follow_orders(handle))?;
            Ok(())
        })
        .build(context);
    match built {
        Ok(app) => app.run(|_, event| {
            // No window open is no reason to quit: the app may ask for one.
            if let tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } = event
            {
                api.prevent_exit();
            }
        }),
        Err(error) => eprintln!("noxxie: xwayland overlay: {error}"),
    }
}

fn follow_orders<R: Runtime>(app: AppHandle<R>) {
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Some(order) = parse::<Order>(&line) else {
            continue;
        };
        match order {
            Order::State { payload } => {
                let _ = app.emit_to(LABEL, STATE, payload);
            }
            Order::Show { monitor } => {
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    if let Err(error) = native::game_overlay_show(handle, monitor) {
                        eprintln!("noxxie: xwayland overlay: {error}");
                    }
                });
            }
            Order::Interactive { on } => {
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    // The window in front now is the game, to give the keyboard back to.
                    if on {
                        if let Some(game) = native::foreground_hwnd() {
                            handle
                                .state::<GameOverlay>()
                                .game
                                .store(game, Ordering::SeqCst);
                        }
                    }
                    if let Err(error) = native::game_overlay_interactive(handle, on) {
                        eprintln!("noxxie: xwayland overlay: {error}");
                    }
                });
            }
        }
    }
    // The app is gone: so is the helper.
    app.exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orders_and_events_are_json_lines() {
        let monitor = Rect {
            x: 1920,
            y: 0,
            width: 2560,
            height: 1440,
        };
        let text = line(&Order::Show { monitor }).unwrap();
        assert!(text.ends_with('\n'));
        assert_eq!(parse::<Order>(&text), Some(Order::Show { monitor }));
        assert_eq!(
            parse::<Event>(r#"{"kind":"input","payload":{"type":"done"}}"#),
            Some(Event::Input {
                payload: serde_json::json!({ "type": "done" })
            })
        );
        assert_eq!(parse::<Event>(r#"{"kind":"ready"}"#), Some(Event::Ready));
    }

    #[test]
    fn other_output_is_ignored() {
        assert_eq!(
            parse::<Event>("(noxxie:4242): Gtk-WARNING **: something"),
            None
        );
        assert_eq!(parse::<Order>(&"x".repeat(MAX_LINE + 1)), None);
    }
}
