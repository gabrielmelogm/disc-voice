//! The overlay over games: a transparent window that lets clicks through, on
//! top of the game, that shows who is in the voice room and who speaks
//! (`index.html#game-overlay`, drawn from what the main window sends it as
//! `game-overlay-state`).
//!
//! Nothing is injected into the game: the window only sits above it, so it
//! shows over windowed and borderless fullscreen games, not over exclusive
//! fullscreen. Only on Windows, like the overlay of other voice apps.
//!
//! Here also live the watcher of the window in the foreground (which game is
//! being played, and on which monitor) and the global shortcut that lets the
//! overlay take the mouse to move or hide the widget.

// The game detection helpers only run on Windows; elsewhere only their tests use them.
#![cfg_attr(not(windows), allow(dead_code))]

use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicIsize, AtomicU64, Ordering},
    Mutex,
};
use tauri::{ipc::Channel, AppHandle, Manager, Runtime, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

pub const LABEL: &str = "game-overlay";

/// Longest window title sent to the page.
const MAX_TITLE: usize = 128;

/// A rectangle of the desktop, in physical pixels.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Rect {
    fn covers(&self, other: &Rect) -> bool {
        self.x <= other.x
            && self.y <= other.y
            && self.x + self.width >= other.x + other.width
            && self.y + self.height >= other.y + other.height
    }

    fn sane(&self) -> bool {
        (1..=100_000).contains(&self.width) && (1..=100_000).contains(&self.height)
    }
}

/// The window in the foreground, when it belongs to another app.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Foreground {
    /// The program's file name, lowercase ("eldenring.exe").
    pub exe: String,
    pub title: String,
    /// The monitor it is on.
    pub monitor: Rect,
    /// It covers that whole monitor without a title bar (fullscreen or
    /// borderless): what a game looks like.
    pub fullscreen: bool,
}

/// The desktop and the shell of Windows: never offered as games.
const SHELL: [&str; 9] = [
    "explorer.exe",
    "applicationframehost.exe",
    "shellexperiencehost.exe",
    "startmenuexperiencehost.exe",
    "searchhost.exe",
    "searchapp.exe",
    "lockapp.exe",
    "textinputhost.exe",
    "systemsettings.exe",
];

/// Programs that cover the screen without being games, besides the shell:
/// browsers and video players in fullscreen. They can still be added by hand.
const NOT_GAMES: [&str; 14] = [
    "chrome.exe",
    "msedge.exe",
    "firefox.exe",
    "opera.exe",
    "brave.exe",
    "vivaldi.exe",
    "vlc.exe",
    "mpv.exe",
    "mpc-hc64.exe",
    "potplayermini64.exe",
    "wmplayer.exe",
    "microsoft.media.player.exe",
    "discord.exe",
    "obs64.exe",
];

/// Whether a program in the foreground may be a game.
pub fn maybe_game(exe: &str) -> bool {
    can_add(exe) && !NOT_GAMES.contains(&exe)
}

/// Whether a program may be added by hand: anything but the shell.
pub fn can_add(exe: &str) -> bool {
    !exe.is_empty() && !SHELL.contains(&exe)
}

/// Most apps listed for adding by hand.
const MAX_APPS: usize = 100;

/// An app with a window open, to add by hand as a game.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RunningApp {
    pub exe: String,
    pub title: String,
}

/// The apps to offer from the open windows (program, title), in the order the
/// system lists them: one per program (its first window), without the shell
/// or untitled windows, sorted by title.
pub fn running_apps(windows: impl IntoIterator<Item = (String, String)>) -> Vec<RunningApp> {
    let mut apps: Vec<RunningApp> = Vec::new();
    for (exe, title) in windows {
        let title = title.trim();
        if title.is_empty() || !can_add(&exe) || apps.iter().any(|app| app.exe == exe) {
            continue;
        }
        apps.push(RunningApp {
            exe,
            title: title.chars().take(MAX_TITLE).collect(),
        });
        if apps.len() == MAX_APPS {
            break;
        }
    }
    apps.sort_by_key(|app| app.title.to_lowercase());
    apps
}

