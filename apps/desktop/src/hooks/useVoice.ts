import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { Realtime } from "@/lib/realtime";
import { Voice, type SpeakingSource } from "@/lib/voice";

export function useVoice(realtime: Realtime) {
  const voice = useMemo(() => new Voice(realtime), [realtime]);
  const state = useSyncExternalStore(voice.subscribe, voice.getSnapshot);
  useEffect(() => { voice.start(); return () => voice.dispose(); }, [voice]);
  return { voice, state };
}

const quiet = () => () => {};

/** Whether this peer is speaking: re-renders when that changes, not when anyone else starts or stops. */
export function useSpeaking(source: SpeakingSource | undefined, peerId: string) {
  return useSyncExternalStore(source?.subscribeSpeaking ?? quiet, () => !!source?.getSpeaking().includes(peerId));
}
