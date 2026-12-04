//! The overlay over games: a transparent window that lets clicks through, on
//! top of the game, that shows who is in the voice room and who speaks
//! (`index.html#game-overlay`, drawn from what the main window sends it as
//! `game-overlay-state`).
//!
//! Nothing is injected into the game: the window only sits above it, so it
//! shows over windowed and borderless fullscreen games, not over exclusive
//! fullscreen. On Windows, and on Linux in KDE Plasma and GNOME on Wayland
//! and in X11 sessions (see `native` for how each one works); on Wayland the
//! shortcuts go through the GlobalShortcuts portal (ptt.rs).
//!
//! Here also live the watcher of the window in the foreground (which game is
//! being played, and on which monitor) and the global shortcut that lets the
//! overlay take the mouse to move or hide the widget.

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

/// A rectangle of the desktop: in physical pixels on Windows, logical ones
/// on Linux (KWin's and GTK's).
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

/// The desktop and the shell of Windows, KDE Plasma and GNOME: never offered as games.
const SHELL: &[&str] = &[
    "explorer.exe",
    "applicationframehost.exe",
    "shellexperiencehost.exe",
    "startmenuexperiencehost.exe",
    "searchhost.exe",
    "searchapp.exe",
    "lockapp.exe",
    "textinputhost.exe",
    "systemsettings.exe",
    "plasmashell",
    "org.kde.plasmashell",
    "krunner",
    "org.kde.krunner",
    "kwin_wayland",
    "kwin_x11",
    "ksmserver-logout-greeter",
    "org.kde.polkit-kde-authentication-agent-1",
    "xwaylandvideobridge",
    "org.kde.xwaylandvideobridge",
    "gnome-shell",
    "org.gnome.shell",
    "org.gnome.shell.extensions",
];

/// Programs that cover the screen without being games, besides the shell:
/// browsers and video players in fullscreen. They can still be added by hand.
const NOT_GAMES: &[&str] = &[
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
    "firefox",
    "org.mozilla.firefox",
    "chromium",
    "chromium-browser",
    "org.chromium.chromium",
    "google-chrome",
    "com.google.chrome",
    "brave-browser",
    "com.brave.browser",
    "microsoft-edge",
    "vivaldi-stable",
    "vlc",
    "org.videolan.vlc",
    "mpv",
    "io.mpv.mpv",
    "org.kde.haruna",
    "totem",
    "org.gnome.totem",
    "org.gnome.showtime",
    "epiphany",
    "org.gnome.epiphany",
    "io.github.celluloid_player.celluloid",
    "discord",
    "com.discordapp.discord",
    "vesktop",
    "dev.vencord.vesktop",
    "obs",
    "com.obsproject.studio",
    // Big Picture covers the screen; the games it opens are other windows.
    "steam",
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
#[cfg_attr(not(windows), allow(dead_code))]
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
    pub(crate) game: AtomicIsize,
    shortcuts: Mutex<Vec<Shortcut>>,
    /// The shortcuts bound through the portal (Wayland).
    #[cfg(target_os = "linux")]
    portal: Mutex<Option<crate::ptt::portal::Binding>>,
    /// Increments on every bind and unbind through the portal: a dialog
    /// still open for an older bind is closed.
    #[cfg(target_os = "linux")]
    portal_generation: std::sync::Arc<AtomicU64>,
}

impl GameOverlay {
    fn shortcuts(&self) -> std::sync::MutexGuard<'_, Vec<Shortcut>> {
        self.shortcuts
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    #[cfg(target_os = "linux")]
    fn portal(&self) -> std::sync::MutexGuard<'_, Option<crate::ptt::portal::Binding>> {
        self.portal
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
            // Dropped when this thread ends: the watch stops with it.
            let follower = native::Watch::start(&app);
            let mut last: Option<Option<Foreground>> = None;
            loop {
                let watch = &app.state::<GameOverlay>().watch;
                if watch.load(Ordering::SeqCst) != generation {
                    return;
                }
                if let Some(now) = native::foreground(&app, &follower) {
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
    #[cfg(target_os = "linux")]
    if crate::ptt::wayland() {
        return bind_portal(app, shortcuts, on_event).await;
    }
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

/// Wayland lets no app read the keyboard of the others: the shortcuts
/// (already checked) are bound through the GlobalShortcuts portal, which may
/// let the user pick other keys in the system settings.
#[cfg(target_os = "linux")]
async fn bind_portal<R: Runtime>(
    app: AppHandle<R>,
    shortcuts: OverlayShortcuts,
    on_event: Channel<String>,
) -> Result<(), String> {
    use crate::ptt::portal;
    let state = app.state::<GameOverlay>();
    let generation = state.portal_generation.fetch_add(1, Ordering::SeqCst) + 1;
    let previous = state.portal().take();
    let requests: Vec<portal::Request> = [
        ("interactive", shortcuts.interactive),
        ("toggle", shortcuts.toggle),
    ]
    .into_iter()
    .filter_map(|(action, accelerator)| {
        Some(portal::Request {
            id: portal_id(action),
            description: match action {
                "toggle" => "Ativar ou desativar o overlay nos jogos",
                _ => "Mover ou ocultar o overlay nos jogos",
            },
            accelerator: accelerator?,
        })
    })
    .collect();
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Closing a session waits on D-Bus: here, not on the IPC thread.
        drop(previous);
        if requests.is_empty() {
            return Ok(());
        }
        let state = handle.state::<GameOverlay>();
        let counter = state.portal_generation.clone();
        let cancelled = move || counter.load(Ordering::SeqCst) != generation;
        let (binding, _) = portal::bind(
            requests,
            handle.config().identifier.clone(),
            Box::new(cancelled),
            Box::new(move |id, pressed| {
                if let (true, Some(action)) = (pressed, portal_action(id)) {
                    let _ = on_event.send(action.to_string());
                }
            }),
            "overlay-keys",
        )
        .map_err(|error| {
            eprintln!("noxxie: overlay shortcuts: {error}");
            "shortcut_register_failed".to_string()
        })?;
        let mut current = state.portal();
        // Unbound (or bound again) meanwhile: this one is dropped.
        if state.portal_generation.load(Ordering::SeqCst) != generation {
            return Err("shortcut_replaced".to_string());
        }
        *current = Some(binding);
        Ok(())
    })
    .await
    .map_err(|_| "shortcut_register_failed".to_string())?
}

/// The portal's id of an overlay action, kept stable: the system remembers
/// the key the user picked by it.
#[cfg(target_os = "linux")]
fn portal_id(action: &str) -> &'static str {
    match action {
        "toggle" => "game-overlay-toggle",
        _ => "game-overlay-interactive",
    }
}

