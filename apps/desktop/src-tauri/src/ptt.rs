//! The push-to-talk shortcut, held with the app in the background.
//!
//! On Windows and X11 the global-shortcut plugin grabs the key, and reports
//! both its press and its release. Wayland lets no app read the keyboard of
//! the others: there the XDG GlobalShortcuts portal asks the compositor to
//! bind it (the system may ask the user to confirm it, and may let them pick
//! another key in its settings). Where neither works, the page still listens
//! to the key while its window has the focus.

use serde::Serialize;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Mutex,
};
use tauri::{ipc::Channel, AppHandle, Manager, Runtime, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

/// Longest accelerator the UI sends ("Control+Shift+Alt+Super+NumpadMultiply").
const MAX_SHORTCUT: usize = 64;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PttEvent {
    pressed: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PttBinding {
    /// What to press, as the system describes it; on Wayland the user may
    /// have chosen another key than the one asked for.
    trigger: Option<String>,
    /// The system binds it (Wayland portal): changed in the system settings.
    system: bool,
}

enum Bound {
    Global(Shortcut),
    #[cfg(target_os = "linux")]
    Portal(portal::Binding),
}

#[derive(Default)]
pub struct Ptt {
    current: Mutex<Option<Bound>>,
    /// Increments on every bind and unbind: a portal dialog still open for
    /// an older bind is closed.
    generation: Arc<AtomicU64>,
}

impl Ptt {
    fn current(&self) -> std::sync::MutexGuard<'_, Option<Bound>> {
        self.current
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

pub fn manage<R: Runtime>(app: &tauri::App<R>) {
    app.manage(Ptt::default());
}

/// Wayland sessions bind through the portal.
#[cfg(target_os = "linux")]
pub(crate) fn wayland() -> bool {
    cfg!(target_os = "linux")
        && std::env::var_os("WAYLAND_DISPLAY").is_some_and(|value| !value.is_empty())
}

/// Accelerators as the UI builds them: modifiers and a key code joined by
/// `+` ("Control+Shift+KeyV", "F8", "Backquote").
pub(crate) fn valid(shortcut: &str) -> bool {
    !shortcut.is_empty()
        && shortcut.len() <= MAX_SHORTCUT
        && shortcut
            .split('+')
            .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_alphanumeric()))
}

fn release<R: Runtime>(app: &AppHandle<R>, bound: Option<Bound>) {
    match bound {
        Some(Bound::Global(shortcut)) => {
            let _ = app.global_shortcut().unregister(shortcut);
        }
        #[cfg(target_os = "linux")]
        Some(Bound::Portal(binding)) => drop(binding),
        None => {}
    }
}

/// Binds `shortcut` for push-to-talk, replacing any previous one; its
/// presses and releases arrive on `on_event`.
#[tauri::command]
pub async fn ptt_bind<R: Runtime>(
    app: AppHandle<R>,
    shortcut: String,
    on_event: Channel<PttEvent>,
) -> Result<PttBinding, String> {
    if !valid(&shortcut) {
        return Err("ptt_shortcut_invalid".into());
    }
    let state = app.state::<Ptt>();
    let generation = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
    release(&app, state.current().take());
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || bind(&handle, &shortcut, generation, on_event))
        .await
        .map_err(|_| "ptt_register_failed".to_string())?
}

fn bind<R: Runtime>(
    app: &AppHandle<R>,
    shortcut: &str,
    generation: u64,
    on_event: Channel<PttEvent>,
) -> Result<PttBinding, String> {
    let state = app.state::<Ptt>();
    let send = move |pressed: bool| {
        let _ = on_event.send(PttEvent { pressed });
    };
    #[cfg(target_os = "linux")]
    if wayland() {
        let counter = state.generation.clone();
        let cancelled = move || counter.load(Ordering::SeqCst) != generation;
        let app_id = app.config().identifier.clone();
        let request = portal::Request {
            id: portal::PTT_ID,
            description: "Pressionar para falar",
            accelerator: shortcut.to_owned(),
        };
        let (binding, triggers) = portal::bind(
            vec![request],
            app_id,
            Box::new(cancelled),
            Box::new(move |_, pressed| send(pressed)),
            "ptt",
        )?;
        let trigger = triggers.into_iter().next().flatten();
        let mut current = state.current();
        // Unbound (or bound again) meanwhile: this one is dropped.
        if state.generation.load(Ordering::SeqCst) != generation {
            return Err("ptt_replaced".into());
        }
        *current = Some(Bound::Portal(binding));
        return Ok(PttBinding {
            trigger,
            system: true,
        });
    }
    let parsed: Shortcut = shortcut
        .parse()
        .map_err(|_| "ptt_key_unsupported".to_string())?;
    app.global_shortcut()
        .on_shortcut(parsed, move |_, _, event| {
            send(event.state == ShortcutState::Pressed)
        })
        .map_err(|error| {
            eprintln!("noxxie: push-to-talk shortcut: {error}");
            "ptt_register_failed".to_string()
        })?;
    let mut current = state.current();
    if state.generation.load(Ordering::SeqCst) != generation {
        let _ = app.global_shortcut().unregister(parsed);
        return Err("ptt_replaced".into());
    }
    *current = Some(Bound::Global(parsed));
    Ok(PttBinding {
        trigger: None,
        system: false,
    })
}