/// Whether a window is fullscreen as games are: over its whole monitor, not a
/// maximized window (which covers only the work area, or all of it when the
/// taskbar hides) and without a title bar.
pub fn is_fullscreen(window: Rect, monitor: Rect, maximized: bool, captioned: bool) -> bool {
    !maximized && !captioned && window.covers(&monitor)
}

/// The program's file name from its full path.
pub fn exe_name(path: &str) -> String {
    path.rsplit(['\\', '/'])
        .next()
        .unwrap_or_default()
        .to_lowercase()
}

#[derive(Default)]
pub struct GameOverlay {
    /// Increments on every start and stop of the watcher: an older thread ends.
    watch: AtomicU64,
    /// The game's window, to give it the focus back after the interactive mode.
    game: AtomicIsize,
    shortcuts: Mutex<Vec<Shortcut>>,
}

impl GameOverlay {
    fn shortcuts(&self) -> std::sync::MutexGuard<'_, Vec<Shortcut>> {
        self.shortcuts
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

pub fn manage<R: Runtime>(app: &tauri::App<R>) {
    app.manage(GameOverlay::default());
}

/// The main window is gone: the overlay and the watcher go with it.
pub fn shutdown<R: Runtime>(window: &tauri::Window<R>) {
    let app = window.app_handle();
    app.state::<GameOverlay>()
        .watch
        .fetch_add(1, Ordering::SeqCst);
    if let Some(overlay) = app.get_webview_window(LABEL) {
        let _ = overlay.destroy();
    }
}

/// Starts following the window in the foreground; every change arrives on
/// `on_event` (`null` for none, the desktop, or this app).
#[tauri::command]
pub fn game_watch_start<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, GameOverlay>,
    on_event: Channel<Option<Foreground>>,
) {
    let generation = state.watch.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::Builder::new()
        .name("noxxie-game-watch".into())
        .spawn(move || {
            let mut last: Option<Option<Foreground>> = None;
            loop {
                let watch = &app.state::<GameOverlay>().watch;
                if watch.load(Ordering::SeqCst) != generation {
                    return;
                }
                if let Some(now) = native::foreground(&app) {
                    if last.as_ref() != Some(&now) {
                        // The window to give the focus back to after the interactive mode.
                        if now.is_some() {
                            if let Some(hwnd) = native::foreground_hwnd() {
                                app.state::<GameOverlay>()
                                    .game
                                    .store(hwnd, Ordering::SeqCst);
                            }
                        }
                        if on_event.send(now.clone()).is_err() {
                            return;
                        }
                        last = Some(now);
                    }
                }
                std::thread::sleep(std::time::Duration::from_millis(750));
            }
        })
        .ok();
}

/// Stops following the foreground (out of a voice room, or overlay off).
#[tauri::command]
pub fn game_watch_stop(state: State<'_, GameOverlay>) {
    state.watch.fetch_add(1, Ordering::SeqCst);
}

/// The overlay's global shortcuts: the interactive mode (move or hide the
/// widget) and turning the overlay on or off.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct OverlayShortcuts {
    pub interactive: Option<String>,
    pub toggle: Option<String>,
}

