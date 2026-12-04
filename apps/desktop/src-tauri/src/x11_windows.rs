//! What the window manager of an X11 session says about the windows (any
//! desktop: GNOME on Xorg, KDE Plasma on X11, Xfce, Cinnamon, MATE...),
//! through the EWMH properties every one of them keeps on the windows and
//! on the root window: the active window, its program, title, state and
//! frame, the open windows, and the monitors (RandR).
//!
//! Positions are in X11's pixels: physical ones (GDK divides them by its
//! scale).

use crate::game_overlay::wm::{App, Report, Window};
use crate::game_overlay::Rect;
use std::sync::{Mutex, OnceLock};
use x11rb::connection::Connection;
use x11rb::protocol::randr::ConnectionExt as _;
use x11rb::protocol::xproto::{
    self, AtomEnum, ClientMessageEvent, ConnectionExt as _, EventMask, InputFocus,
};
use x11rb::rust_connection::RustConnection;

x11rb::atom_manager! {
    pub Atoms: AtomsCookie {
        _NET_ACTIVE_WINDOW,
        _NET_CLIENT_LIST,
        _NET_WM_PID,
        _NET_WM_NAME,
        _NET_WM_STATE,
        _NET_WM_STATE_FULLSCREEN,
        _NET_WM_STATE_MAXIMIZED_VERT,
        _NET_WM_STATE_MAXIMIZED_HORZ,
        _NET_WM_STATE_SKIP_TASKBAR,
        _NET_WM_WINDOW_TYPE,
        _NET_WM_WINDOW_TYPE_NORMAL,
        _NET_WM_WINDOW_TYPE_DESKTOP,
        _NET_FRAME_EXTENTS,
        _GTK_APPLICATION_ID,
        UTF8_STRING,
    }
}

/// Longest property read, in 32-bit units (a title, a list of windows).
const MAX_PROPERTY: u32 = 4096;
const MAX_WINDOWS: usize = 500;

struct X11 {
    connection: RustConnection,
    root: xproto::Window,
    atoms: Atoms,
}

/// One connection for the app, opened at the first use; `None` outside X11.
fn with<T>(run: impl FnOnce(&X11) -> Option<T>) -> Option<T> {
    static X: OnceLock<Option<Mutex<X11>>> = OnceLock::new();
    let x = X
        .get_or_init(|| {
            let open = || -> Result<X11, Box<dyn std::error::Error>> {
                let (connection, screen) = x11rb::connect(None)?;
                let root = connection.setup().roots[screen].root;
                let atoms = Atoms::new(&connection)?.reply()?;
                Ok(X11 {
                    connection,
                    root,
                    atoms,
                })
            };
            open()
                .map_err(|error| eprintln!("noxxie: x11: {error}"))
                .ok()
                .map(Mutex::new)
        })
        .as_ref()?;
    let x = x.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    run(&x)
}

impl X11 {
    fn property(
        &self,
        window: xproto::Window,
        property: u32,
        kind: impl Into<u32>,
    ) -> Option<xproto::GetPropertyReply> {
        self.connection
            .get_property(false, window, property, kind.into(), 0, MAX_PROPERTY)
            .ok()?
            .reply()
            .ok()
            .filter(|reply| reply.format != 0)
    }

    fn numbers(&self, window: xproto::Window, property: u32, kind: impl Into<u32>) -> Vec<u32> {
        self.property(window, property, kind)
            .and_then(|reply| reply.value32().map(Iterator::collect))
            .unwrap_or_default()
    }

    fn text(&self, window: xproto::Window, property: u32, kind: impl Into<u32>) -> Option<String> {
        self.property(window, property, kind)
            .map(|reply| String::from_utf8_lossy(&reply.value).into_owned())
    }

    fn active(&self) -> Option<xproto::Window> {
        self.numbers(self.root, self.atoms._NET_ACTIVE_WINDOW, AtomEnum::WINDOW)
            .first()
            .copied()
            .filter(|&window| window != x11rb::NONE)
    }

    fn class(&self, window: xproto::Window) -> String {
        self.text(window, AtomEnum::WM_CLASS.into(), AtomEnum::STRING)
            .map(|class| wm_class(&class))
            .unwrap_or_default()
    }

    fn title(&self, window: xproto::Window) -> String {
        self.text(window, self.atoms._NET_WM_NAME, self.atoms.UTF8_STRING)
            .or_else(|| self.text(window, AtomEnum::WM_NAME.into(), AtomEnum::ANY))
            .unwrap_or_default()
    }

    /// The GTK application id, X11's closest to a desktop file.
    fn app_id(&self, window: xproto::Window) -> String {
        self.text(
            window,
            self.atoms._GTK_APPLICATION_ID,
            self.atoms.UTF8_STRING,
        )
        .unwrap_or_default()
    }

