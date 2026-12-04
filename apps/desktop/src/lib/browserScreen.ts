import { isTauri } from "@tauri-apps/api/core";
import type { ScreenInfo, ScreenRequest, ScreenSourceKind } from "@noxxie/shared";

/** A screen captured by the browser, ready to go into peer connections. */
export interface BrowserScreen {
  stream: MediaStream;
  track: MediaStreamTrack;
  /** The tab's or the computer's audio, when the browser shared it. */
  audio: MediaStreamTrack | null;
  info: ScreenInfo;
  stop: () => void;
}

const SOURCES: Record<string, ScreenSourceKind> = { monitor: "monitor", window: "window", browser: "window" };

/**
 * Screen sharing in the web client, through the browser's own picker
 * (getDisplayMedia). The desktop apps capture natively instead: their
 * webviews either lack it (WebKitGTK) or show no picker.
 */
export const browserScreen = {
  supported: () => !isTauri() && typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function"
    && typeof RTCPeerConnection !== "undefined",

  /**
   * Opens the browser's picker; `null` when the user dismissed it. `onEnded`
   * runs when sharing stops outside the app (the browser's "Stop sharing"
   * bar, or the shared window closing).
   */
  async start(request: ScreenRequest, audio: boolean, onEnded: () => void): Promise<BrowserScreen | null> {
    const options = {
      video: {
        width: { max: request.maxWidth },
        height: { max: request.maxHeight },
        frameRate: { ideal: request.frameRate, max: request.frameRate },
        cursor: request.cursor ? "always" : "never",
      },
      // No processing: it is music or a movie, not a voice.
      audio: audio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false } : false,
      // Chromium: offer the computer's audio, and not this tab (it would mirror itself).
      systemAudio: audio ? "include" : "exclude",
      selfBrowserSurface: "exclude",
      surfaceSwitching: "include",
    } as DisplayMediaStreamOptions;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia(options);
    } catch (error) {
      // Closing the picker rejects like a denied permission.
      if (error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "AbortError")) return null;
      throw error;
    }
    const track = stream.getVideoTracks()[0];
    if (!track) {
      stream.getTracks().forEach(t => t.stop());
      return null;
    }
    // Favors sharp text over motion when the bandwidth is short.
    track.contentHint = "detail";
    const audioTrack = stream.getAudioTracks()[0] ?? null;
    if (audioTrack) audioTrack.contentHint = "music";
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      track.onended = null;
      stream.getTracks().forEach(t => t.stop());
    };
    track.onended = () => {
      if (stopped) return;
      stop();
      onEnded();
    };
    const settings = track.getSettings() as MediaTrackSettings & { displaySurface?: string; cursor?: string };
    return {
      stream,
      track,
      audio: audioTrack,
      info: {
        source: SOURCES[settings.displaySurface ?? ""] ?? "unknown",
        width: settings.width ?? 0,
        height: settings.height ?? 0,
        maxWidth: request.maxWidth,
        maxHeight: request.maxHeight,
        frameRate: Math.round(settings.frameRate ?? request.frameRate) || request.frameRate,
        cursor: request.cursor,
      },
      stop,
    };
  },
};
