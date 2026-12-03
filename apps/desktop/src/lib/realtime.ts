import type { RealtimeCommand, RealtimeEvent } from "@noxxie/shared";
import { notifications } from "@/locales/notifications";
import { realtimeUrl, sessionToken } from "./api";

export type RealtimeStatus = "connecting" | "connected" | "reconnecting" | "offline";

export interface RealtimeSnapshot {
  status: RealtimeStatus;
  /** Goes up each time a server subscription is acknowledged (`server.snapshot`), on every connection and server switch. */
  revision: number;
  /** Goes up on each (re)connection only. */
  connection: number;
  /** The server the last `server.snapshot` of this connection acknowledged; `undefined` before it arrives. */
  watched?: string | null;
}

/**
 * When to (re)fetch data that live events then keep current: a number that changes
 * whenever the data must be fetched again, or `0` to wait.
 *
 * With a `serverId`, the server's data (channels' history, members, roles, pins):
 * connected, it is fetched once the subscription to that server is acknowledged,
 * closing the gap between the HTTP answer and live events, and so only once per switch.
 * Without one, the account's own data (DMs, friends): once per connection.
 * Without a connection, it is read from the API right away (`-1`), except while the
 * first connection is still being made.
 */
export function synced(state: RealtimeSnapshot, serverId?: string | null): number {
  const key = serverId === undefined ? state.connection : state.revision;
  if (state.status === "connected") return serverId === undefined || state.watched === serverId ? key : 0;
  if (state.status === "connecting" && !state.connection) return 0;
  return key || -1;
}

export class Realtime {
  private socket?: WebSocket;
  private retry?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private stopped = true;
  private attempts = 0;
  private watching: string | null = null;
  private lastSeen = 0;
  private listeners = new Set<(event: RealtimeEvent) => void>();
  private changes = new Set<() => void>();
  /** See `synced` for what each counter syncs. */
  private snapshot: RealtimeSnapshot = { status: "connecting", revision: 0, connection: 0 };
  /** When the unanswered ping left; 0 when none is out. */
  private pingSent = 0;
  private latencyMs: number | null = null;
  private latencyListeners = new Set<(ms: number | null) => void>();

  /**
   * Round trip to the API in milliseconds, from the heartbeat; `null` while
   * disconnected. Kept out of the snapshot so it never re-renders the app.
   */
  get latency() { return this.latencyMs; }
  onLatency = (listener: (ms: number | null) => void) => {
    this.latencyListeners.add(listener);
    return () => { this.latencyListeners.delete(listener); };
  };
  private setLatency(ms: number | null) {
    if (ms === this.latencyMs) return;
    this.latencyMs = ms;
    this.latencyListeners.forEach(listener => listener(ms));
  }
  private ping() {
    this.pingSent = Date.now();
    this.send({ type: "ping" });
  }

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.changes.add(listener);
    return () => { this.changes.delete(listener); };
  };
  onEvent = (listener: (event: RealtimeEvent) => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private status(status: RealtimeStatus) {
    if (status !== "connected") {
      this.pingSent = 0;
      this.setLatency(null);
    }
    // A new connection waits for its own `server.snapshot`.
    this.snapshot = { status, revision: this.snapshot.revision, connection: this.snapshot.connection + (status === "connected" ? 1 : 0) };
    this.changes.forEach(listener => listener());
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    clearInterval(this.heartbeat);
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
    this.status("offline");
  }

  watch(serverId: string | null) {
    this.watching = serverId;
    if (this.snapshot.status === "connected") this.send({ type: "server.watch", serverId });
  }

  send(command: RealtimeCommand) {
    if (this.socket?.readyState !== WebSocket.OPEN || this.snapshot.status !== "connected") {
      throw new Error(notifications.t("realtimeUnavailable"));
    }
    this.socket.send(JSON.stringify(command));
  }

  private connect() {
    if (this.stopped || !sessionToken.get()) return;
    this.status(this.attempts ? "reconnecting" : "connecting");
    const socket = new WebSocket(realtimeUrl());
    this.socket = socket;
    this.lastSeen = Date.now();
    socket.onopen = () => {
      if (this.socket !== socket) return;
      socket.send(JSON.stringify({ type: "authenticate", token: sessionToken.get() }));
    };
    socket.onmessage = event => {
      if (this.socket !== socket) return;
      let data: RealtimeEvent;
      try { data = JSON.parse(String(event.data)) as RealtimeEvent; } catch { socket.close(); return; }
      this.lastSeen = Date.now();
      if (data.type === "session.expired") {
        this.stop();
        sessionToken.clear();
        window.dispatchEvent(new Event("noxxie:session-expired"));
        return;
      }
      if (data.type === "pong" && this.pingSent) {
        this.setLatency(Date.now() - this.pingSent);
        this.pingSent = 0;
      }
      if (data.type === "ready") {
        this.attempts = 0;
        this.status("connected");
        this.watch(this.watching);
        // Measure right away instead of after the first heartbeat.
        this.ping();
      }
      if (data.type === "server.snapshot" && data.serverId === this.watching) {
        // Synchronize history after the subscription is acknowledged, closing
        // the gap between an HTTP snapshot and the server starting live events.
        this.snapshot = { ...this.snapshot, revision: this.snapshot.revision + 1, watched: data.serverId };
        this.changes.forEach(listener => listener());
      }
      this.listeners.forEach(listener => listener(data));
    };
    socket.onerror = () => socket.close();
    socket.onclose = () => {
      if (this.socket !== socket || this.stopped) return;
      this.socket = undefined;
      clearInterval(this.heartbeat);
      this.status("reconnecting");
      this.retry = setTimeout(() => this.connect(), Math.min(10_000, 500 * 2 ** this.attempts++));
    };
    clearInterval(this.heartbeat);
    this.heartbeat = setInterval(() => {
      if (Date.now() - this.lastSeen > (this.snapshot.status === "connected" ? 45_000 : 10_000)) {
        // Detach immediately, even when the browser takes time to close a dead TCP connection.
        socket.close();
        socket.onclose?.(new CloseEvent("close"));
      } else if (this.snapshot.status === "connected") {
        this.ping();
      }
    }, 5_000);
  }
}