    fn pid(&self, window: xproto::Window) -> u32 {
        self.numbers(window, self.atoms._NET_WM_PID, AtomEnum::CARDINAL)
            .first()
            .copied()
            .unwrap_or(0)
    }

    fn kind(&self, window: xproto::Window) -> Kind {
        let types = self.numbers(window, self.atoms._NET_WM_WINDOW_TYPE, AtomEnum::ATOM);
        match types.first() {
            None => Kind::Normal,
            Some(&kind) if kind == self.atoms._NET_WM_WINDOW_TYPE_NORMAL => Kind::Normal,
            Some(&kind) if kind == self.atoms._NET_WM_WINDOW_TYPE_DESKTOP => Kind::Desktop,
            Some(_) => Kind::Other,
        }
    }

    /// The window's area on the screen, without the frame the window manager adds.
    fn frame(&self, window: xproto::Window) -> Option<Rect> {
        let geometry = self.connection.get_geometry(window).ok()?.reply().ok()?;
        let at = self
            .connection
            .translate_coordinates(window, self.root, 0, 0)
            .ok()?
            .reply()
            .ok()?;
        Some(Rect {
            x: at.dst_x.into(),
            y: at.dst_y.into(),
            width: geometry.width.into(),
            height: geometry.height.into(),
        })
    }

    fn monitors(&self) -> Vec<Rect> {
        let monitors: Vec<Rect> = self
            .connection
            .randr_get_monitors(self.root, true)
            .ok()
            .and_then(|cookie| cookie.reply().ok())
            .map(|reply| {
                reply
                    .monitors
                    .iter()
                    .map(|monitor| Rect {
                        x: monitor.x.into(),
                        y: monitor.y.into(),
                        width: monitor.width.into(),
                        height: monitor.height.into(),
                    })
                    .collect()
            })
            .unwrap_or_default();
        if !monitors.is_empty() {
            return monitors;
        }
        // Without RandR: the whole screen.
        let screen = &self.connection.setup().roots;
        screen
            .iter()
            .find(|screen| screen.root == self.root)
            .map(|screen| {
                vec![Rect {
                    x: 0,
                    y: 0,
                    width: screen.width_in_pixels.into(),
                    height: screen.height_in_pixels.into(),
                }]
            })
            .unwrap_or_default()
    }

