import type { Activity, ActivityKind } from "@noxxie/shared";
import { chat } from "@/locales/chat";

const verbs = {
  playing: "activityPlaying",
  streaming: "activityStreaming",
  listening: "activityListening",
  watching: "activityWatching",
  competing: "activityCompeting",
} as const satisfies Record<ActivityKind, string>;

/** "Jogando Minecraft". */
export function activityLabel(activity: Activity) {
  return chat.t(verbs[activity.kind] ?? "activityOther", { name: activity.name });
}

/** Second line, e.g. the song and artist or the game mode. */
export function activityDetail(activity: Activity) {
  return [activity.details, activity.state].filter(Boolean).join(" · ");
}

/** Applies a realtime update to the activities map. */
export function withActivity(current: Record<string, Activity>, userId: string, activity: Activity | null) {
  if (!activity) {
    if (!(userId in current)) return current;
    const next = { ...current };
    delete next[userId];
    return next;
  }
  return { ...current, [userId]: activity };
}
