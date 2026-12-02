import type {
  DrawColor, DrawMode, DrawPolicy, DrawTool, RealtimeEvent, ScreenPoint, ScreenStroke, User, VoiceParticipant,
} from "@noxxie/shared";
import { voice as messages } from "@/locales/voice";
import type { Realtime } from "./realtime";

/**
 * Pointing and drawing on the screens shared in a call (issue #36).
 *
 * Pointers, strokes and requests travel through the realtime server, which
 * checks who may draw on each screen and keeps the drawings for whoever joins
 * later. This store follows them for the call we are in, apart from the call's
 * own state, so a pointer moving doesn't re-render the whole app.
 */

/** Coordinates go from 0 to this across a screen, as in the API. */
export const SCALE = 10_000;
/** The API's limits: points per message and per stroke, strokes per screen. */
export const MAX_BATCH = 64;
export const MAX_STROKE_POINTS = 2_000;
export const MAX_STROKES = 300;
/** How often the pointer and the stroke being drawn are sent, in ms (well under the API's 25 a second). */
export const POINT_EVERY_MS = 100;
export const DRAW_EVERY_MS = 70;
/** A pointer that stopped moving this long ago is hidden (its app may have gone away). */
export const POINTER_TTL_MS = 6_000;

export const DEFAULT_POLICY: DrawPolicy = { mode: "everyone", allowed: [] };
const isDefaultPolicy = (policy: DrawPolicy) => policy.mode === DEFAULT_POLICY.mode && !policy.allowed.length;

/** Hex of each color of the palette, the same for everyone. */
export const DRAW_COLORS: Record<DrawColor, string> = {
  red: "#ff4d6d", lime: "#d4f542", blue: "#3ba0ff", yellow: "#ffd23f", white: "#ffffff",
};
/** Colors whose tag reads better with dark text. */
export const LIGHT_COLORS = new Set(["#d4f542", "#ffd23f", "#ffffff"]);

