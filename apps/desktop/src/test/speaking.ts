import type { SpeakingSource } from "@/lib/voice";

/** Who speaks in a test call, changed with `set`. */
export function speakingStore(initial: string[] = []): SpeakingSource & { set: (ids: string[]) => void } {
  let ids = initial;
  const listeners = new Set<() => void>();
  return {
    getSpeaking: () => ids,
    subscribeSpeaking: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    set: next => { ids = next; listeners.forEach(listener => listener()); },
  };
}