/// The shortcuts to bind, by what they do, checked: valid, parsed, and not
/// the same keys twice.
fn parse_shortcuts(shortcuts: &OverlayShortcuts) -> Result<Vec<(&'static str, Shortcut)>, String> {
    let mut parsed: Vec<(&'static str, Shortcut)> = Vec::new();
    for (action, accelerator) in [
        ("interactive", &shortcuts.interactive),
        ("toggle", &shortcuts.toggle),
    ] {
        let Some(accelerator) = accelerator else {
            continue;
        };
        if !crate::ptt::valid(accelerator) {
            return Err("shortcut_invalid".into());
        }
        let shortcut: Shortcut = accelerator
            .parse()
            .map_err(|_| "shortcut_unsupported".to_string())?;
        if parsed.iter().any(|(_, other)| other.id() == shortcut.id()) {
            return Err("shortcut_duplicate".into());
        }
        parsed.push((action, shortcut));
    }
    Ok(parsed)
}

fn release<R: Runtime>(app: &AppHandle<R>, state: &GameOverlay) {
    for shortcut in state.shortcuts().drain(..) {
        let _ = app.global_shortcut().unregister(shortcut);
    }
}

/// Binds the overlay's shortcuts, replacing the previous ones; each press
/// arrives on `on_event` as what it does (`interactive` or `toggle`). Only
/// these are released, never the push-to-talk one.
#[tauri::command]
pub async fn game_overlay_bind<R: Runtime>(
    app: AppHandle<R>,
    shortcuts: OverlayShortcuts,
    on_event: Channel<String>,
) -> Result<(), String> {
    let parsed = parse_shortcuts(&shortcuts)?;
    let state = app.state::<GameOverlay>();
    release(&app, &state);
    for (action, shortcut) in parsed {
        let on_event = on_event.clone();
        let registered = app
            .global_shortcut()
            .on_shortcut(shortcut, move |_, _, event| {
                if event.state == ShortcutState::Pressed {
                    let _ = on_event.send(action.to_string());
                }
            });
        if let Err(error) = registered {
            eprintln!("noxxie: overlay shortcut: {error}");
            release(&app, &state);
            return Err("shortcut_register_failed".into());
        }
        state.shortcuts().push(shortcut);
    }
    Ok(())
}

/// Releases the overlay's shortcuts.
#[tauri::command]
pub fn game_overlay_unbind<R: Runtime>(app: AppHandle<R>, state: State<'_, GameOverlay>) {
    release(&app, &state);
}

#[cfg(windows)]
pub mod native {
    use super::MAX_TITLE;
    use super::{
        can_add, exe_name, is_fullscreen, maybe_game, running_apps, Foreground, GameOverlay, Rect,
        RunningApp, LABEL,
    };
    use std::ffi::c_void;
    use std::sync::atomic::Ordering;
    use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

    type Hwnd = *mut c_void;
    type Handle = *mut c_void;

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct RawRect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    impl From<RawRect> for Rect {
        fn from(raw: RawRect) -> Self {
            Rect {
                x: raw.left,
                y: raw.top,
                width: raw.right - raw.left,
                height: raw.bottom - raw.top,
            }
        }
    }

    #[repr(C)]
    struct MonitorInfo {
        size: u32,
        monitor: RawRect,
        work: RawRect,
        flags: u32,
    }

    /// Leaves a window out of screen captures: who watches a shared game
    /// doesn't see the overlay.
    const WDA_EXCLUDEFROMCAPTURE: u32 = 0x11;
    const MONITOR_DEFAULTTONEAREST: u32 = 2;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const GWL_STYLE: i32 = -16;
    const WS_CAPTION: isize = 0x00C0_0000;

    #[link(name = "user32")]
    extern "system" {
        fn SetWindowDisplayAffinity(hwnd: Hwnd, affinity: u32) -> i32;
        fn GetForegroundWindow() -> Hwnd;
        fn SetForegroundWindow(hwnd: Hwnd) -> i32;
        fn IsWindow(hwnd: Hwnd) -> i32;
        fn IsZoomed(hwnd: Hwnd) -> i32;
        fn GetWindowThreadProcessId(hwnd: Hwnd, process: *mut u32) -> u32;
        fn GetWindowRect(hwnd: Hwnd, rect: *mut RawRect) -> i32;
        fn GetWindowTextW(hwnd: Hwnd, text: *mut u16, max: i32) -> i32;
        fn GetWindowLongPtrW(hwnd: Hwnd, index: i32) -> isize;
        fn MonitorFromWindow(hwnd: Hwnd, flags: u32) -> Handle;
        fn GetMonitorInfoW(monitor: Handle, info: *mut MonitorInfo) -> i32;
        fn EnumWindows(callback: unsafe extern "system" fn(Hwnd, isize) -> i32, data: isize)
            -> i32;
        fn IsWindowVisible(hwnd: Hwnd) -> i32;
        fn GetWindow(hwnd: Hwnd, command: u32) -> Hwnd;
    }

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(hwnd: Hwnd, attribute: u32, value: *mut c_void, size: u32) -> i32;
    }

    const GW_OWNER: u32 = 4;
    const GWL_EXSTYLE: i32 = -20;
    const WS_EX_TOOLWINDOW: isize = 0x80;
    const DWMWA_CLOAKED: u32 = 14;

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, process: u32) -> Handle;
        fn QueryFullProcessImageNameW(
            process: Handle,
            flags: u32,
            name: *mut u16,
            size: *mut u32,
        ) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
    }

    pub fn foreground_hwnd() -> Option<isize> {
        // SAFETY: no arguments; returns null when no window has the focus.
        let hwnd = unsafe { GetForegroundWindow() };
        (!hwnd.is_null()).then_some(hwnd as isize)
    }

    fn process_path(process: u32) -> Option<String> {
        // SAFETY: a query-only handle, closed before returning; the buffer
        // and its length are ours.
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, process);
            if handle.is_null() {
                return None;
            }
            let mut buffer = [0u16; 1024];
            let mut size = buffer.len() as u32;
            let ok = QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut size);
            CloseHandle(handle);
            (ok != 0).then(|| String::from_utf16_lossy(&buffer[..size as usize]))
        }
    }

    fn title(hwnd: Hwnd) -> String {
        let mut buffer = [0u16; 256];
        // SAFETY: `hwnd` came from the system; the buffer is ours.
        let length = unsafe { GetWindowTextW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32) };
        String::from_utf16_lossy(&buffer[..length.max(0) as usize])
            .chars()
            .take(MAX_TITLE)
            .collect()
    }

    /// What is in the foreground: `None` when unchanged for our purposes (the
    /// overlay itself took the focus, in the interactive mode), `Some(None)`
    /// for nothing worth an overlay.
    pub fn foreground<R: Runtime>(app: &AppHandle<R>) -> Option<Option<Foreground>> {
        // SAFETY: plain queries on the foreground window, which may be null
        // or gone meanwhile; every call then just fails.
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.is_null() {
                return Some(None);
            }
            let overlay = app
                .get_webview_window(LABEL)
                .and_then(|window| window.hwnd().ok());
            if overlay.is_some_and(|overlay| overlay.0 == hwnd) {
                return None;
            }
            let mut process = 0;
            GetWindowThreadProcessId(hwnd, &mut process);
            if process == 0 || process == std::process::id() {
                return Some(None);
            }
            let exe = process_path(process)
                .map(|path| exe_name(&path))
                .unwrap_or_default();
            // Browsers and players still count when added by hand, never as fullscreen games.
            if !can_add(&exe) {
                return Some(None);
            }
            let mut raw = RawRect::default();
            if GetWindowRect(hwnd, &mut raw) == 0 {
                return Some(None);
            }
            let mut info = MonitorInfo {
                size: std::mem::size_of::<MonitorInfo>() as u32,
                monitor: RawRect::default(),
                work: RawRect::default(),
                flags: 0,
            };
            let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            if monitor.is_null() || GetMonitorInfoW(monitor, &mut info) == 0 {
                return Some(None);
            }
            let monitor: Rect = info.monitor.into();
            let captioned = GetWindowLongPtrW(hwnd, GWL_STYLE) & WS_CAPTION == WS_CAPTION;
            Some(Some(Foreground {
                fullscreen: maybe_game(&exe)
                    && is_fullscreen(raw.into(), monitor, IsZoomed(hwnd) != 0, captioned),
                exe,
                title: title(hwnd),
                monitor,
            }))
        }
    }

    /// A window the person would recognize as an app: visible, titled, not
    /// owned by another (dialogs), not a tool window, not cloaked (suspended
    /// Store apps keep invisible windows).
    unsafe fn app_window(hwnd: Hwnd) -> bool {
        if IsWindowVisible(hwnd) == 0 || !GetWindow(hwnd, GW_OWNER).is_null() {
            return false;
        }
        if GetWindowLongPtrW(hwnd, GWL_EXSTYLE) & WS_EX_TOOLWINDOW != 0 {
            return false;
        }
        let mut cloaked = 0u32;
        let read = DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&mut cloaked as *mut u32).cast(),
            std::mem::size_of::<u32>() as u32,
        );
        read != 0 || cloaked == 0
    }

    unsafe extern "system" fn collect(hwnd: Hwnd, found: isize) -> i32 {
        let found = &mut *(found as *mut Vec<(String, String)>);
        if app_window(hwnd) {
            let mut process = 0;
            GetWindowThreadProcessId(hwnd, &mut process);
            if process != 0 && process != std::process::id() {
                if let Some(path) = process_path(process) {
                    found.push((exe_name(&path), title(hwnd)));
                }
            }
        }
        1
    }

    /// The apps with a window open, to add one by hand as a game.
    #[tauri::command]
    pub async fn game_list_apps() -> Vec<RunningApp> {
        let mut found: Vec<(String, String)> = Vec::new();
        // SAFETY: `collect` runs synchronously inside EnumWindows, while
        // `found` lives on this stack frame.
        unsafe { EnumWindows(collect, &mut found as *mut _ as isize) };
        running_apps(found)
    }

    /// Shows the overlay over `monitor` (the game's), or moves it there.
    #[tauri::command]
    pub async fn game_overlay_show<R: Runtime>(
        app: AppHandle<R>,
        monitor: Rect,
    ) -> Result<(), String> {
        if !monitor.sane() {
            return Err("monitor_invalid".into());
        }
        let position = tauri::PhysicalPosition::new(monitor.x, monitor.y);
        let size = tauri::PhysicalSize::new(monitor.width as u32, monitor.height as u32);
        if let Some(window) = app.get_webview_window(LABEL) {
            window
                .set_position(position)
                .map_err(|error| error.to_string())?;
            window.set_size(size).map_err(|error| error.to_string())?;
            // The game may have taken the top meanwhile.
            return window
                .set_always_on_top(true)
                .map_err(|error| error.to_string());
        }
        let window = WebviewWindowBuilder::new(
            &app,
            LABEL,
            WebviewUrl::App("index.html#game-overlay".into()),
        )
        .title("noxxie overlay")
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .focused(false)
        .focusable(false)
        .visible(false)
        .use_https_scheme(true)
        .build()
        .map_err(|error| error.to_string())?;
        let shown = (|| -> tauri::Result<()> {
            window.set_position(position)?;
            window.set_size(size)?;
            let hwnd = window.hwnd()?;
            // SAFETY: `hwnd` is a live window of this process. A failure only
            // leaves the overlay in a capture of the game.
            unsafe { SetWindowDisplayAffinity(hwnd.0, WDA_EXCLUDEFROMCAPTURE) };
            window.show()?;
            window.set_ignore_cursor_events(true)
        })();
        if let Err(error) = shown {
            let _ = window.destroy();
            return Err(error.to_string());
        }
        Ok(())
    }

    /// Closes the overlay, if open.
    #[tauri::command]
    pub async fn game_overlay_hide<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
        if let Some(window) = app.get_webview_window(LABEL) {
            window.destroy().map_err(|error| error.to_string())?;
        }
        Ok(())
    }

    /// In the interactive mode the overlay takes the mouse and the keyboard
    /// (to move or hide the widget); after it the game gets the focus back.
    #[tauri::command]
    pub async fn game_overlay_interactive<R: Runtime>(
        app: AppHandle<R>,
        interactive: bool,
    ) -> Result<(), String> {
        let Some(window) = app.get_webview_window(LABEL) else {
            return Ok(());
        };
        let result = (|| -> tauri::Result<()> {
            window.set_ignore_cursor_events(!interactive)?;
            window.set_focusable(interactive)?;
            if interactive {
                window.set_focus()?;
            }
            Ok(())
        })();
        if !interactive {
            let game = app.state::<GameOverlay>().game.load(Ordering::SeqCst) as Hwnd;
            // SAFETY: the handle is checked to still be a window first; the
            // overlay has the focus, so the system lets us hand it over.
            unsafe {
                if !game.is_null() && IsWindow(game) != 0 {
                    SetForegroundWindow(game);
                }
            }
        }
        result.map_err(|error| error.to_string())
    }
}