/// Releases the push-to-talk shortcut (leaving the call or the mode).
#[tauri::command]
pub fn ptt_unbind<R: Runtime>(app: AppHandle<R>, state: State<'_, Ptt>) {
    state.generation.fetch_add(1, Ordering::SeqCst);
    let bound = state.current().take();
    // Closing a portal session waits on D-Bus: not on the IPC thread.
    std::thread::spawn(move || release(&app, bound));
}

/// The XDG GlobalShortcuts portal (Wayland), also for the game overlay's shortcuts.
#[cfg(target_os = "linux")]
pub(crate) mod portal {
    use disc_video::portal::{self as xdg, Outcome};
    use gio::{glib, prelude::*};
    use std::{
        sync::{
            atomic::{AtomicBool, Ordering},
            mpsc, Arc,
        },
        thread::{self, JoinHandle},
        time::Duration,
    };

    const INTERFACE: &str = "org.freedesktop.portal.GlobalShortcuts";
    const REGISTRY: &str = "org.freedesktop.host.portal.Registry";
    pub const PTT_ID: &str = "push-to-talk";
    /// The system may show a dialog to confirm the shortcut.
    const BIND_TIMEOUT: Duration = Duration::from_secs(120);
    const UNAVAILABLE: &str = "ptt_portal_unavailable";

    /// A bound shortcut; dropping it closes the portal session.
    pub struct Binding {
        stop: Arc<AtomicBool>,
        /// The thread's own context, to wake it up when the binding drops.
        context: glib::MainContext,
        thread: Option<JoinHandle<()>>,
    }

    impl Drop for Binding {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
            // Also stops a thread that has not blocked yet: its next wait returns at once.
            self.context.wakeup();
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    /// The trigger the portal expects ("CTRL+SHIFT+v"): XDG modifiers and an
    /// XKB key name, from the UI's accelerator. `None` for keys without one:
    /// the system then lets the user pick.
    pub fn trigger(accelerator: &str) -> Option<String> {
        let mut parts: Vec<String> = Vec::new();
        for part in accelerator.split('+') {
            parts.push(match part {
                "Control" => "CTRL".into(),
                "Shift" => "SHIFT".into(),
                "Alt" => "ALT".into(),
                "Super" => "LOGO".into(),
                key => keysym(key)?,
            });
        }
        Some(parts.join("+"))
    }

    fn keysym(code: &str) -> Option<String> {
        if let Some(letter) = code.strip_prefix("Key").filter(|rest| rest.len() == 1) {
            return Some(letter.to_ascii_lowercase());
        }
        if let Some(digit) = code.strip_prefix("Digit").filter(|rest| rest.len() == 1) {
            return Some(digit.into());
        }
        if let Some(digit) = code.strip_prefix("Numpad").filter(|rest| rest.len() == 1) {
            return Some(format!("KP_{digit}"));
        }
        if code.len() <= 3 && code.starts_with('F') && code[1..].parse::<u8>().is_ok() {
            return Some(code.into());
        }
        Some(
            match code {
                "Space" => "space",
                "Backquote" => "grave",
                "Minus" => "minus",
                "Equal" => "equal",
                "BracketLeft" => "bracketleft",
                "BracketRight" => "bracketright",
                "Backslash" => "backslash",
                "Semicolon" => "semicolon",
                "Quote" => "apostrophe",
                "Comma" => "comma",
                "Period" => "period",
                "Slash" => "slash",
                "Tab" => "Tab",
                "CapsLock" => "Caps_Lock",
                "Insert" => "Insert",
                "Delete" => "Delete",
                "Home" => "Home",
                "End" => "End",
                "PageUp" => "Prior",
                "PageDown" => "Next",
                "ArrowUp" => "Up",
                "ArrowDown" => "Down",
                "ArrowLeft" => "Left",
                "ArrowRight" => "Right",
                "Pause" => "Pause",
                "ScrollLock" => "Scroll_Lock",
                "NumpadAdd" => "KP_Add",
                "NumpadSubtract" => "KP_Subtract",
                "NumpadMultiply" => "KP_Multiply",
                "NumpadDivide" => "KP_Divide",
                "NumpadDecimal" => "KP_Decimal",
                "NumpadEnter" => "KP_Enter",
                _ => return None,
            }
            .into(),
        )
    }

