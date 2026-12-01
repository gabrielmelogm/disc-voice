//! The pointers and drawings of a call, over the monitor the user shares
//! (issue #36): a transparent window that lets clicks through, on top of
//! everything, drawn by the same app page (`index.html#overlay`) from what
//! the main window sends it (`overlay-state`).
//!
//! On Wayland a normal window can't stay on top, so the window becomes a
//! layer-shell surface in the overlay layer of that monitor, through
//! `libgtk-layer-shell` loaded at run time (KDE, Sway, Hyprland and other
//! wlroots desktops; GNOME has no layer-shell). Without it, the window is
//! only kept above others where the desktop allows it (X11).
//!
//! The overlay is part of the shared picture, so who watches sees it too.

use serde::Deserialize;

pub const LABEL: &str = "overlay";

/// Where the shared monitor sits on the desktop and its size, in logical
/// pixels (from the ScreenCast portal).
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
pub struct Target {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Index of the monitor whose geometry (`x`, `y`, `width`, `height`, logical)
/// is the target's: same position, or the same size when the position is
/// unknown to the desktop.
pub fn pick_monitor(monitors: &[(i32, i32, i32, i32)], target: Target) -> Option<usize> {
    monitors
        .iter()
        .position(|&(x, y, _, _)| x == target.x && y == target.y)
        .or_else(|| {
            monitors.iter().position(|&(_, _, width, height)| {
                width == target.width as i32 && height == target.height as i32
            })
        })
}

#[cfg(target_os = "linux")]
pub mod native {
    use super::{pick_monitor, Target, LABEL};
    use gtk::glib::translate::ToGlibPtr;
    use gtk::prelude::*;
    use libloading::Library;
    use std::ffi::{c_char, c_int, CStr};
    use std::sync::OnceLock;
    use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

    type Window = *mut gtk::ffi::GtkWindow;

    /// The few functions of `libgtk-layer-shell` the overlay needs.
    struct LayerShell {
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

        fn get() -> Option<&'static Self> {
            static SHELL: OnceLock<Option<LayerShell>> = OnceLock::new();
            SHELL.get_or_init(Self::load).as_ref()
        }

        /// Turns the (not yet shown) window into an overlay of `monitor`.
        fn attach(&self, window: &gtk::Window, monitor: Option<&gtk::gdk::Monitor>) -> bool {
            let raw: Window = window.to_glib_none().0;
            const NAMESPACE: &CStr = c"noxxie-overlay";
            // SAFETY: `raw` is a live, unrealized GtkWindow owned by Tauri; the
            // calls run on the GTK main thread (a synchronous command).
            unsafe {
                if let Some(is_supported) = self.is_supported {
                    if is_supported() == 0 {
                        return false;
                    }
                }
                (self.init_for_window)(raw);
                (self.set_namespace)(raw, NAMESPACE.as_ptr());
                (self.set_layer)(raw, LAYER_OVERLAY);
                for edge in EDGES {
                    (self.set_anchor)(raw, edge, 1);
                }
                // Over panels too, without pushing anything aside.
                (self.set_exclusive_zone)(raw, -1);
                match (self.set_keyboard_mode, self.set_keyboard_interactivity) {
                    (Some(mode), _) => mode(raw, KEYBOARD_NONE),
                    (None, Some(interactive)) => interactive(raw, 0),
                    (None, None) => {}
                }
                if let Some(monitor) = monitor {
                    (self.set_monitor)(raw, monitor.to_glib_none().0);
                }
            }
            true
        }
    }

    fn is_wayland(display: &gtk::gdk::Display) -> bool {
        display.type_().name().contains("Wayland")
    }

    /// The desktop's monitor showing `target`, if any matches.
    fn gdk_monitor(target: Option<Target>) -> Option<gtk::gdk::Monitor> {
        let display = gtk::gdk::Display::default()?;
        let monitors: Vec<_> = (0..display.n_monitors())
            .filter_map(|index| display.monitor(index))
            .collect();
        let geometry: Vec<_> = monitors
            .iter()
            .map(|monitor| {
                let area = monitor.geometry();
                (area.x(), area.y(), area.width(), area.height())
            })
            .collect();
        // Without a target the desktop picks the monitor (the focused one).
        monitors.get(pick_monitor(&geometry, target?)?).cloned()
    }