/// Elsewhere there is no game overlay; the page doesn't offer it.
#[cfg(not(windows))]
pub mod native {
    use super::{Foreground, Rect, RunningApp};
    use tauri::{AppHandle, Runtime};

    pub fn foreground_hwnd() -> Option<isize> {
        None
    }

    #[tauri::command]
    pub async fn game_list_apps() -> Vec<RunningApp> {
        Vec::new()
    }

    pub fn foreground<R: Runtime>(_app: &AppHandle<R>) -> Option<Option<Foreground>> {
        Some(None)
    }

    #[tauri::command]
    pub async fn game_overlay_show<R: Runtime>(
        _app: AppHandle<R>,
        _monitor: Rect,
    ) -> Result<(), String> {
        Err("game_overlay_unsupported".into())
    }

    #[tauri::command]
    pub async fn game_overlay_hide<R: Runtime>(_app: AppHandle<R>) -> Result<(), String> {
        Ok(())
    }

    #[tauri::command]
    pub async fn game_overlay_interactive<R: Runtime>(
        _app: AppHandle<R>,
        _interactive: bool,
    ) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MONITOR: Rect = Rect {
        x: 1920,
        y: 0,
        width: 2560,
        height: 1440,
    };

    #[test]
    fn borderless_and_fullscreen_windows_count() {
        assert!(is_fullscreen(MONITOR, MONITOR, false, false));
        // Some games overhang the monitor a little.
        let larger = Rect {
            x: 1910,
            y: -10,
            width: 2580,
            height: 1460,
        };
        assert!(is_fullscreen(larger, MONITOR, false, false));
    }