    /// A connection of our own: the host registry must name the app before
    /// any other portal call on it, and the shared one may have made some.
    /// `app_id` is the app's identifier, so a development build binds its
    /// shortcut apart from the installed app's.
    fn connection(app_id: &str) -> Result<gio::DBusConnection, String> {
        let address =
            gio::dbus_address_get_for_bus_sync(gio::BusType::Session, gio::Cancellable::NONE)
                .map_err(|error| error.to_string())?;
        let connection = gio::DBusConnection::for_address_sync(
            &address,
            gio::DBusConnectionFlags::AUTHENTICATION_CLIENT
                | gio::DBusConnectionFlags::MESSAGE_BUS_CONNECTION,
            None,
            gio::Cancellable::NONE,
        )
        .map_err(|error| error.to_string())?;
        // Outside Flatpak, tells the portal which app this is (portal 1.19+);
        // the sandbox already knows it, and older portals lack the method.
        let _ = connection.call_sync(
            Some(xdg::BUS_NAME),
            xdg::PATH,
            REGISTRY,
            "Register",
            Some(&glib::Variant::tuple_from_iter([
                app_id.to_variant(),
                xdg::dict(&[]),
            ])),
            None,
            gio::DBusCallFlags::NONE,
            5_000,
            gio::Cancellable::NONE,
        );
        Ok(connection)
    }

    type Cancelled = Box<dyn Fn() -> bool + Send>;
    /// A press (`true`) or release of the shortcut with that id.
    type OnEvent = Box<dyn Fn(&str, bool) + Send>;

    /// A shortcut to bind in one session.
    pub struct Request {
        /// Stable: the system remembers the key the user picked by it.
        pub id: &'static str,
        /// Shown by the system next to the key.
        pub description: &'static str,
        /// The key asked for, as the UI builds it.
        pub accelerator: String,
    }

    /// Binds `shortcuts` in one session and listens to them on a thread of
    /// its own (named `name`) until the binding drops. Returns what the
    /// system says to press for each, in the same order.
    pub fn bind(
        shortcuts: Vec<Request>,
        app_id: String,
        cancelled: Cancelled,
        on_event: OnEvent,
        name: &str,
    ) -> Result<(Binding, Vec<Option<String>>), String> {
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let context = glib::MainContext::new();
        let own = context.clone();
        let (ready_tx, ready_rx) = mpsc::sync_channel(1);
        let thread = thread::Builder::new()
            .name(format!("disc-{name}"))
            .spawn(move || run(shortcuts, app_id, cancelled, on_event, flag, own, ready_tx))
            .map_err(|error| error.to_string())?;
        let mut binding = Binding {
            stop,
            context,
            thread: Some(thread),
        };
        match ready_rx.recv() {
            Ok(Ok(triggers)) => Ok((binding, triggers)),
            Ok(Err(error)) => Err(error),
            Err(_) => {
                binding.thread.take();
                Err("ptt_register_failed".into())
            }
        }
    }

    fn run(
        shortcuts: Vec<Request>,
        app_id: String,
        cancelled: Cancelled,
        on_event: OnEvent,
        stop: Arc<AtomicBool>,
        context: glib::MainContext,
        ready: mpsc::SyncSender<Result<Vec<Option<String>>, String>>,
    ) {
        let ids: Vec<&'static str> = shortcuts.iter().map(|shortcut| shortcut.id).collect();
        let _ = context.with_thread_default(|| {
            let (connection, session, triggers) = match open(&shortcuts, &app_id, &*cancelled) {
                Ok(Some(opened)) => opened,
                Ok(None) => {
                    let _ = ready.send(Err("ptt_not_confirmed".into()));
                    return;
                }
                Err(error) => {
                    let _ = ready.send(Err(error));
                    return;
                }
            };
            let on_event = std::rc::Rc::new(on_event);
            let subscriptions: Vec<_> = [("Activated", true), ("Deactivated", false)]
                .into_iter()
                .map(|(signal, pressed)| {
                    let on_event = on_event.clone();
                    let session = session.clone();
                    let ids = ids.clone();
                    connection.signal_subscribe(
                        Some(xdg::BUS_NAME),
                        Some(INTERFACE),
                        Some(signal),
                        Some(xdg::PATH),
                        None,
                        gio::DBusSignalFlags::NONE,
                        move |_, _, _, _, _, parameters| {
                            // (o session_handle, s shortcut_id, t timestamp, a{sv} options)
                            if parameters.child_value(0).str() != Some(session.as_str()) {
                                return;
                            }
                            let id = parameters.child_value(1);
                            if let Some(id) = ids.iter().find(|ours| id.str() == Some(**ours)) {
                                on_event(id, pressed);
                            }
                        },
                    )
                })
                .collect();
            let _ = ready.send(Ok(triggers));
            // Sleeps until a D-Bus message or the wakeup from `Drop`, instead of
            // polling every few milliseconds.
            while !stop.load(Ordering::Relaxed) {
                context.iteration(true);
            }
            for subscription in subscriptions {
                connection.signal_unsubscribe(subscription);
            }
            xdg::close_session(&connection, &session);
            // GDBus frees the handlers from this context: let it, before the
            // context goes away.
            while context.iteration(false) {}
            // A key held while unbinding never sends its release.
            for id in &ids {
                on_event(id, false);
            }
        });
    }