    fn describe(&self, window: Option<xproto::Window>) -> Report {
        let Some(window) = window else {
            return Report::None;
        };
        let override_redirect = self
            .connection
            .get_window_attributes(window)
            .ok()
            .and_then(|cookie| cookie.reply().ok())
            .map(|attributes| attributes.override_redirect);
        let listed = self
            .numbers(self.root, self.atoms._NET_CLIENT_LIST, AtomEnum::WINDOW)
            .contains(&window);
        let on_screen = self
            .frame(window)
            .is_some_and(|frame| monitor_of(frame, &self.monitors()).is_some());
        if let Some(report) = placement(override_redirect, listed, on_screen) {
            return report;
        }
        match self.kind(window) {
            Kind::Desktop => return Report::None,
            Kind::Other => return Report::Other,
            Kind::Normal => {}
        }
        let Some(frame) = self.frame(window) else {
            return Report::None;
        };
        let Some(monitor) = monitor_of(frame, &self.monitors()) else {
            return Report::Other;
        };
        let state = self.numbers(window, self.atoms._NET_WM_STATE, AtomEnum::ATOM);
        let has = |atom: u32| state.contains(&atom);
        let maximized = has(self.atoms._NET_WM_STATE_MAXIMIZED_VERT)
            && has(self.atoms._NET_WM_STATE_MAXIMIZED_HORZ);
        let extents = self.numbers(window, self.atoms._NET_FRAME_EXTENTS, AtomEnum::CARDINAL);
        Report::Window(Window {
            class: self.class(window),
            desktop_file: self.app_id(window),
            title: self.title(window),
            pid: self.pid(window),
            full_screen: has(self.atoms._NET_WM_STATE_FULLSCREEN),
            no_border: !maximized && extents.iter().all(|&extent| extent == 0),
            frame,
            monitor,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Normal,
    Desktop,
    /// A dock, a dialog, a menu, a splash...
    Other,
}

/// What the active window is before looking at it: an override-redirect one
/// on a monitor (the overlay itself, in the interactive mode, which GNOME
/// then calls active) changes nothing; any other the window manager doesn't
/// list is none of the apps' (GNOME's own 1x1 window off the screen, active
/// while a Wayland window has the focus); `None` for a window to look at.
fn placement(override_redirect: Option<bool>, listed: bool, on_screen: bool) -> Option<Report> {
    match (override_redirect, listed) {
        (None, _) => Some(Report::None),
        (Some(true), _) if on_screen => Some(Report::Other),
        (Some(true), _) | (Some(false), false) => Some(Report::None),
        (Some(false), true) => None,
    }
}

/// The class of `WM_CLASS` ("instance\0Class\0"), else its instance.
fn wm_class(value: &str) -> String {
    let mut parts = value.split('\0').filter(|part| !part.is_empty());
    let instance = parts.next().unwrap_or_default();
    parts.next().unwrap_or(instance).to_string()
}

/// The monitor holding most of `frame`.
fn monitor_of(frame: Rect, monitors: &[Rect]) -> Option<Rect> {
    let overlap = |monitor: &Rect| {
        let width = (frame.x + frame.width).min(monitor.x + monitor.width) - frame.x.max(monitor.x);
        let height =
            (frame.y + frame.height).min(monitor.y + monitor.height) - frame.y.max(monitor.y);
        i64::from(width.max(0)) * i64::from(height.max(0))
    };
    monitors
        .iter()
        .copied()
        .filter(|monitor| overlap(monitor) > 0)
        .max_by_key(overlap)
}

/// The window in front, as the window manager says.
pub fn active() -> Option<(Report, Option<u32>)> {
    with(|x| {
        let window = x.active();
        Some((x.describe(window), window))
    })
}

/// The open windows, as the taskbar lists them.
pub fn windows() -> Vec<App> {
    with(|x| {
        let apps = x
            .numbers(x.root, x.atoms._NET_CLIENT_LIST, AtomEnum::WINDOW)
            .into_iter()
            .take(MAX_WINDOWS)
            .filter(|&window| x.kind(window) == Kind::Normal)
            .filter(|&window| {
                !x.numbers(window, x.atoms._NET_WM_STATE, AtomEnum::ATOM)
                    .contains(&x.atoms._NET_WM_STATE_SKIP_TASKBAR)
            })
            .map(|window| App {
                class: x.class(window),
                desktop_file: x.app_id(window),
                title: x.title(window),
                pid: x.pid(window),
            })
            .collect();
        Some(apps)
    })
    .unwrap_or_default()
}

/// Gives the keyboard to `window`: the overlay (an override-redirect window,
/// which the window manager doesn't focus) takes it directly; a managed
/// window (the game) is also activated through the window manager.
pub fn focus(window: u32, managed: bool) {
    with(|x| {
        if managed {
            let event = ClientMessageEvent::new(
                32,
                window,
                x.atoms._NET_ACTIVE_WINDOW,
                [2, x11rb::CURRENT_TIME, 0, 0, 0],
            );
            x.connection
                .send_event(
                    false,
                    x.root,
                    EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY,
                    event,
                )
                .ok()?;
        } else {
            x.connection
                .set_input_focus(InputFocus::PARENT, window, x11rb::CURRENT_TIME)
                .ok()?;
        }
        x.connection.flush().ok()
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const LEFT: Rect = Rect {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
    };
    const RIGHT: Rect = Rect {
        x: 1920,
        y: 0,
        width: 2560,
        height: 1440,
    };

    #[test]
    fn the_overlay_and_gnomes_own_windows_are_no_game() {
        // The overlay, in the interactive mode.
        assert_eq!(placement(Some(true), false, true), Some(Report::Other));
        // GNOME's own window, while a Wayland window has the focus.
        assert_eq!(placement(Some(true), false, false), Some(Report::None));
        assert_eq!(placement(Some(false), false, true), Some(Report::None));
        assert_eq!(placement(None, true, true), Some(Report::None));
        assert_eq!(placement(Some(false), true, true), None);
    }

    #[test]
    fn the_class_is_the_second_part() {
        assert_eq!(
            wm_class("steam_app_1245620\0steam_app_1245620\0"),
            "steam_app_1245620"
        );
        assert_eq!(wm_class("navigator\0firefox\0"), "firefox");
        assert_eq!(wm_class("only\0"), "only");
        assert_eq!(wm_class(""), "");
    }

    #[test]
    fn windows_belong_to_the_monitor_with_most_of_them() {
        assert_eq!(monitor_of(RIGHT, &[LEFT, RIGHT]), Some(RIGHT));
        let across = Rect {
            x: 1500,
            y: 100,
            width: 1000,
            height: 600,
        };
        assert_eq!(monitor_of(across, &[LEFT, RIGHT]), Some(RIGHT));
        let off = Rect {
            x: -5000,
            y: 0,
            width: 100,
            height: 100,
        };
        assert_eq!(monitor_of(off, &[LEFT, RIGHT]), None);
    }
}