    /// Covers the monitor with a window kept above the others, where the
    /// desktop lets it (X11, or Wayland without layer-shell).
    fn cover<R: Runtime>(
        window: &WebviewWindow<R>,
        monitor: Option<&gtk::gdk::Monitor>,
    ) -> tauri::Result<()> {
        if let Some(monitor) = monitor {
            let area = monitor.geometry();
            window.set_position(tauri::LogicalPosition::new(area.x(), area.y()))?;
            window.set_size(tauri::LogicalSize::new(area.width(), area.height()))?;
        }
        window.set_always_on_top(true)
    }

    /// Shows the overlay over the shared monitor (`target`); returns whether
    /// it stays on top of other windows there.
    #[tauri::command]
    pub fn overlay_show<R: Runtime>(
        app: AppHandle<R>,
        target: Option<Target>,
    ) -> Result<bool, String> {
        if app.get_webview_window(LABEL).is_some() {
            return Ok(true);
        }
        let window =
            WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("index.html#overlay".into()))
                .title("noxxie")
                .transparent(true)
                .decorations(false)
                .shadow(false)
                .resizable(false)
                .skip_taskbar(true)
                .always_on_top(true)
                .focused(false)
                .focusable(false)
                .visible(false)
                .build()
                .map_err(|error| error.to_string())?;
        let monitor = gdk_monitor(target);
        let gtk_window = window.gtk_window().map_err(|error| error.to_string())?;
        let display = gtk_window.display();
        let layered = is_wayland(&display)
            && LayerShell::get()
                .is_some_and(|shell| shell.attach(gtk_window.upcast_ref(), monitor.as_ref()));
        // Clicks go to whatever is under the drawings. On the widget, not
        // only its GdkWindow (what `set_ignore_cursor_events` does): GTK
        // restores the window's input region from the widget's on every
        // resize, like the one the layer surface gets to cover the monitor.
        gtk_window.input_shape_combine_region(Some(&gtk::cairo::Region::create()));
        let shown = (|| -> tauri::Result<()> {
            if !layered {
                cover(&window, monitor.as_ref())?;
            }
            window.show()?;
            window.set_ignore_cursor_events(true)
        })();
        if let Err(error) = shown {
            let _ = window.destroy();
            return Err(error.to_string());
        }
        Ok(layered || !is_wayland(&display))
    }

    /// Closes the overlay, if open.
    #[tauri::command]
    pub fn overlay_hide<R: Runtime>(app: AppHandle<R>) {
        if let Some(window) = app.get_webview_window(LABEL) {
            let _ = window.destroy();
        }
    }
}

/// Not on Windows yet: the shared monitor isn't known there.
#[cfg(windows)]
pub mod native {
    use super::Target;

    #[tauri::command]
    pub fn overlay_show(_target: Option<Target>) -> Result<bool, String> {
        Err("A sobreposição na tela ainda não está disponível no Windows.".into())
    }

    #[tauri::command]
    pub fn overlay_hide() {}
}

#[cfg(test)]
mod tests {
    use super::*;

    const MONITORS: [(i32, i32, i32, i32); 2] = [(0, 0, 2560, 1440), (2560, 0, 1920, 1080)];

    #[test]
    fn picks_the_monitor_at_the_shared_position() {
        let target = Target {
            x: 2560,
            y: 0,
            width: 1920,
            height: 1080,
        };
        assert_eq!(pick_monitor(&MONITORS, target), Some(1));
    }

    #[test]
    fn falls_back_to_the_size_and_then_to_nothing() {
        let by_size = Target {
            x: 99,
            y: 99,
            width: 2560,
            height: 1440,
        };
        assert_eq!(pick_monitor(&MONITORS, by_size), Some(0));
        let unknown = Target {
            x: 99,
            y: 99,
            width: 800,
            height: 600,
        };
        assert_eq!(pick_monitor(&MONITORS, unknown), None);
    }
}
