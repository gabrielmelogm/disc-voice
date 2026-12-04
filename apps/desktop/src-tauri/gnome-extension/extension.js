// The noxxie overlay over games, in GNOME Shell on Wayland (src-tauri/src/gnome_shell.rs).
//
// On Wayland no app may know which window is in front, nor keep its own
// window above a fullscreen game: GNOME has no layer-shell. This extension,
// installed by the app, does both for it over the session bus
// (`dev.noxxie.GnomeOverlay`):
//
// - `Active` reports the focused window, in the shape the KWin script of KDE
//   Plasma reports it (game_overlay.rs, module `wm`); `Windows` lists the
//   open ones, to add a game by hand.
// - `Track(title)` names the overlay's window. While the clicks go through
//   it, a clone of it is drawn in the Shell's top chrome, above every
//   window, the fullscreen game included; the window itself is made
//   transparent below. In the interactive mode the window itself takes the
//   focus and the mouse, above the game. `Place` puts the window over the
//   game's monitor: not in fullscreen, which GNOME draws over black, hiding
//   the game behind the transparent overlay. Whoever called `Track` is the only
//   one who may drive the overlay, and when it leaves the bus all is undone.
//
// Nothing else is exposed: no code runs on request.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const BUS_NAME = 'dev.noxxie.GnomeOverlay';
const OBJECT_PATH = '/dev/noxxie/GnomeOverlay';
/** Raised whenever the app needs something new from the extension. */
const VERSION = 2;
const MAX_TITLE = 256;
const MAX_WINDOWS = 200;

const INTERFACE = `<node>
  <interface name="dev.noxxie.GnomeOverlay">
    <method name="Version"><arg type="u" direction="out" name="version"/></method>
    <method name="Active"><arg type="s" direction="out" name="json"/></method>
    <method name="Windows"><arg type="s" direction="out" name="json"/></method>
    <method name="Track"><arg type="s" direction="in" name="title"/></method>
    <method name="Place">
      <arg type="i" direction="in" name="x"/><arg type="i" direction="in" name="y"/>
      <arg type="i" direction="in" name="width"/><arg type="i" direction="in" name="height"/>
    </method>
    <method name="Untrack"/>
    <method name="SetInteractive"><arg type="b" direction="in" name="interactive"/></method>
  </interface>
</node>`;

function rect(r) {
    return {x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height)};
}

function text(value) {
    return String(value ?? '').slice(0, MAX_TITLE);
}

/** The desktop file of the window's app ("org.mozilla.firefox"), when GNOME knows it. */
function desktopFile(win) {
    const app = Shell.WindowTracker.get_default().get_window_app(win);
    const id = app?.get_id() ?? '';
    // Windows of no known app get a made-up "window:<n>" id.
    return id.startsWith('window:') ? '' : id.replace(/\.desktop$/, '');
}

function alive(win) {
    return !!win && !!win.get_compositor_private();
}

function disableUnredirect() {
    if (global.compositor?.disable_unredirect)
        global.compositor.disable_unredirect();
    else
        Meta.disable_unredirect_for_display(global.display);
}

function enableUnredirect() {
    if (global.compositor?.enable_unredirect)
        global.compositor.enable_unredirect();
    else
        Meta.enable_unredirect_for_display(global.display);
}

export default class NoxxieOverlayExtension extends Extension {
    enable() {
        this._title = null;
        this._place = null;
        this._owner = null;
        this._ownerWatch = 0;
        this._overlay = null;
        this._overlaySignals = [];
        this._pending = [];
        this._clone = null;
        this._unredirectOff = false;
        this._interactive = false;
        this._lastFocus = null;
        this._displaySignals = [
            global.display.connect('notify::focus-window', () => this._focusChanged()),
            global.display.connect('window-created', (_display, win) => this._consider(win)),
        ];
        this._overviewSignals = [
            Main.overview.connect('showing', () => this._syncClone()),
            Main.overview.connect('hidden', () => this._syncClone()),
        ];
        this._dbus = Gio.DBusExportedObject.wrapJSObject(INTERFACE, this);
        this._dbus.export(Gio.DBus.session, OBJECT_PATH);
        this._nameId = Gio.bus_own_name_on_connection(Gio.DBus.session, BUS_NAME, Gio.BusNameOwnerFlags.NONE, null, null);
        this._focusChanged();
    }

