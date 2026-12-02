import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

/**
 * How long the window stays in the tray before the page lets go of its interface.
 * Opening the window again within this time finds everything as it was.
 */
export const TRAY_SLEEP_DELAY = 30_000;

/** Things on screen that would be lost if the interface were dropped: a draft, an upload. */
const holds = new Set<symbol>();

/**
 * Keeps the interface while something on it would be lost (text being typed, a file
 * being sent, a message being edited). Returns the function that lets go.
 */
export function holdAwake() {
  const hold = Symbol("awake");
  holds.add(hold);
  return () => { holds.delete(hold); };
}

/** Whether something on screen would be lost now. */
export function isHeldAwake() {
  return holds.size > 0;
}

/** Holds the interface while `active` is true. */
export function useHoldAwake(active: boolean) {
  useEffect(() => (active ? holdAwake() : undefined), [active]);
}

/**
 * Whether the window is hidden in the tray: the page is hidden and the window itself is
 * too. A minimized window, one under other windows or the picture-in-picture are only
 * hidden from the page, and keep the interface (and where the user was in it).
 */
async function inTray() {
  if (document.visibilityState !== "hidden" || !isTauri()) return false;
  try {
    return await invoke<boolean>("plugin:window|is_visible", { label: "main" }) === false;
  } catch {
    return false;
  }
}

/** Marks the parts of the interface that are dropped in the tray. */
export const SLEEPS_IN_TRAY = { "data-tray-sleep": "" };

/**
 * Lets go of the images and videos of the parts about to be dropped. Removed elements
 * live on until the garbage collector finds them, which may take minutes in a hidden
 * page, and WebKit keeps their images for as long: measured, ~50 MB with a channel's
 * photos only went back this way. The elements are made again when the window returns.
 */
function releaseMedia() {
  document.querySelectorAll<HTMLImageElement | HTMLVideoElement>("[data-tray-sleep] img, [data-tray-sleep] video").forEach(media => {
    media.removeAttribute("srcset");
    media.removeAttribute("src");
    if (media instanceof HTMLVideoElement) media.load();
  });
}

/**
 * Whether the page should drop its interface to save memory: the window has been in the
 * tray for a while and nothing on it would be lost. The images, the message lists and
 * everything else drawn are freed; the connection, the calls and the notifications keep
 * running, as they live outside the interface. The window coming back wakes it at once.
 * `blocked` (in a call, watching a screen) keeps it awake.
 */
export function useTraySleep(blocked: boolean) {
  const [asleep, setAsleep] = useState(false);
  useEffect(() => {
    // Woken by a call: once it ends, sleep only after the full wait again.
    setAsleep(false);
    if (blocked) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void inTray().then(tray => {
        if (!live || !tray) return;
        // Something to keep came up meanwhile: look again later.
        if (isHeldAwake()) wait();
        else { releaseMedia(); setAsleep(true); }
      }), TRAY_SLEEP_DELAY);
    };
    const changed = () => {
      if (document.visibilityState === "hidden") {
        void inTray().then(tray => { if (live && tray) wait(); });
      } else {
        clearTimeout(timer);
        setAsleep(false);
      }
    };
    changed();
    document.addEventListener("visibilitychange", changed);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", changed);
    };
  }, [blocked]);
  const sleeping = asleep && !blocked;
  const told = useRef(false);
  useEffect(() => {
    if (!isTauri() || sleeping === told.current) return;
    const tell = () => {
      told.current = sleeping;
      void invoke("set_tray_asleep", { asleep: sleeping }).catch(() => {});
    };
    if (!sleeping) { tell(); return; }
    // The dropped elements hold their images until the next garbage collection.
    const timer = setTimeout(tell, RELEASE_DELAY);
    return () => clearTimeout(timer);
  }, [sleeping]);
  return sleeping;
}

/** After the interface is dropped, how long before the web engine is asked to free its caches. */
const RELEASE_DELAY = 5_000;
