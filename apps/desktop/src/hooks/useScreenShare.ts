import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { ScreenInfo, ScreenRequest } from "@noxxie/shared";
import { errorMessage } from "@/lib/audio";
import { browserScreen, type BrowserScreen } from "@/lib/browserScreen";
import { nativeScreen, type ScreenClaim } from "@/lib/nativeScreen";
import { voice } from "@/locales/voice";

/**
 * - `pending`: still asking the app whether native capture exists.
 * - `unavailable`: a browser without getDisplayMedia, or a platform without a backend yet.
 * - `picking`: the system picker is open, waiting for the user.
 */
export type ScreenStatus = "pending" | "unavailable" | "idle" | "picking" | "live";

export interface ScreenShareController {
  status: ScreenStatus;
  info: ScreenInfo | null;
  /** The browser's capture (web client); the desktop apps' frames come from `nativeScreen.frame`. */
  stream: MediaStream | null;
  error: string | null;
  start: (request: ScreenRequest) => Promise<void>;
  /** Stops sharing, or cancels the picker while it is open. */
  stop: () => void;
  previewFailed: (message?: string) => void;
}

function initialStatus(): ScreenStatus {
  if (browserScreen.supported()) return "idle";
  return isTauri() ? "pending" : "unavailable";
}

export function useScreenShare(): ScreenShareController {
  const [status, setStatus] = useState<ScreenStatus>(initialStatus);
  const [info, setInfo] = useState<ScreenInfo | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const supported = status !== "pending" && status !== "unavailable";
  const generation = useRef(0);
  const mounted = useRef(false);
  const claim = useRef<ScreenClaim | null>(null);
  /** The browser's capture this test holds (web client). */
  const capture = useRef<BrowserScreen | null>(null);

  useEffect(() => {
    if (status !== "pending") return;
    let disposed = false;
    void nativeScreen.supported().then((native) => {
      if (!disposed) setStatus(native ? "idle" : "unavailable");
    });
    return () => { disposed = true; };
  }, [status]);

  const reset = useCallback(() => {
    generation.current += 1;
    setInfo(null);
    setStream(null);
    setStatus((current) => (current === "picking" || current === "live" ? "idle" : current));
  }, []);

  /** Releases the engine only while this test holds it: never ends a call's sharing. */
  const release = useCallback(() => {
    const held = claim.current;
    claim.current = null;
    // Also dismisses the picker if a start is still waiting on the user.
    held?.release();
    capture.current?.stop();
    capture.current = null;
  }, []);

  const stop = useCallback(() => {
    reset();
    release();
  }, [reset, release]);

  /** The web client: each capture is its own, so the call's sharing goes on. */
  const startBrowser = useCallback(async (request: ScreenRequest) => {
    release();
    const attempt = ++generation.current;
    setStatus("picking");
    setInfo(null);
    setStream(null);
    setError(null);
    try {
      const shared = await browserScreen.start(request, false, () => {
        if (capture.current !== shared) return;
        capture.current = null;
        reset();
      });
      if (!mounted.current || generation.current !== attempt) { shared?.stop(); return; }
      capture.current = shared;
      setInfo(shared?.info ?? null);
      setStream(shared?.stream ?? null);
      setStatus(shared ? "live" : "idle");
    } catch (cause) {
      if (!mounted.current || generation.current !== attempt) return;
      setError(errorMessage(cause));
      setStatus("idle");
    }
  }, [release, reset]);

  const start = useCallback(async (request: ScreenRequest) => {
    if (browserScreen.supported()) return startBrowser(request);
    // Restarting replaces our own capture: that is not being taken over.
    claim.current = null;
    const mine: ScreenClaim = nativeScreen.claim(() => {
      if (claim.current !== mine) return;
      claim.current = null;
      reset();
      if (mounted.current) setError(voice.t("screenTakenByCall"));
    });
    claim.current = mine;
    const attempt = ++generation.current;
    setStatus("picking");
    setInfo(null);
    setError(null);
    try {
      const shared = await nativeScreen.start(request);
      if (!mounted.current || generation.current !== attempt) return;
      setInfo(shared);
      setStatus(shared ? "live" : "idle");
      if (!shared && claim.current === mine) claim.current = null;
    } catch (cause) {
      if (!mounted.current || generation.current !== attempt) return;
      setError(errorMessage(cause));
      setStatus("idle");
      if (claim.current === mine) claim.current = null;
    }
  }, [reset, startBrowser]);

  const previewFailed = useCallback((message?: string) => {
    stop();
    setError(message ?? voice.t("screenPreviewFailed"));
  }, [stop]);

  useEffect(() => {
    if (!supported) return;
    mounted.current = true;
    window.addEventListener("pagehide", stop);
    return () => {
      mounted.current = false;
      window.removeEventListener("pagehide", stop);
      generation.current += 1;
      release();
    };
  }, [supported, stop, release]);

  return { status, info, stream, error, start, stop, previewFailed };
}