    disable() {
        this._untrack();
        Gio.bus_unown_name(this._nameId);
        this._dbus.unexport();
        this._dbus = null;
        for (const id of this._displaySignals)
            global.display.disconnect(id);
        for (const id of this._overviewSignals)
            Main.overview.disconnect(id);
        this._displaySignals = [];
        this._overviewSignals = [];
        this._lastFocus = null;
    }

    // D-Bus methods.

    Version() {
        return VERSION;
    }

    Active() {
        return JSON.stringify(this._describe(global.display.focus_window));
    }

    Windows() {
        const apps = [];
        for (const actor of global.get_window_actors()) {
            const win = actor.meta_window;
            if (!win || win === this._overlay || win.get_window_type() !== Meta.WindowType.NORMAL || win.is_skip_taskbar())
                continue;
            apps.push({class: text(win.get_wm_class()), desktopFile: text(desktopFile(win)), title: text(win.get_title()), pid: Math.max(0, win.get_pid() ?? 0)});
            if (apps.length === MAX_WINDOWS)
                break;
        }
        return JSON.stringify(apps);
    }

    TrackAsync([title], invocation) {
        const sender = invocation.get_sender();
        if (this._owner && this._owner !== sender) {
            invocation.return_dbus_error('org.freedesktop.DBus.Error.AccessDenied', 'tracked by another client');
            return;
        }
        if (typeof title !== 'string' || title.length === 0 || title.length > MAX_TITLE) {
            invocation.return_dbus_error('org.freedesktop.DBus.Error.InvalidArgs', 'bad title');
            return;
        }
        this._untrack();
        this._owner = sender;
        this._ownerWatch = Gio.bus_watch_name_on_connection(Gio.DBus.session, sender, Gio.BusNameWatcherFlags.NONE, null, () => this._untrack());
        this._title = title;
        for (const actor of global.get_window_actors())
            this._consider(actor.meta_window);
        invocation.return_value(null);
    }

    PlaceAsync([x, y, width, height], invocation) {
        if (this._owner !== invocation.get_sender()) {
            invocation.return_dbus_error('org.freedesktop.DBus.Error.AccessDenied', 'not tracking');
            return;
        }
        if (![x, y, width, height].every(Number.isInteger) || width < 1 || height < 1 || width > 100000 || height > 100000) {
            invocation.return_dbus_error('org.freedesktop.DBus.Error.InvalidArgs', 'bad rectangle');
            return;
        }
        this._place = {x, y, width, height};
        this._applyPlace();
        invocation.return_value(null);
    }

    UntrackAsync(_params, invocation) {
        if (this._owner === invocation.get_sender())
            this._untrack();
        invocation.return_value(null);
    }

    SetInteractiveAsync([interactive], invocation) {
        if (this._owner !== invocation.get_sender()) {
            invocation.return_dbus_error('org.freedesktop.DBus.Error.AccessDenied', 'not tracking');
            return;
        }
        this._interactive = !!interactive;
        if (this._overlay) {
            const time = global.get_current_time();
            if (this._interactive)
                this._overlay.activate(time);
            else if (alive(this._lastFocus))
                this._lastFocus.activate(time);
        }
        this._syncClone();
        invocation.return_value(null);
    }

    // The window in front.

    _describe(win) {
        if (!win || win.get_window_type() === Meta.WindowType.DESKTOP)
            return {kind: 'none'};
        if (win === this._overlay || win.get_window_type() !== Meta.WindowType.NORMAL)
            return {kind: 'other'};
        const monitor = win.get_monitor();
        if (monitor < 0)
            return {kind: 'other'};
        return {
            kind: 'window',
            class: text(win.get_wm_class()),
            desktopFile: text(desktopFile(win)),
            title: text(win.get_title()),
            pid: Math.max(0, win.get_pid() ?? 0),
            fullScreen: win.is_fullscreen(),
            noBorder: !win.decorated,
            frame: rect(win.get_frame_rect()),
            monitor: rect(global.display.get_monitor_geometry(monitor)),
        };
    }

