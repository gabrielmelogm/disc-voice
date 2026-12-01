import { useCallback, useEffect, useRef, useState } from "react";
import type { ChosenStatus, RealtimeEvent, User } from "@noxxie/shared";
import type { Realtime } from "@/lib/realtime";
import { notificationPrefs, playNotificationSound, showDesktopNotification } from "@/lib/notifications";
import { voice } from "@/locales/voice";

/** A call from someone into their voice room, ringing for the user. */
export type IncomingRing = Omit<Extract<RealtimeEvent, { type: "voice.ring" }>, "type">;

/** What happened to the user's own call, shown for a few seconds. */
export interface RingNotice { text: string; error: boolean }

/** The ring repeats this often while a call is waiting. */
const RING_REPEAT_MS = 2_500;
/** How long a notice about the user's own call stays. */
const NOTICE_MS = 4_000;
/** A call disappears this long after it should have stopped, in case its end never arrives. */
const GRACE_MS = 3_000;

function focused() {
  return typeof document.hasFocus === "function" ? document.hasFocus() : true;
}

/**
 * Calls into voice rooms: the ones ringing for the user (with a sound and an
 * OS notification, except in "Não perturbe") and what happened to the calls
 * the user made (ringing, declined, unanswered).
 */
export function useVoiceRings({ realtime, connected, user, status }: {
  realtime: Realtime;
  /** The realtime connection is up; without it the server forgets the calls. */
  connected: boolean;
  user: User;
  status: ChosenStatus;
}) {
  const [incoming, setIncoming] = useState<IncomingRing[]>([]);
  const [notice, setNotice] = useState<RingNotice | null>(null);
  const latest = useRef({ user, status });
  latest.current = { user, status };

  const drop = useCallback((callerId: string, channelId?: string) => {
    setIncoming(current => current.filter(ring => ring.caller.id !== callerId || (channelId !== undefined && ring.channelId !== channelId)));
  }, []);

  useEffect(() => realtime.onEvent((event: RealtimeEvent) => {
    const { user, status } = latest.current;
    if (event.type === "voice.ring") {
      if (event.caller.id === user.id) return;
      const { type: _, ...ring } = event;
      // A new call from the same person replaces the old one.
      setIncoming(current => [...current.filter(r => r.caller.id !== ring.caller.id), ring]);
      if (status !== "dnd" && !focused() && notificationPrefs().desktop) {
        void showDesktopNotification(voice.t("callingYou", { name: ring.caller.name }), voice.t("joinIn", { channel: ring.channelName, server: ring.serverName }), ring.caller.name);
      }
      return;
    }
    if (event.type === "voice.ring.ended") {
      if (event.user.id === user.id) drop(event.caller.id, event.channelId);
      if (event.caller.id === user.id) {
        if (event.reason === "declined") setNotice({ text: voice.t("ringDeclined", { name: event.user.name }), error: false });
        if (event.reason === "timeout") setNotice({ text: voice.t("ringNoAnswer", { name: event.user.name }), error: false });
      }
      return;
    }
    if (event.type === "voice.ring.started") {
      setNotice({ text: voice.t("ringCalling", { name: event.user.name }), error: false });
      return;
    }
    if (event.type === "error" && event.operation === "voice.ring") setNotice({ text: event.message, error: true });
  }), [realtime, drop]);

  // Rings while a call waits, unless the user asked not to be disturbed.
  const ringing = incoming.length > 0 && status !== "dnd";
  useEffect(() => {
    if (!ringing) return;
    playNotificationSound();
    const timer = setInterval(playNotificationSound, RING_REPEAT_MS);
    return () => clearInterval(timer);
  }, [ringing]);

  // The server ends calls on time; this only covers an end that got lost.
  useEffect(() => {
    if (!incoming.length) return;
    const timers = incoming.map(ring => setTimeout(() => drop(ring.caller.id, ring.channelId), ring.expiresInMs + GRACE_MS));
    return () => timers.forEach(clearTimeout);
  }, [incoming, drop]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => { if (!connected) setIncoming([]); }, [connected]);

  /** Calls someone into the room the user is in. */
  const call = useCallback((person: User) => {
    try { realtime.send({ type: "voice.ring", userId: person.id }); }
    catch (cause) { setNotice({ text: cause instanceof Error ? cause.message : voice.t("ringFailed"), error: true }); }
  }, [realtime]);

  const decline = useCallback((ring: IncomingRing) => {
    drop(ring.caller.id, ring.channelId);
    try { realtime.send({ type: "voice.ring.decline", callerId: ring.caller.id }); }
    catch { /* Unanswered, it stops ringing on its own. */ }
  }, [realtime, drop]);

  /** Stops showing a call the user is answering (joining the room ends it for everyone). */
  const dismiss = useCallback((ring: IncomingRing) => drop(ring.caller.id, ring.channelId), [drop]);

  return { incoming, notice, call, decline, dismiss };
}
