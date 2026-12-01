import { Channel, invoke, isTauri } from "@tauri-apps/api/core";

/** How the system bound the push-to-talk shortcut. */
export interface PttBinding {
  /** What to press, as the system describes it (Wayland); `null` when it is the chosen key. */
  trigger: string | null;
  /** The system binds it (Wayland): changed in the system settings. */
  system: boolean;
}

/**
 * The push-to-talk shortcut held with the app in the background (ptt.rs):
 * a global shortcut on Windows and X11, the XDG portal on Wayland.
 */
export const nativePtt = {
  available: () => isTauri(),
  bind(shortcut: string, onPress: (pressed: boolean) => void) {
    const channel = new Channel<{ pressed: boolean }>();
    channel.onmessage = event => onPress(event.pressed);
    return invoke<PttBinding>("ptt_bind", { shortcut, onEvent: channel });
  },
  unbind: () => invoke<void>("ptt_unbind"),
};