    #[test]
    fn maximized_captioned_and_small_windows_do_not() {
        assert!(!is_fullscreen(MONITOR, MONITOR, true, false));
        assert!(!is_fullscreen(MONITOR, MONITOR, false, true));
        let windowed = Rect {
            x: 2000,
            y: 100,
            width: 1280,
            height: 720,
        };
        assert!(!is_fullscreen(windowed, MONITOR, false, false));
        let other_monitor = Rect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        };
        assert!(!is_fullscreen(other_monitor, MONITOR, false, false));
    }

    #[test]
    fn the_shell_browsers_and_players_are_not_games() {
        assert!(maybe_game("eldenring.exe"));
        assert!(!maybe_game("explorer.exe"));
        assert!(!maybe_game("chrome.exe"));
        assert!(!maybe_game("vlc.exe"));
        assert!(!maybe_game(""));
        // By hand, anything but the shell.
        assert!(can_add("chrome.exe"));
        assert!(!can_add("explorer.exe"));
    }

    #[test]
    fn running_apps_are_one_per_program_sorted_by_title() {
        let windows = [
            ("game.exe", "Zelda Like"),
            ("explorer.exe", "Documentos"),
            ("game.exe", "Game settings"),
            ("chrome.exe", "  Jogo no navegador  "),
            ("tool.exe", "   "),
        ]
        .map(|(exe, title)| (exe.to_string(), title.to_string()));
        let apps = running_apps(windows);
        let names: Vec<_> = apps
            .iter()
            .map(|app| (app.exe.as_str(), app.title.as_str()))
            .collect();
        assert_eq!(
            names,
            [
                ("chrome.exe", "Jogo no navegador"),
                ("game.exe", "Zelda Like")
            ]
        );
    }

    #[test]
    fn shortcuts_must_differ() {
        let both = OverlayShortcuts {
            interactive: Some("Control+Backquote".into()),
            toggle: Some("Control+Shift+Backquote".into()),
        };
        assert_eq!(parse_shortcuts(&both).unwrap().len(), 2);
        let same = OverlayShortcuts {
            interactive: Some("Control+Backquote".into()),
            toggle: Some("Control+Backquote".into()),
        };
        assert_eq!(parse_shortcuts(&same).unwrap_err(), "shortcut_duplicate");
        let invalid = OverlayShortcuts {
            interactive: Some("Control++".into()),
            toggle: None,
        };
        assert!(parse_shortcuts(&invalid).is_err());
    }

    #[test]
    fn exe_names_come_from_the_path() {
        assert_eq!(
            exe_name(r"C:\Program Files\Steam\steamapps\common\Game\Game.EXE"),
            "game.exe"
        );
        assert_eq!(exe_name("game.exe"), "game.exe");
    }

    #[test]
    fn monitors_must_have_a_size() {
        assert!(MONITOR.sane());
        assert!(!Rect {
            x: 0,
            y: 0,
            width: 0,
            height: 1080
        }
        .sane());
    }
}