    /** Remembers the window in front, and gives the focus back to it when the overlay takes it out of the interactive mode. */
    _focusChanged() {
        const focus = global.display.focus_window;
        if (!focus)
            return;
        if (focus !== this._overlay) {
            this._lastFocus = focus;
            return;
        }
        if (!this._interactive && alive(this._lastFocus))
            this._lastFocus.activate(global.get_current_time());
    }

    // The overlay's window.

    _consider(win) {
        if (!win || !this._title || this._overlay)
            return;
        if (win.get_title() === this._title) {
            this._adopt(win);
            return;
        }
        // The title may come after the window.
        const id = win.connect('notify::title', () => {
            if (this._title && !this._overlay && win.get_title() === this._title)
                this._adopt(win);
        });
        const gone = win.connect('unmanaged', () => this._forget(win));
        this._pending.push({win, ids: [id, gone]});
    }

    _forget(win) {
        this._pending = this._pending.filter(entry => {
            if (entry.win !== win)
                return true;
            entry.ids.forEach(id => entry.win.disconnect(id));
            return false;
        });
    }

    _dropPending() {
        for (const entry of this._pending)
            entry.ids.forEach(id => entry.win.disconnect(id));
        this._pending = [];
    }

    _adopt(win) {
        const actor = win.get_compositor_private();
        if (!actor)
            return;
        this._dropPending();
        this._overlay = win;
        this._actor = actor;
        win.make_above();
        win.stick();
        // Drawn by the clone while the clicks go through: the window itself stays invisible.
        this._clone = new Clutter.Clone({source: actor, reactive: false});
        Main.layoutManager.addTopChrome(this._clone, {affectsInputRegion: false, affectsStruts: false, trackFullscreen: false});
        for (const property of ['x', 'y', 'width', 'height'])
            actor.bind_property(property, this._clone, property, GObject.BindingFlags.SYNC_CREATE);
        this._overlaySignals = [
            [win, win.connect('unmanaged', () => this._release())],
            // GNOME places a new window when it first shows: put it back over the game.
            [win, win.connect('shown', () => this._applyPlace())],
            // The Shell's map animation fades windows in: the window stays invisible under the clone.
            [actor, actor.connect('notify::opacity', () => this._syncClone())],
        ];
        // A new window may get the focus: the game keeps it.
        if (global.display.focus_window === win)
            this._focusChanged();
        this._applyPlace();
        this._syncClone();
    }

    /** Over the game's monitor, never in fullscreen (see `Place`). */
    _applyPlace() {
        const win = this._overlay;
        if (!win || !this._place)
            return;
        if (win.is_fullscreen())
            win.unmake_fullscreen();
        const {x, y, width, height} = this._place;
        win.move_resize_frame(false, x, y, width, height);
    }

    /** The clone over everything while the clicks go through; the window itself in the interactive mode, or in the overview. */
    _syncClone() {
        if (!this._clone || !this._actor)
            return;
        const passive = !this._interactive && !Main.overview.visible;
        this._clone.visible = passive;
        const opacity = passive ? 0 : 255;
        if (this._actor.opacity !== opacity)
            this._actor.opacity = opacity;
        // A fullscreen game is otherwise sent straight to the screen, past the Shell's drawing.
        if (passive && !this._unredirectOff) {
            disableUnredirect();
            this._unredirectOff = true;
        } else if (!passive && this._unredirectOff) {
            enableUnredirect();
            this._unredirectOff = false;
        }
    }

    /** The overlay's window is gone (or no longer tracked): undoes all, and waits for a new one. */
    _release() {
        for (const [object, id] of this._overlaySignals)
            object.disconnect(id);
        this._overlaySignals = [];
        if (this._clone) {
            Main.layoutManager.removeChrome(this._clone);
            this._clone.destroy();
            this._clone = null;
        }
        if (this._actor && this._overlay && alive(this._overlay))
            this._actor.opacity = 255;
        if (this._unredirectOff) {
            enableUnredirect();
            this._unredirectOff = false;
        }
        this._actor = null;
        this._overlay = null;
    }

    _untrack() {
        this._release();
        this._dropPending();
        if (this._ownerWatch) {
            Gio.bus_unwatch_name(this._ownerWatch);
            this._ownerWatch = 0;
        }
        this._owner = null;
        this._title = null;
        this._place = null;
        this._interactive = false;
    }
}