/** Each person's pointer has its own color, picked from their account. */
const POINTER_COLORS = ["#3ba0ff", "#ff8a4d", "#5dd38e", "#ff4d6d", "#b18cff", "#ffd23f", "#4dd8e0"];
export function pointerColor(userId: string) {
  let hash = 0;
  for (const char of userId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return POINTER_COLORS[hash % POINTER_COLORS.length];
}

/** Whether someone other than the sharer may draw under `policy`. */
export function policyAllows(policy: DrawPolicy, userId: string) {
  return policy.mode === "everyone" || (policy.mode === "chosen" && policy.allowed.includes(userId));
}

/** Whether `userId` may draw on the screen `sharer` shares. */
export function mayDraw(sharer: VoiceParticipant | undefined, userId: string | undefined) {
  if (!sharer || !userId) return false;
  return sharer.user.id === userId || policyAllows(sharer.draw ?? DEFAULT_POLICY, userId);
}

export interface Pointer {
  peerId: string;
  userId: string;
  at: ScreenPoint;
  /** When it last moved (`Date.now()`). */
  seen: number;
}

export interface AnnotationState {
  /** Strokes on each shared screen, by the sharer's peer, oldest first. */
  boards: Record<string, ScreenStroke[]>;
  /** Pointers of the others on each screen, by the sharer's peer and then by theirs. */
  pointers: Record<string, Record<string, Pointer>>;
  /** People asking to draw on our screen, oldest first. */
  asks: User[];
  /** The last refusal from the server (not allowed to draw, too many drawings). */
  error: string;
}

const EMPTY: AnnotationState = { boards: {}, pointers: {}, asks: [], error: "" };

/** What the store needs to know of the call. */
export interface CallView {
  channelId: string | null;
  peerId: string;
  participants: VoiceParticipant[];
}

const clamp = (value: number) => Math.max(0, Math.min(SCALE, Math.round(value)));
export const toPoint = (x: number, y: number): ScreenPoint => [clamp(x * SCALE), clamp(y * SCALE)];

export class ScreenAnnotations {
  private state: AnnotationState = EMPTY;
  private changes = new Set<() => void>();
  private sweep?: ReturnType<typeof setInterval>;

  /** Our pointer: the screen, the spot not sent yet, and when one last went. */
  private pointing: { screen: string; pending: ScreenPoint | null; sent: number; timer?: ReturnType<typeof setTimeout> } | null = null;
  /** The stroke we are drawing, with the points not sent yet and when a piece last went (or it started). */
  private drawing: { screen: string; stroke: ScreenStroke; pending: ScreenPoint[]; sent: number; timer?: ReturnType<typeof setTimeout> } | null = null;

  /** Who we chose to draw on our screen, while we share it; sent again if the call reconnects. */
  private ownPolicy: DrawPolicy = DEFAULT_POLICY;

  constructor(private realtime: Pick<Realtime, "send">, private call: () => CallView, private self: () => string | undefined) {}

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.changes.add(listener);
    return () => { this.changes.delete(listener); };
  };
  private update(next: Partial<AnnotationState>) {
    this.state = { ...this.state, ...next };
    this.changes.forEach(listener => listener());
  }


  /** The call ended or changed: nothing of it stays. */
  reset() {
    clearInterval(this.sweep);
    this.sweep = undefined;
    clearTimeout(this.pointing?.timer);
    clearTimeout(this.drawing?.timer);
    this.pointing = null;
    this.drawing = null;
    if (this.state !== EMPTY) this.update(EMPTY);
  }

  private send(command: Parameters<Realtime["send"]>[0]) {
    try { this.realtime.send(command); } catch { /* Offline: the call reconnects and the drawings come back with it. */ }
  }

  /** A realtime event, after the call handled it (so `call()` is up to date). */
  handle(event: RealtimeEvent) {
    if (event.type === "error" && event.operation.startsWith("screen.")) {
      // A refused stroke stays out of our own drawing too.
      if (event.operation === "screen.draw" && this.drawing) {
        const { screen, stroke, timer } = this.drawing;
        clearTimeout(timer);
        this.drawing = null;
        this.removeStrokes(screen, s => s.id === stroke.id && s.userId === stroke.userId);
      }
      this.update({ error: event.message });
      return;
    }
    const call = this.call();
    if (event.type === "voice.joined") {
      if (event.channelId !== call.channelId) return;
      this.reset();
      this.update({ boards: event.boards ?? {} });
      return;
    }
    if (!("channelId" in event) || event.channelId !== call.channelId) return;
    switch (event.type) {
      case "voice.participants": return this.participants(event.participants);
      case "voice.left": return this.reset();
      case "screen.point": return this.pointed(event.screenId, event.peerId, event.userId, event.at);
      case "screen.draw": return this.drawn(event.screenId, event.stroke, event.points);
      case "screen.erase": return this.removeStrokes(event.screenId, s => {
        if (event.userId === null) return true;
        return s.userId === event.userId && (event.stroke === null || s.id === event.stroke);
      });
      case "screen.asked":
        if (event.screenId !== call.peerId) return;
        this.update({ asks: [...this.state.asks.filter(u => u.id !== event.user.id), event.user] });
        return;
    }
  }

  /** Screens that stopped, and people who left, take their drawings and pointers along. */
  private participants(participants: VoiceParticipant[]) {
    const sharing = new Set(participants.filter(p => p.screen).map(p => p.peerId));
    const present = new Set(participants.map(p => p.peerId));
    const boards = Object.fromEntries(Object.entries(this.state.boards).filter(([screen]) => sharing.has(screen)));
    const pointers = Object.fromEntries(Object.entries(this.state.pointers)
      .filter(([screen]) => sharing.has(screen))
      .map(([screen, map]) => [screen, Object.fromEntries(Object.entries(map).filter(([peer]) => present.has(peer)))]));
    const me = participants.find(p => p.peerId === this.call().peerId);
    // Asks end with our sharing, and once the person may draw or left.
    const asks = !me?.screen ? [] : this.state.asks.filter(u => participants.some(p => p.user.id === u.id) && !mayDraw(me, u.id));
    if (this.drawing && !sharing.has(this.drawing.screen)) this.endStroke();
    if (this.pointing && !sharing.has(this.pointing.screen)) this.stopPointing();
    this.update({ boards, pointers, asks });
  }

  private pointed(screen: string, peerId: string, userId: string, at: ScreenPoint | null) {
    const map = { ...this.state.pointers[screen] };
    if (at) map[peerId] = { peerId, userId, at, seen: Date.now() };
    else delete map[peerId];
    this.update({ pointers: { ...this.state.pointers, [screen]: map } });
    if (at && !this.sweep) this.sweep = setInterval(() => this.forgetStale(), 1_000);
  }

  private forgetStale() {
    const now = Date.now();
    let changed = false;
    let any = false;
    const pointers: AnnotationState["pointers"] = {};
    for (const [screen, map] of Object.entries(this.state.pointers)) {
      const fresh = Object.fromEntries(Object.entries(map).filter(([, p]) => now - p.seen < POINTER_TTL_MS));
      if (Object.keys(fresh).length !== Object.keys(map).length) changed = true;
      if (Object.keys(fresh).length) any = true;
      pointers[screen] = fresh;
    }
    if (changed) this.update({ pointers });
    if (!any) { clearInterval(this.sweep); this.sweep = undefined; }
  }

  private drawn(screen: string, head: Omit<ScreenStroke, "points">, points: ScreenPoint[]) {
    const strokes = this.state.boards[screen] ?? [];
    const index = strokes.findIndex(s => s.id === head.id && s.userId === head.userId);
    const next = index < 0
      ? [...strokes, { ...head, points }]
      : strokes.map((s, i) => i === index ? { ...s, points: [...s.points, ...points] } : s);
    this.update({ boards: { ...this.state.boards, [screen]: next } });
  }

  private removeStrokes(screen: string, remove: (stroke: ScreenStroke) => boolean) {
    const strokes = this.state.boards[screen];
    if (!strokes) return;
    this.update({ boards: { ...this.state.boards, [screen]: strokes.filter(s => !remove(s)) } });
  }

  // Pointing

  /** Shows our pointer at `at` on `screen` to the others (sent a few times a second). */
  point(screen: string, at: ScreenPoint) {
    if (this.pointing && this.pointing.screen !== screen) this.stopPointing();
    this.pointing ??= { screen, pending: null, sent: 0 };
    const pointing = this.pointing;
    pointing.pending = at;
    if (pointing.timer) return;
    const wait = Math.max(0, pointing.sent + POINT_EVERY_MS - Date.now());
    pointing.timer = setTimeout(() => {
      pointing.timer = undefined;
      if (this.pointing !== pointing || !pointing.pending) return;
      this.send({ type: "screen.point", screenId: screen, at: pointing.pending });
      pointing.pending = null;
      pointing.sent = Date.now();
    }, wait);
  }

  /** Hides our pointer from the others. */
  stopPointing() {
    const pointing = this.pointing;
    if (!pointing) return;
    clearTimeout(pointing.timer);
    this.pointing = null;
    if (pointing.sent) this.send({ type: "screen.point", screenId: pointing.screen, at: null });
  }

  // Drawing

  /** Starts a stroke of ours on `screen`; false when the screen is full. */
  startStroke(screen: string, tool: DrawTool, color: DrawColor, at: ScreenPoint): boolean {
    this.endStroke();
    const userId = this.self();
    if (!userId) return false;
    if ((this.state.boards[screen]?.length ?? 0) >= MAX_STROKES) {
      this.update({ error: messages.t("drawingFull") });
      return false;
    }
    const stroke: ScreenStroke = { id: Math.floor(Math.random() * 0xffff_ffff), userId, tool, color, points: [at] };
    this.drawing = { screen, stroke, pending: [at], sent: Date.now() };
    this.update({ boards: { ...this.state.boards, [screen]: [...(this.state.boards[screen] ?? []), stroke] }, error: "" });
    this.schedule();
    return true;
  }

  /** Adds a point to the stroke being drawn. */
  extendStroke(at: ScreenPoint) {
    const drawing = this.drawing;
    if (!drawing) return;
    const points = this.state.boards[drawing.screen]?.find(s => s === drawing.stroke)?.points;
    if (!points || points.length >= MAX_STROKE_POINTS) return;
    const last = points[points.length - 1];
    if (last && last[0] === at[0] && last[1] === at[1]) return;
    const stroke = { ...drawing.stroke, points: [...points, at] };
    drawing.pending.push(at);
    this.replaceStroke(drawing.screen, drawing.stroke, stroke);
    drawing.stroke = stroke;
    this.schedule();
  }

  /** Finishes the stroke being drawn, sending what is left of it. */
  endStroke() {
    const drawing = this.drawing;
    if (!drawing) return;
    clearTimeout(drawing.timer);
    this.drawing = null;
    while (drawing.pending.length) this.flush(drawing);
  }

  private replaceStroke(screen: string, old: ScreenStroke, stroke: ScreenStroke) {
    const strokes = this.state.boards[screen] ?? [];
    this.update({ boards: { ...this.state.boards, [screen]: strokes.map(s => s === old ? stroke : s) } });
  }

  private schedule() {
    const drawing = this.drawing;
    if (!drawing) return;
    // Once it is time, a new point sends the piece itself instead of waiting
    // for the timer: we may draw on our own screen through the overlay with
    // this window in the tray, where a hidden page's timers run once a second.
    if (Date.now() - drawing.sent >= DRAW_EVERY_MS) {
      clearTimeout(drawing.timer);
      drawing.timer = undefined;
      this.flush(drawing);
    }
    if (drawing.timer || !drawing.pending.length) return;
    drawing.timer = setTimeout(() => {
      drawing.timer = undefined;
      if (this.drawing !== drawing) return;
      this.flush(drawing);
      // A long batch may leave points for the next tick.
      if (drawing.pending.length) this.schedule();
    }, Math.max(0, drawing.sent + DRAW_EVERY_MS - Date.now()));
  }

  private flush(drawing: NonNullable<ScreenAnnotations["drawing"]>) {
    if (!drawing.pending.length) return;
    drawing.sent = Date.now();
    const points = drawing.pending.splice(0, MAX_BATCH);
    const { id, tool, color } = drawing.stroke;
    this.send({ type: "screen.draw", screenId: drawing.screen, stroke: id, tool, color, points });
  }

  /** Erases our last stroke on `screen`. */
  undo(screen: string) {
    this.endStroke();
    const userId = this.self();
    const mine = (this.state.boards[screen] ?? []).filter(s => s.userId === userId);
    const last = mine[mine.length - 1];
    if (!last) return;
    this.removeStrokes(screen, s => s === last);
    this.send({ type: "screen.erase", screenId: screen, stroke: last.id });
  }

  /** Erases every stroke of ours on `screen`. */
  clearMine(screen: string) {
    this.endStroke();
    const userId = this.self();
    this.removeStrokes(screen, s => s.userId === userId);
    this.send({ type: "screen.erase", screenId: screen });
  }

  /** Erases everyone's strokes on our own screen. */
  clearAll(screen: string) {
    this.endStroke();
    this.removeStrokes(screen, () => true);
    this.send({ type: "screen.erase", screenId: screen, all: true });
  }

  // Our screen's permissions

  /** Who may draw on the screen we share. */
  setPolicy(mode: DrawMode, allowed: string[]) {
    this.ownPolicy = { mode, allowed };
    this.send({ type: "screen.policy", mode, allowed });
  }

  /**
   * We start sharing with the dialog's choice; it goes with our controls
   * (`restorePolicy`), as the server starts every sharing with anyone allowed.
   */
  startSharing(policy: DrawPolicy) {
    this.ownPolicy = policy;
  }

  /**
   * Right after our controls reach the server while we share: the sharing
   * just started, or a reconnect started it over with anyone allowed, so our
   * choice goes again (the server ignores it when nothing changed).
   */
  restorePolicy() {
    const { mode, allowed } = this.ownPolicy;
    if (!isDefaultPolicy(this.ownPolicy)) this.send({ type: "screen.policy", mode, allowed });
  }

  /** Lets `userId` draw on our screen (switching to "chosen" people). */
  allow(policy: DrawPolicy, userId: string) {
    this.setPolicy("chosen", [...new Set([...(policy.mode === "chosen" ? policy.allowed : []), userId])]);
    this.dismiss(userId);
  }

  /** Forgets someone's request without letting them draw. */
  dismiss(userId: string) {
    this.update({ asks: this.state.asks.filter(u => u.id !== userId) });
  }

  /** Asks whoever shares `screen` to let us draw. */
  ask(screen: string) {
    this.send({ type: "screen.ask", screenId: screen });
  }

  clearError() {
    if (this.state.error) this.update({ error: "" });
  }
}
