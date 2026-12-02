//! Windows kept on top on Wayland, where a normal window can't stay above the
//! others: a layer-shell surface in the overlay layer of a monitor, through
//! `libgtk-layer-shell` loaded at run time (KDE, Sway, Hyprland and other
//! wlroots desktops; GNOME has no layer-shell). Used by the overlay over the
//! shared monitor (overlay.rs) and the one over games (game_overlay.rs).

use gtk::glib::translate::ToGlibPtr;
use gtk::prelude::*;
use libloading::Library;
use std::ffi::{c_char, c_int, CStr};
use std::sync::OnceLock;

type Window = *mut gtk::ffi::GtkWindow;

/// Who gets the keyboard while the surface is shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Keyboard {
    /// Never: keys stay with the window under it.
    None,
    /// All of it, until set back to `None`.
    Exclusive,
}

/// The few functions of `libgtk-layer-shell` the overlays need.
pub struct LayerShell {
    _library: Library,
    is_supported: Option<unsafe extern "C" fn() -> c_int>,
    init_for_window: unsafe extern "C" fn(Window),
    set_namespace: unsafe extern "C" fn(Window, *const c_char),
    set_layer: unsafe extern "C" fn(Window, c_int),
    set_anchor: unsafe extern "C" fn(Window, c_int, c_int),
    set_exclusive_zone: unsafe extern "C" fn(Window, c_int),
    set_keyboard_mode: Option<unsafe extern "C" fn(Window, c_int)>,
    set_keyboard_interactivity: Option<unsafe extern "C" fn(Window, c_int)>,
    set_monitor: unsafe extern "C" fn(Window, *mut gtk::gdk::ffi::GdkMonitor),
}

const LAYER_OVERLAY: c_int = 3;
const EDGES: [c_int; 4] = [0, 1, 2, 3];
const KEYBOARD_NONE: c_int = 0;
const KEYBOARD_EXCLUSIVE: c_int = 1;

/// KWin types a layer surface by its namespace: a name it doesn't know makes
/// it a normal window, which KWin gave the focus over a fullscreen game even
/// without keyboard interactivity (the game lost the keyboard, and the
/// overlay over it blinked). As an on-screen display it isn't a normal window.
const NAMESPACE: &CStr = c"on-screen-display";

impl LayerShell {
    fn load() -> Option<Self> {
        // SAFETY: a plain C library; each symbol is cast to its documented signature.
        unsafe {
            let library = Library::new("libgtk-layer-shell.so.0").ok()?;
            macro_rules! get {
                ($name:literal) => {
                    *library.get($name).ok()?
                };
            }
            macro_rules! maybe {
                ($name:literal) => {
                    library.get($name).ok().map(|symbol| *symbol)
                };
            }
            Some(Self {
                is_supported: maybe!(b"gtk_layer_is_supported\0"),
                init_for_window: get!(b"gtk_layer_init_for_window\0"),
                set_namespace: get!(b"gtk_layer_set_namespace\0"),
                set_layer: get!(b"gtk_layer_set_layer\0"),
                set_anchor: get!(b"gtk_layer_set_anchor\0"),
                set_exclusive_zone: get!(b"gtk_layer_set_exclusive_zone\0"),
                set_keyboard_mode: maybe!(b"gtk_layer_set_keyboard_mode\0"),
                set_keyboard_interactivity: maybe!(b"gtk_layer_set_keyboard_interactivity\0"),
                set_monitor: get!(b"gtk_layer_set_monitor\0"),
                _library: library,
            })
        }
    }

    /// The library, when installed.
    pub fn get() -> Option<&'static Self> {
        static SHELL: OnceLock<Option<LayerShell>> = OnceLock::new();
        SHELL.get_or_init(Self::load).as_ref()
    }

    /// Whether the desktop takes layer-shell surfaces. On the GTK main thread.
    pub fn supported(&self) -> bool {
        // SAFETY: a query on the default display, from the GTK main thread.
        self.is_supported
            .is_none_or(|is_supported| unsafe { is_supported() != 0 })
    }

    /// Turns the (not yet shown) window into an overlay covering `monitor`
    /// (the desktop picks one without it). On the GTK main thread.
    pub fn attach(&self, window: &gtk::Window, monitor: Option<&gtk::gdk::Monitor>) -> bool {
        let namespace = NAMESPACE;
        if !self.supported() {
            return false;
        }
        let raw: Window = window.to_glib_none().0;
        // SAFETY: `raw` is a live, unrealized GtkWindow owned by Tauri; the
        // calls run on the GTK main thread.
        unsafe {
            (self.init_for_window)(raw);
            (self.set_namespace)(raw, namespace.as_ptr());
            (self.set_layer)(raw, LAYER_OVERLAY);
            for edge in EDGES {
                (self.set_anchor)(raw, edge, 1);
            }
            // Over panels too, without pushing anything aside.
            (self.set_exclusive_zone)(raw, -1);
            if let Some(monitor) = monitor {
                (self.set_monitor)(raw, monitor.to_glib_none().0);
            }
        }
        self.keyboard(window, Keyboard::None);
        true
    }

    /// Moves the surface to `monitor` (the desktop picks one without it); a
    /// shown surface is mapped again there. On the GTK main thread.
    pub fn set_monitor(&self, window: &gtk::Window, monitor: Option<&gtk::gdk::Monitor>) {
        let raw: Window = window.to_glib_none().0;
        let monitor: *mut gtk::gdk::ffi::GdkMonitor = monitor.to_glib_none().0;
        // SAFETY: `raw` is a live GtkWindow already made a layer surface;
        // `monitor` is null or a live GdkMonitor.
        unsafe { (self.set_monitor)(raw, monitor) };
    }

    /// Gives the surface the keyboard, or takes it back. On the GTK main thread.
    pub fn keyboard(&self, window: &gtk::Window, keyboard: Keyboard) {
        let raw: Window = window.to_glib_none().0;
        let mode = match keyboard {
            Keyboard::None => KEYBOARD_NONE,
            Keyboard::Exclusive => KEYBOARD_EXCLUSIVE,
        };
        // SAFETY: `raw` is a live GtkWindow already made a layer surface.
        unsafe {
            match (self.set_keyboard_mode, self.set_keyboard_interactivity) {
                (Some(set), _) => set(raw, mode),
                (None, Some(interactive)) => interactive(raw, c_int::from(mode != KEYBOARD_NONE)),
                (None, None) => {}
            }
        }
    }
}

pub fn is_wayland(display: &gtk::gdk::Display) -> bool {
    display.type_().name().contains("Wayland")
}

/// The desktop's monitors with their geometry (`x`, `y`, `width`, `height`,
/// in logical pixels).
pub fn monitors() -> Vec<(gtk::gdk::Monitor, (i32, i32, i32, i32))> {
    let Some(display) = gtk::gdk::Display::default() else {
        return Vec::new();
    };
    (0..display.n_monitors())
        .filter_map(|index| display.monitor(index))
        .map(|monitor| {
            let area = monitor.geometry();
            let geometry = (area.x(), area.y(), area.width(), area.height());
            (monitor, geometry)
        })
        .collect()
}