    type Opened = (gio::DBusConnection, String, Vec<Option<String>>);

    /// Creates the session and binds the shortcuts. `None` when the user
    /// dismissed the system's dialog.
    fn open(
        requests: &[Request],
        app_id: &str,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Option<Opened>, String> {
        let connection = connection(app_id).map_err(|error| {
            eprintln!("noxxie: push-to-talk portal: {error}");
            UNAVAILABLE.to_string()
        })?;
        let unavailable = |error: String| {
            eprintln!("noxxie: push-to-talk portal: {error}");
            UNAVAILABLE.to_string()
        };
        let token = xdg::token();
        let outcome = xdg::request(
            &connection,
            INTERFACE,
            "CreateSession",
            &[],
            &[("session_handle_token", token.to_variant())],
            BIND_TIMEOUT,
            cancelled,
        )
        .map_err(unavailable)?;
        let results = match outcome {
            Outcome::Granted(results) => results,
            Outcome::Cancelled => return Ok(None),
            Outcome::Denied | Outcome::TimedOut => return Err(UNAVAILABLE.into()),
        };
        let session = match results
            .lookup_value("session_handle", None)
            .and_then(|value| value.str().map(str::to_owned))
        {
            Some(path) => path,
            None => xdg::session_path(&connection, &token)?,
        };
        let shortcuts = glib::Variant::array_from_iter_with_type(
            glib::VariantTy::new("(sa{sv})").expect("valid type"),
            requests.iter().map(|request| {
                let mut options = vec![("description", request.description.to_variant())];
                if let Some(preferred) = trigger(&request.accelerator) {
                    options.push(("preferred_trigger", preferred.to_variant()));
                }
                glib::Variant::tuple_from_iter([request.id.to_variant(), xdg::dict(&options)])
            }),
        );
        let outcome = xdg::request(
            &connection,
            INTERFACE,
            "BindShortcuts",
            &[xdg::object_path(&session)?, shortcuts, "".to_variant()],
            &[],
            BIND_TIMEOUT,
            cancelled,
        );
        let results = match outcome {
            Ok(Outcome::Granted(results)) => results,
            Ok(Outcome::Cancelled) => {
                xdg::close_session(&connection, &session);
                return Ok(None);
            }
            Ok(Outcome::Denied | Outcome::TimedOut) | Err(_) => {
                xdg::close_session(&connection, &session);
                if let Err(error) = outcome {
                    eprintln!("noxxie: push-to-talk portal: {error}");
                }
                return Err("ptt_refused".into());
            }
        };
        // a(sa{sv}): our shortcuts, with what the system binds each to.
        let bound = results.lookup_value("shortcuts", None);
        let triggers = requests
            .iter()
            .map(|request| {
                let list = bound.as_ref()?;
                (0..list.n_children())
                    .map(|index| list.child_value(index))
                    .find(|entry| entry.child_value(0).str() == Some(request.id))
                    .and_then(|entry| {
                        glib::VariantDict::new(Some(&entry.child_value(1)))
                            .lookup_value("trigger_description", None)
                            .and_then(|value| value.str().map(str::to_owned))
                    })
                    .filter(|text| !text.is_empty())
            })
            .collect();
        Ok(Some((connection, session, triggers)))
    }

    #[cfg(test)]
    mod tests {
        use super::trigger;

        #[test]
        fn accelerators_become_xdg_triggers() {
            assert_eq!(
                trigger("Control+Shift+KeyV").as_deref(),
                Some("CTRL+SHIFT+v")
            );
            assert_eq!(trigger("F8").as_deref(), Some("F8"));
            assert_eq!(trigger("Alt+Backquote").as_deref(), Some("ALT+grave"));
            assert_eq!(trigger("Super+Digit1").as_deref(), Some("LOGO+1"));
            assert_eq!(trigger("Numpad0").as_deref(), Some("KP_0"));
            assert_eq!(trigger("PageUp").as_deref(), Some("Prior"));
            assert_eq!(trigger("Control+MediaPlay"), None);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::valid;

    #[test]
    fn only_plain_accelerators_are_accepted() {
        assert!(valid("Control+Shift+KeyV"));
        assert!(valid("F8"));
        assert!(!valid(""));
        assert!(!valid("Control++KeyV"));
        assert!(!valid("Control+Key V"));
        assert!(!valid(&"A".repeat(65)));
    }
}