#[cfg(target_os = "linux")]
fn portal_action(id: &str) -> Option<&'static str> {
    match id {
        "game-overlay-toggle" => Some("toggle"),
        "game-overlay-interactive" => Some("interactive"),
        _ => None,
    }
}

/// Releases the overlay's shortcuts.
#[tauri::command]
pub fn game_overlay_unbind<R: Runtime>(app: AppHandle<R>, state: State<'_, GameOverlay>) {
    release(&app, &state);
    #[cfg(target_os = "linux")]
    {
        state.portal_generation.fetch_add(1, Ordering::SeqCst);
        let bound = state.portal().take();
        // Closing a portal session waits on D-Bus: not on the IPC thread.
        std::thread::spawn(move || drop(bound));
    }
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

    /// Whether the overlay works, in the shape of Linux's answer (`setup` is
    /// GNOME's extension, which Windows doesn't need).
    #[derive(Clone, Copy, Debug, serde::Serialize)]
    pub struct Support {
        supported: bool,
        gnome: Option<()>,
    }

    /// The overlay over games works on every supported Windows.
    #[tauri::command]
    pub fn game_overlay_supported() -> Support {
        Support {
            supported: true,
            gnome: None,
        }
    }

    /// Only GNOME on Linux has modes to pick.
    #[tauri::command]
    pub fn game_overlay_gnome_mode(mode: String) -> Result<(), String> {
        let _ = mode;
        Err("game_overlay_unsupported".into())
    }

    /// Only GNOME on Linux has an extension to set up.
    #[tauri::command]
    pub fn game_overlay_setup(action: String) -> Result<(), String> {
        let _ = action;
        Err("game_overlay_unsupported".into())
    }

    /// Nothing to start on Windows: each look at the foreground asks the system.
    pub struct Watch;

    impl Watch {
        pub fn start<R: Runtime>(_app: &AppHandle<R>) -> Self {
            Watch
        }
    }

    /// What is in the foreground: `None` when unchanged for our purposes (the
    /// overlay itself took the focus, in the interactive mode), `Some(None)`
    /// for nothing worth an overlay.
    pub fn foreground<R: Runtime>(
        app: &AppHandle<R>,
        _watch: &Watch,
    ) -> Option<Option<Foreground>> {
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

/// What the window manager reports about the windows (Linux): KWin's script,
/// the GNOME Shell extension (gnome-extension/extension.js) and X11's
/// properties (x11_windows.rs) all say it in this shape; and how it becomes
/// the foreground the page follows. Kept apart from the window code to be tested.
#[cfg(target_os = "linux")]
pub(crate) mod wm {
    use super::{can_add, is_fullscreen, maybe_game, Foreground, Rect, MAX_TITLE};
    use serde::Deserialize;

    /// Follows the active window and reports it, and every change of its
    /// title, size, monitor or fullscreen state that matters.
    ///
    /// The overlay is a layer-shell surface: KWin lists it as a window with
    /// no class nor title, and may give it the focus as it appears, taking
    /// the keyboard from the game. Such a window of this app (`__APP_ID__`'s
    /// process) is reported as `other`, and right after it appears (not
    /// later: the interactive mode takes the keyboard on purpose) the focus
    /// goes back to the window that had it.
    pub const WATCH_SCRIPT: &str = r#"
const SERVICE = __SERVICE__, PATH = __PATH__, IFACE = __INTERFACE__, APP_ID = __APP_ID__;
const GRACE_MS = 3000;
const seen = {};
function windows() {
  return workspace.windowList ? workspace.windowList() : workspace.clientList();
}
function key(w) {
  return String(w.internalId);
}
function ourPid() {
  for (const w of windows()) {
    if (w.resourceClass === APP_ID || w.desktopFileName === APP_ID) return w.pid;
  }
  return -1;
}
function anonymous(w) {
  return !w.resourceClass && !w.desktopFileName;
}
function isOverlay(w) {
  return !!w && anonymous(w) && w.pid > 0 && w.pid === ourPid();
}
function setActive(w) {
  if (workspace.activeWindow !== undefined) workspace.activeWindow = w;
  else workspace.activeClient = w;
}
(workspace.windowAdded || workspace.clientAdded).connect(w => {
  if (anonymous(w)) seen[key(w)] = Date.now();
});
(workspace.windowRemoved || workspace.clientRemoved).connect(w => {
  delete seen[key(w)];
});
function rect(r) {
  return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
}
function describe(w) {
  if (!w || w.desktopWindow) return { kind: "none" };
  if (!w.normalWindow || isOverlay(w)) return { kind: "other" };
  return {
    kind: "window",
    class: String(w.resourceClass || ""),
    desktopFile: String(w.desktopFileName || ""),
    title: String(w.caption || ""),
    pid: w.pid || 0,
    fullScreen: !!w.fullScreen,
    noBorder: !!w.noBorder,
    frame: rect(w.frameGeometry),
    monitor: rect(workspace.clientArea(KWin.FullScreenArea, w)),
  };
}
let current = null;
let last = "";
const SIGNALS = ["fullScreenChanged", "captionChanged", "frameGeometryChanged", "outputChanged", "screenChanged"];
function report() {
  const json = JSON.stringify(describe(current));
  if (json === last) return;
  last = json;
  callDBus(SERVICE, PATH, IFACE, "Report", json);
}
function follow(w) {
  if (isOverlay(w)) {
    const appeared = seen[key(w)];
    if (appeared !== undefined && Date.now() - appeared < GRACE_MS && current && !isOverlay(current)) {
      setActive(current);
      return;
    }
  }
  if (current) {
    for (const name of SIGNALS) {
      try { if (current[name]) current[name].disconnect(report); } catch (e) {}
    }
  }
  current = w || null;
  if (current) {
    for (const name of SIGNALS) {
      if (current[name]) current[name].connect(report);
    }
  }
  report();
}
(workspace.windowActivated || workspace.clientActivated).connect(follow);
follow(workspace.activeWindow !== undefined ? workspace.activeWindow : workspace.activeClient);
"#;

    /// Reports once the windows open, as the taskbar lists them.
    pub const LIST_SCRIPT: &str = r#"
const windows = workspace.windowList ? workspace.windowList() : workspace.clientList();
const apps = [];
for (const w of windows) {
  if (!w.normalWindow || w.skipTaskbar) continue;
  apps.push({
    class: String(w.resourceClass || ""),
    desktopFile: String(w.desktopFileName || ""),
    title: String(w.caption || ""),
    pid: w.pid || 0,
  });
}
callDBus(__SERVICE__, __PATH__, __INTERFACE__, "Report", JSON.stringify(apps));
"#;

    /// The watch script for the app with this identifier (its main window's class).
    pub fn watch_script(identifier: &str) -> String {
        let quoted = serde_json::to_string(identifier).unwrap_or_else(|_| "\"\"".into());
        WATCH_SCRIPT.replace("__APP_ID__", &quoted)
    }

    /// Longest program name kept.
    const MAX_PROGRAM: usize = 128;

    #[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
    #[serde(tag = "kind", rename_all = "lowercase")]
    pub enum Report {
        /// No window, or the desktop.
        None,
        /// A panel, a popup, a layer surface (the overlay itself): nothing changes.
        Other,
        Window(Window),
    }

    #[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    pub struct Window {
        pub class: String,
        pub desktop_file: String,
        pub title: String,
        pub pid: u32,
        pub full_screen: bool,
        pub no_border: bool,
        pub frame: Rect,
        pub monitor: Rect,
    }

    /// A window of the list of open apps.
    #[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    pub struct App {
        pub class: String,
        pub desktop_file: String,
        pub title: String,
        pub pid: u32,
    }

    /// The program of a window, lowercase: its class (`steam_app_1245620`,
    /// `org.mozilla.firefox`), else its desktop file.
    pub fn program(class: &str, desktop_file: &str) -> String {
        let name = if class.trim().is_empty() {
            desktop_file
        } else {
            class
        };
        name.trim()
            .to_lowercase()
            .chars()
            .take(MAX_PROGRAM)
            .collect()
    }

    /// This app, to never take it for a game.
    pub struct Own {
        pub ids: Vec<String>,
        pub pid: u32,
    }

    impl Own {
        pub fn new(identifier: &str) -> Self {
            Own {
                ids: vec![identifier.to_lowercase(), "noxxie".into()],
                pid: std::process::id(),
            }
        }

        /// By its program, or its process outside the Flatpak (inside, KWin
        /// sees another pid than ours).
        pub fn owns(&self, class: &str, desktop_file: &str, pid: u32) -> bool {
            pid == self.pid
                || [class, desktop_file]
                    .iter()
                    .any(|name| self.ids.contains(&name.trim().to_lowercase()))
        }
    }

    /// What is in the foreground, as `native::foreground` says it.
    pub fn foreground(report: &Report, own: &Own) -> Option<Option<Foreground>> {
        let window = match report {
            Report::None => return Some(None),
            Report::Other => return None,
            Report::Window(window) => window,
        };
        if own.owns(&window.class, &window.desktop_file, window.pid) || !window.monitor.sane() {
            return Some(None);
        }
        let exe = program(&window.class, &window.desktop_file);
        // No class nor desktop file: a layer surface (the overlay itself, if
        // the script missed it), never a game; nothing changes.
        if exe.is_empty() {
            return None;
        }
        if !can_add(&exe) {
            return Some(None);
        }
        let fullscreen = maybe_game(&exe)
            && (window.full_screen
                || is_fullscreen(window.frame, window.monitor, false, !window.no_border));
        Some(Some(Foreground {
            exe,
            title: window.title.trim().chars().take(MAX_TITLE).collect(),
            monitor: window.monitor,
            fullscreen,
        }))
    }

    /// The open apps from the list KWin reported, without this one.
    pub fn apps(json: &str, own: &Own) -> Vec<(String, String)> {
        others(
            serde_json::from_str::<Vec<App>>(json).unwrap_or_default(),
            own,
        )
    }

    /// The open apps, without this one, as (program, title).
    pub fn others(apps: Vec<App>, own: &Own) -> Vec<(String, String)> {
        apps.into_iter()
            .filter(|app| !own.owns(&app.class, &app.desktop_file, app.pid))
            .map(|app| (program(&app.class, &app.desktop_file), app.title))
            .collect()
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        const MONITOR: Rect = Rect {
            x: 0,
            y: 0,
            width: 2560,
            height: 1440,
        };

        fn own() -> Own {
            Own {
                ids: vec!["dev.noxxie.desktop".into(), "noxxie".into()],
                pid: 4242,
            }
        }

        fn window(class: &str, full_screen: bool, no_border: bool, frame: Rect) -> Report {
            Report::Window(Window {
                class: class.into(),
                desktop_file: String::new(),
                title: " Elden Ring ".into(),
                pid: 99,
                full_screen,
                no_border,
                frame,
                monitor: MONITOR,
            })
        }

        #[test]
        fn reports_parse_from_the_script() {
            let json = r#"{"kind":"window","class":"steam_app_1245620","desktopFile":"","title":"ELDEN RING","pid":7,"fullScreen":true,"noBorder":true,"frame":{"x":0,"y":0,"width":2560,"height":1440},"monitor":{"x":0,"y":0,"width":2560,"height":1440}}"#;
            let report: Report = serde_json::from_str(json).unwrap();
            assert!(
                matches!(&report, Report::Window(w) if w.full_screen && w.class == "steam_app_1245620")
            );
            assert_eq!(
                serde_json::from_str::<Report>(r#"{"kind":"none"}"#).unwrap(),
                Report::None
            );
            assert_eq!(
                serde_json::from_str::<Report>(r#"{"kind":"other"}"#).unwrap(),
                Report::Other
            );
        }

        #[test]
        fn fullscreen_games_count() {
            let game = foreground(&window("steam_app_1245620", true, true, MONITOR), &own());
            let game = game.unwrap().unwrap();
            assert!(game.fullscreen);
            assert_eq!(game.exe, "steam_app_1245620");
            assert_eq!(game.title, "Elden Ring");
            assert_eq!(game.monitor, MONITOR);
            // Borderless over the whole monitor, without the fullscreen state.
            let borderless = foreground(&window("factorio", false, true, MONITOR), &own());
            assert!(borderless.unwrap().unwrap().fullscreen);
        }

        #[test]
        fn windows_browsers_and_this_app_do_not() {
            let small = Rect {
                x: 10,
                y: 10,
                width: 800,
                height: 600,
            };
            let windowed = foreground(&window("factorio", false, false, small), &own());
            assert!(!windowed.unwrap().unwrap().fullscreen);
            let video = foreground(&window("org.mozilla.firefox", true, true, MONITOR), &own());
            assert!(!video.unwrap().unwrap().fullscreen);
            assert_eq!(
                foreground(&window("plasmashell", true, true, MONITOR), &own()),
                Some(None)
            );
            assert_eq!(
                foreground(&window("dev.noxxie.desktop", true, true, MONITOR), &own()),
                Some(None)
            );
            // The overlay or a panel took the focus: nothing changes.
            assert_eq!(foreground(&Report::Other, &own()), None);
            assert_eq!(foreground(&Report::None, &own()), Some(None));
            // A window without class nor desktop file (the overlay's layer
            // surface, as KWin lists it): nothing changes either, or the
            // overlay would close as soon as it gets the focus, and open again.
            assert_eq!(foreground(&window("", false, false, MONITOR), &own()), None);
        }

        #[test]
        fn the_watch_script_knows_this_app() {
            let script = watch_script("dev.noxxie.desktop.test");
            assert!(script.contains(r#"APP_ID = "dev.noxxie.desktop.test""#));
            assert!(!script.contains("__APP_ID__"));
        }

        #[test]
        fn programs_come_from_the_class_or_the_desktop_file() {
            assert_eq!(program("Steam_App_1", "x"), "steam_app_1");
            assert_eq!(program(" ", "org.kde.Dolphin"), "org.kde.dolphin");
        }

        #[test]
        fn the_list_leaves_this_app_out() {
            let json = r#"[{"class":"noxxie","desktopFile":"","title":"noxxie","pid":1},{"class":"steam_app_1","desktopFile":"","title":"Game","pid":2}]"#;
            assert_eq!(
                apps(json, &own()),
                vec![("steam_app_1".to_string(), "Game".to_string())]
            );
            assert!(apps("not json", &own()).is_empty());
        }
    }
}

/// On Linux the overlay works in three ways, picked once by the session:
///
/// - KDE Plasma on Wayland: KWin says what is in front (kwin.rs) and the
///   overlay is a layer-shell surface over the game's monitor (layer_shell.rs).
/// - GNOME on Wayland: the app's GNOME Shell extension says what is in front
///   and keeps the overlay above the game (gnome_shell.rs); the overlay is a
///   fullscreen window on the game's monitor.
/// - GNOME on Wayland, by default: through XWayland, in a helper process
///   (xwayland_overlay.rs) that shows the X11 overlay below; the window in
///   front is read from XWayland. Or, if the person picks it, through the
///   app's GNOME Shell extension, as above.
/// - X11 (GNOME on Xorg and any other desktop): the window manager's
///   properties say what is in front (x11_windows.rs) and the overlay is an
///   override-redirect window, which no window manager stacks below the
///   others. It needs a compositor, for the transparency.
///
/// The window commands are synchronous: GTK only runs on its main thread,
/// where Tauri runs those.
#[cfg(target_os = "linux")]
pub mod native {
    use super::{running_apps, wm, Foreground, GameOverlay, Rect, RunningApp, LABEL};
    use crate::layer_shell::{self, is_wayland, Keyboard, LayerShell};
    use crate::overlay::{pick_monitor, Target};
    use crate::{gnome_shell, kwin, x11_windows, xwayland_overlay};
    use gtk::prelude::*;
    use serde::Serialize;
    use std::sync::{
        atomic::{AtomicU8, Ordering},
        Arc, Mutex, OnceLock,
    };
    use std::time::Duration;
    use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum Backend {
        Kde,
        Gnome,
        X11,
    }

    static BACKEND: OnceLock<Option<Backend>> = OnceLock::new();

    /// The session's way, found once on the GTK main thread.
    fn detect() -> Option<Backend> {
        *BACKEND.get_or_init(|| {
            let display = gtk::gdk::Display::default()?;
            if display.type_().name().contains("X11") {
                return Some(Backend::X11);
            }
            if !is_wayland(&display) {
                return None;
            }
            if LayerShell::get().is_some_and(LayerShell::supported) && kwin::available() {
                return Some(Backend::Kde);
            }
            gnome_shell::running().then_some(Backend::Gnome)
        })
    }

    /// The session's way, from any thread, once [`detect`] ran (the page asks
    /// for the support before anything else).
    fn backend() -> Option<Backend> {
        BACKEND.get().copied().flatten()
    }

    /// How the overlay works in GNOME on Wayland: through XWayland (the
    /// default: nothing to install, for the games GNOME runs on XWayland,
    /// nearly all of them), or through the app's GNOME Shell extension (also
    /// for games that are Wayland windows).
    #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, serde::Deserialize)]
    #[serde(rename_all = "lowercase")]
    pub enum GnomeMode {
        Xwayland,
        Extension,
    }

    /// 0 until read from its file, then 1 (XWayland) or 2 (extension).
    static MODE: AtomicU8 = AtomicU8::new(0);
    const MODE_FILE: &str = "game-overlay-gnome-mode";

    fn mode_file<R: Runtime>(app: &AppHandle<R>) -> Option<std::path::PathBuf> {
        app.path()
            .app_config_dir()
            .ok()
            .map(|dir| dir.join(MODE_FILE))
    }

    /// The mode the person picked (XWayland until they pick the extension).
    fn gnome_mode<R: Runtime>(app: &AppHandle<R>) -> GnomeMode {
        match MODE.load(Ordering::SeqCst) {
            2 => GnomeMode::Extension,
            1 => GnomeMode::Xwayland,
            _ => {
                let saved = mode_file(app)
                    .and_then(|file| std::fs::read_to_string(file).ok())
                    .filter(|text| text.trim() == "extension")
                    .map_or(GnomeMode::Xwayland, |_| GnomeMode::Extension);
                store_mode(saved);
                saved
            }
        }
    }

    fn store_mode(mode: GnomeMode) {
        let value = match mode {
            GnomeMode::Xwayland => 1,
            GnomeMode::Extension => 2,
        };
        MODE.store(value, Ordering::SeqCst);
    }

    /// GNOME on Wayland through XWayland (the default mode).
    fn xwayland<R: Runtime>(app: &AppHandle<R>) -> bool {
        backend() == Some(Backend::Gnome) && gnome_mode(app) == GnomeMode::Xwayland
    }

    /// Runs [`detect`] on the main thread.
    async fn detect_on_main<R: Runtime>(app: &AppHandle<R>) -> Option<Backend> {
        if let Some(backend) = BACKEND.get() {
            return *backend;
        }
        let (tx, rx) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || {
            let _ = tx.send(detect());
        })
        .ok()?;
        tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
            .await
            .ok()
            .flatten()
    }

    /// The window the overlay gives the keyboard back to (X11).
    pub fn foreground_hwnd() -> Option<isize> {
        // In GNOME through XWayland the helper process finds the game itself.
        if backend() != Some(Backend::X11) {
            return None;
        }
        x11_windows::active()
            .and_then(|(_, window)| window)
            .map(|window| window as isize)
    }

    /// Whether the overlay works here; in GNOME on Wayland, also its mode
    /// and, in the extension's, where the extension stands (`setup`), which
    /// the settings help to install.
    #[derive(Clone, Copy, Debug, Serialize)]
    pub struct Support {
        supported: bool,
        gnome: Option<Gnome>,
    }

    #[derive(Clone, Copy, Debug, Serialize)]
    pub struct Gnome {
        mode: GnomeMode,
        setup: Option<gnome_shell::Setup>,
    }

    #[tauri::command]
    pub async fn game_overlay_supported<R: Runtime>(app: AppHandle<R>) -> Support {
        match detect_on_main(&app).await {
            Some(Backend::Gnome) => gnome_support(&app).await,
            Some(_) => Support {
                supported: true,
                gnome: None,
            },
            None => Support {
                supported: false,
                gnome: None,
            },
        }
    }

    async fn gnome_support<R: Runtime>(app: &AppHandle<R>) -> Support {
        let mode = gnome_mode(app);
        match mode {
            GnomeMode::Xwayland => {
                // XWayland answers: the app reaches its X11 display.
                let reachable =
                    tauri::async_runtime::spawn_blocking(|| x11_windows::active().is_some())
                        .await
                        .unwrap_or(false);
                Support {
                    supported: reachable,
                    gnome: Some(Gnome { mode, setup: None }),
                }
            }
            GnomeMode::Extension => {
                let setup = tauri::async_runtime::spawn_blocking(gnome_shell::setup)
                    .await
                    .unwrap_or(gnome_shell::Setup::Error);
                Support {
                    supported: setup == gnome_shell::Setup::Ready,
                    gnome: Some(Gnome {
                        mode,
                        setup: Some(setup),
                    }),
                }
            }
        }
    }

    /// Picks the GNOME mode, kept for the next runs; the overlay open closes
    /// (the page opens it again the new way).
    #[tauri::command]
    pub async fn game_overlay_gnome_mode<R: Runtime>(
        app: AppHandle<R>,
        mode: GnomeMode,
    ) -> Result<Support, String> {
        if detect_on_main(&app).await != Some(Backend::Gnome) {
            return Err("game_overlay_unsupported".into());
        }
        let file = mode_file(&app).ok_or("game_overlay_failed")?;
        let text = match mode {
            GnomeMode::Xwayland => "xwayland",
            GnomeMode::Extension => "extension",
        };
        if let Some(dir) = file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        std::fs::write(&file, text).map_err(|error| {
            eprintln!("noxxie: overlay mode: {error}");
            "game_overlay_failed".to_string()
        })?;
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || game_overlay_hide(handle));
        store_mode(mode);
        Ok(gnome_support(&app).await)
    }

    /// What the settings do with the GNOME Shell extension.
    #[derive(Clone, Copy, Debug, serde::Deserialize)]
    #[serde(rename_all = "lowercase")]
    pub enum SetupAction {
        Install,
        Enable,
    }

    /// Installs or turns on the GNOME Shell extension; answers where it stands then.
    #[tauri::command]
    pub async fn game_overlay_setup<R: Runtime>(
        app: AppHandle<R>,
        action: SetupAction,
    ) -> Result<gnome_shell::Setup, String> {
        if detect_on_main(&app).await != Some(Backend::Gnome) {
            return Err("game_overlay_unsupported".into());
        }
        tauri::async_runtime::spawn_blocking(move || match action {
            SetupAction::Install => gnome_shell::install(),
            SetupAction::Enable => gnome_shell::enable(),
        })
        .await
        .map_err(|_| "gnome_extension_failed".to_string())?
        .map_err(|error| {
            eprintln!("noxxie: gnome extension: {error}");
            "gnome_extension_failed".to_string()
        })
    }

    /// The script's name in KWin: apart for each build of the app (test builds
    /// have their own identifier).
    fn script_name<R: Runtime>(app: &AppHandle<R>, what: &str) -> String {
        format!("{}-{what}", app.config().identifier)
    }

    /// How the window in front is known, while the watch runs.
    enum Source<R: Runtime> {
        /// The KWin script's last report.
        Kde {
            latest: Arc<Mutex<Option<wm::Report>>>,
            _script: Option<kwin::Script>,
        },
        /// Asked at every look to the GNOME Shell extension, or to XWayland,
        /// by the mode picked (which may change while the watch runs).
        Gnome(AppHandle<R>),
        /// Read from the X11 properties at every look.
        X11,
        None,
    }

    pub struct Watch<R: Runtime> {
        source: Source<R>,
        own: wm::Own,
    }

    impl<R: Runtime> Watch<R> {
        pub fn start(app: &AppHandle<R>) -> Self {
            let source = match backend() {
                Some(Backend::Kde) => {
                    let latest = Arc::new(Mutex::new(None));
                    let sink = latest.clone();
                    let script = kwin::start(
                        script_name(app, "game-watch"),
                        wm::watch_script(&app.config().identifier),
                        Box::new(
                            move |json| match serde_json::from_str::<wm::Report>(&json) {
                                Ok(report) => {
                                    *sink.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) =
                                        Some(report);
                                }
                                Err(error) => eprintln!("noxxie: game watch: {error}"),
                            },
                        ),
                    )
                    .map_err(|error| eprintln!("noxxie: game watch: {error}"))
                    .ok();
                    Source::Kde {
                        latest,
                        _script: script,
                    }
                }
                Some(Backend::Gnome) => Source::Gnome(app.clone()),
                Some(Backend::X11) => Source::X11,
                None => Source::None,
            };
            Watch {
                source,
                own: wm::Own::new(&app.config().identifier),
            }
        }
    }

    /// What is in the foreground: `None` when unchanged for our purposes (the
    /// overlay itself took the focus, in the interactive mode), `Some(None)`
    /// for nothing worth an overlay.
    pub fn foreground<R: Runtime>(
        _app: &AppHandle<R>,
        watch: &Watch<R>,
    ) -> Option<Option<Foreground>> {
        let report = match &watch.source {
            Source::Kde { latest, .. } => latest
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .clone(),
            Source::Gnome(app) if gnome_mode(app) == GnomeMode::Xwayland => {
                x11_windows::active().map(|(report, _)| report)
            }
            Source::Gnome(_) => gnome_shell::active().and_then(|json| {
                serde_json::from_str::<wm::Report>(&json)
                    .map_err(|error| eprintln!("noxxie: game watch: {error}"))
                    .ok()
            }),
            Source::X11 => x11_windows::active().map(|(report, _)| report),
            Source::None => None,
        };
        match report {
            Some(report) => wm::foreground(&report, &watch.own),
            None => Some(None),
        }
    }

    /// The apps with a window open, to add one by hand as a game.
    #[tauri::command]
    pub async fn game_list_apps<R: Runtime>(app: AppHandle<R>) -> Vec<RunningApp> {
        let name = script_name(&app, "app-list");
        let own = wm::Own::new(&app.config().identifier);
        let backend = detect_on_main(&app).await;
        let xwayland_mode = xwayland(&app);
        tauri::async_runtime::spawn_blocking(move || {
            let windows = match backend {
                Some(Backend::Kde) => {
                    kwin::ask(name, wm::LIST_SCRIPT.into(), Duration::from_secs(3))
                        .map(|json| wm::apps(&json, &own))
                }
                Some(Backend::Gnome) if xwayland_mode => {
                    Ok(wm::others(x11_windows::windows(), &own))
                }
                Some(Backend::Gnome) => gnome_shell::windows()
                    .map(|json| wm::apps(&json, &own))
                    .ok_or_else(|| "gnome_no_answer".to_string()),
                Some(Backend::X11) => Ok(wm::others(x11_windows::windows(), &own)),
                None => Err("game_overlay_unsupported".to_string()),
            };
            match windows {
                Ok(windows) => running_apps(windows),
                Err(error) => {
                    eprintln!("noxxie: open apps: {error}");
                    Vec::new()
                }
            }
        })
        .await
        .unwrap_or_default()
    }

    /// The desktop's monitor at `rect` and its index: `rect` in logical pixels
    /// (KWin's and GNOME's), or in physical ones (X11's), which GDK divides
    /// by its scale.
    fn gdk_monitor(rect: Rect, physical: bool) -> Option<(i32, gtk::gdk::Monitor)> {
        let monitors = layer_shell::monitors();
        let geometry: Vec<_> = monitors
            .iter()
            .map(|(monitor, (x, y, width, height))| {
                let scale = if physical {
                    monitor.scale_factor().max(1)
                } else {
                    1
                };
                (x * scale, y * scale, width * scale, height * scale)
            })
            .collect();
        let target = Target {
            x: Some(rect.x),
            y: Some(rect.y),
            width: rect.width as u32,
            height: rect.height as u32,
        };
        let index = pick_monitor(&geometry, target)?;
        monitors
            .into_iter()
            .nth(index)
            .map(|(monitor, _)| (index as i32, monitor))
    }

    /// The overlay's window, hidden, its clicks going through.
    fn build<R: Runtime>(
        app: &AppHandle<R>,
        title: &str,
        resizable: bool,
    ) -> Result<(WebviewWindow<R>, gtk::ApplicationWindow), String> {
        let mut builder = WebviewWindowBuilder::new(
            app,
            LABEL,
            WebviewUrl::App("index.html#game-overlay".into()),
        )
        .title(title)
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(resizable)
        .skip_taskbar(true)
        .always_on_top(true)
        .focused(false)
        .focusable(false)
        .visible(false);
        // The XWayland helper is another process: its web storage apart from the app's.
        if std::env::args().any(|arg| arg == xwayland_overlay::ARG) {
            if let Ok(cache) = app.path().app_cache_dir() {
                builder = builder.data_directory(cache.join("xwayland-overlay"));
            }
        }
        let window = builder.build().map_err(|error| error.to_string())?;
        match window.gtk_window() {
            Ok(gtk_window) => {
                // Clicks go to the game. On the widget, not only its GdkWindow:
                // GTK restores the window's input region from the widget's on
                // every resize, like the one that covers the monitor.
                gtk_window.input_shape_combine_region(Some(&gtk::cairo::Region::create()));
                // Never asks for the keyboard while the game is played.
                gtk_window.set_accept_focus(false);
                Ok((window, gtk_window))
            }
            Err(error) => {
                let _ = window.destroy();
                Err(error.to_string())
            }
        }
    }

    fn reveal<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
        let shown = (|| -> tauri::Result<()> {
            window.show()?;
            window.set_ignore_cursor_events(true)
        })();
        shown.map_err(|error| {
            let _ = window.destroy();
            error.to_string()
        })
    }

    /// Shows the overlay over `monitor` (the game's), or moves it there.
    #[tauri::command]
    pub fn game_overlay_show<R: Runtime>(app: AppHandle<R>, monitor: Rect) -> Result<(), String> {
        if !monitor.sane() {
            return Err("monitor_invalid".into());
        }
        match detect() {
            Some(Backend::Kde) => show_layered(&app, monitor),
            Some(Backend::Gnome) if xwayland(&app) => xwayland_overlay::show(&app, monitor),
            Some(Backend::Gnome) => show_gnome(&app, monitor),
            Some(Backend::X11) => show_x11(&app, monitor),
            None => Err("game_overlay_unsupported".into()),
        }
    }

    /// KDE Plasma: a layer-shell surface in the overlay layer of the monitor.
    fn show_layered<R: Runtime>(app: &AppHandle<R>, monitor: Rect) -> Result<(), String> {
        let shell = LayerShell::get().ok_or("game_overlay_unsupported")?;
        let gdk_monitor = gdk_monitor(monitor, false).map(|(_, monitor)| monitor);
        if let Some(window) = app.get_webview_window(LABEL) {
            let gtk_window = window.gtk_window().map_err(|error| error.to_string())?;
            // The surface is mapped again on the other monitor.
            shell.set_monitor(gtk_window.upcast_ref(), gdk_monitor.as_ref());
            return Ok(());
        }
        let (window, gtk_window) = build(app, "noxxie overlay", false)?;
        let layered = is_wayland(&gtk_window.display())
            && shell.attach(gtk_window.upcast_ref(), gdk_monitor.as_ref());
        if !layered {
            let _ = window.destroy();
            return Err("game_overlay_unsupported".into());
        }
        // The KWin script also hands the focus back if the desktop gives it anyway.
        shell.keyboard(gtk_window.upcast_ref(), Keyboard::None);
        reveal(&window)
    }

    /// The title that names the overlay's window to the GNOME Shell extension:
    /// apart for each run of the app.
    fn gnome_title() -> &'static str {
        static TITLE: OnceLock<String> = OnceLock::new();
        TITLE.get_or_init(|| {
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|elapsed| elapsed.as_nanos())
                .unwrap_or_default();
            format!(
                "noxxie overlay {:x}",
                nanos ^ u128::from(std::process::id())
            )
        })
    }

    /// GNOME on Wayland with the extension: a window the size of the monitor,
    /// which the extension puts over it, keeps above the game and gives the
    /// focus back from. Not in fullscreen: GNOME draws fullscreen windows
    /// over black, which covered the game behind the transparent overlay.
    fn show_gnome<R: Runtime>(app: &AppHandle<R>, monitor: Rect) -> Result<(), String> {
        let size = tauri::LogicalSize::new(monitor.width, monitor.height);
        let place = || {
            gnome_shell::place(monitor).map_err(|error| {
                eprintln!("noxxie: gnome overlay: {error}");
                "game_overlay_failed".to_string()
            })
        };
        if let Some(window) = app.get_webview_window(LABEL) {
            window.set_size(size).map_err(|error| error.to_string())?;
            return place();
        }
        let (window, _) = build(app, gnome_title(), true)?;
        // Named and placed before it appears, so the extension takes it from the start.
        let named = window
            .set_size(size)
            .map_err(|error| error.to_string())
            .and_then(|()| {
                gnome_shell::track(gnome_title()).map_err(|error| {
                    eprintln!("noxxie: gnome overlay: {error}");
                    "game_overlay_unsupported".to_string()
                })
            })
            .and_then(|()| place());
        if let Err(error) = named {
            let _ = window.destroy();
            gnome_shell::untrack();
            return Err(error);
        }
        reveal(&window).inspect_err(|_| gnome_shell::untrack())
    }

    /// X11: an override-redirect window over the monitor, above every window.
    fn show_x11<R: Runtime>(app: &AppHandle<R>, monitor: Rect) -> Result<(), String> {
        let area = gdk_monitor(monitor, true).map(|(_, monitor)| monitor.geometry());
        let place = |gtk_window: &gtk::ApplicationWindow| {
            if let Some(area) = &area {
                gtk_window.move_(area.x(), area.y());
                gtk_window.resize(area.width(), area.height());
            }
        };
        if let Some(window) = app.get_webview_window(LABEL) {
            let gtk_window = window.gtk_window().map_err(|error| error.to_string())?;
            place(&gtk_window);
            return Ok(());
        }
        let (window, gtk_window) = build(app, "noxxie overlay", true)?;
        // Without a compositor the transparent window would hide the game.
        let composited =
            GtkWindowExt::screen(&gtk_window).is_some_and(|screen| screen.is_composited());
        gtk_window.realize();
        let gdk_window = gtk_window.window();
        let (true, Some(gdk_window)) = (composited, gdk_window) else {
            let _ = window.destroy();
            return Err("game_overlay_unsupported".into());
        };
        // Before it is mapped: the window manager never takes it.
        gdk_window.set_override_redirect(true);
        place(&gtk_window);
        reveal(&window)
    }

    /// Closes the overlay, if open.
    #[tauri::command]
    pub fn game_overlay_hide<R: Runtime>(app: AppHandle<R>) {
        xwayland_overlay::hide();
        if let Some(window) = app.get_webview_window(LABEL) {
            let _ = window.destroy();
            if backend() == Some(Backend::Gnome) {
                gnome_shell::untrack();
            }
        }
    }

    /// The X11 window of the overlay.
    fn xid(gtk_window: &gtk::ApplicationWindow) -> Option<u32> {
        let gdk_window = gtk_window.window()?;
        let x11 = gdk_window.downcast::<gdkx11::X11Window>().ok()?;
        u32::try_from(x11.xid()).ok()
    }

    /// In the interactive mode the overlay takes the mouse and the keyboard
    /// (to move or hide the widget); after it, the keyboard goes back to the
    /// game.
    #[tauri::command]
    pub fn game_overlay_interactive<R: Runtime>(
        app: AppHandle<R>,
        interactive: bool,
    ) -> Result<(), String> {
        if xwayland(&app) {
            return xwayland_overlay::interactive(interactive);
        }
        let Some(window) = app.get_webview_window(LABEL) else {
            return Ok(());
        };
        let gtk_window = window.gtk_window().map_err(|error| error.to_string())?;
        // The widget's input region, which GTK keeps across resizes (see `build`).
        if interactive {
            gtk_window.input_shape_combine_region(None);
        } else {
            gtk_window.input_shape_combine_region(Some(&gtk::cairo::Region::create()));
        }
        window
            .set_ignore_cursor_events(!interactive)
            .map_err(|error| error.to_string())?;
        match backend() {
            Some(Backend::Kde) => {
                if let Some(shell) = LayerShell::get() {
                    let keyboard = if interactive {
                        Keyboard::Exclusive
                    } else {
                        Keyboard::None
                    };
                    shell.keyboard(gtk_window.upcast_ref(), keyboard);
                }
                // KWin gives the keyboard back to the window in front, the game.
                (|| -> tauri::Result<()> {
                    window.set_focusable(interactive)?;
                    if interactive {
                        window.set_focus()?;
                    }
                    Ok(())
                })()
                .map_err(|error| error.to_string())
            }
            Some(Backend::Gnome) => {
                gtk_window.set_accept_focus(interactive);
                // Only the Shell may move the focus between windows on Wayland.
                gnome_shell::interactive(interactive).map_err(|error| {
                    eprintln!("noxxie: gnome overlay: {error}");
                    "game_overlay_interactive_failed".to_string()
                })
            }
            Some(Backend::X11) => {
                if interactive {
                    if let Some(overlay) = xid(&gtk_window) {
                        x11_windows::focus(overlay, false);
                    }
                } else {
                    let game = app.state::<GameOverlay>().game.load(Ordering::SeqCst);
                    if let Ok(game) = u32::try_from(game) {
                        if game != 0 {
                            x11_windows::focus(game, true);
                        }
                    }
                }
                Ok(())
            }
            None => Ok(()),
        }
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
