import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Realtime, synced } from "./realtime";
import { realtimeUrl, sessionToken } from "./api";

class Socket {
  static OPEN = 1;
  static instances: Socket[] = [];
  readyState = 0;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;
  onerror?: () => void;
  send = vi.fn();
  constructor(public url: string) { Socket.instances.push(this); }
  open() { this.readyState = 1; this.onopen?.(); }
  event(data: unknown) { this.onmessage?.({ data: JSON.stringify(data) }); }
  close() { this.readyState = 3; this.onclose?.(); }
}

beforeEach(() => {
  vi.useFakeTimers();
  Socket.instances = [];
  vi.stubGlobal("WebSocket", Socket);
  sessionToken.set("a".repeat(64));
});
afterEach(() => { vi.useRealTimers(); sessionStorage.clear(); localStorage.clear(); });

it("uses the web client's origin for realtime, not a local API host", () => {
  const expected = new URL("/api/realtime", window.location.href);
  expected.protocol = expected.protocol === "https:" ? "wss:" : "ws:";
  expect(realtimeUrl()).toBe(expected.href);
});

it("authenticates in a frame and synchronizes history after the server acknowledges the subscription", () => {
  const client = new Realtime();
  client.watch("server-1");
  client.start();
  const socket = Socket.instances[0];
  socket.open();
  expect(socket.url).not.toContain(sessionToken.get());
  expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual({ type: "authenticate", token: sessionToken.get() });
  socket.event({ type: "ready", peerId: "peer" });
  expect(JSON.parse(socket.send.mock.calls[1][0])).toEqual({ type: "server.watch", serverId: "server-1" });
  expect(JSON.parse(socket.send.mock.calls[2][0])).toEqual({ type: "ping" });
  const revision = client.getSnapshot().revision;
  socket.event({ type: "server.snapshot", serverId: "server-1", channels: {} });
  expect(client.getSnapshot().revision).toBeGreaterThan(revision);
  client.stop();
});

it("syncs the account's own data on each connection only, not on each server switch", () => {
  const client = new Realtime();
  client.watch("server-1");
  client.start();
  const first = Socket.instances[0];
  first.open();
  first.event({ type: "ready", peerId: "peer" });
  const { connection } = client.getSnapshot();
  expect(connection).toBe(1);
  client.watch("server-2");
  first.event({ type: "server.snapshot", serverId: "server-2", channels: {} });
  expect(client.getSnapshot().connection).toBe(connection);
  // Reconnecting syncs it again.
  first.close();
  vi.advanceTimersByTime(1_000);
  const second = Socket.instances[1];
  second.open();
  second.event({ type: "ready", peerId: "peer" });
  expect(client.getSnapshot().connection).toBe(connection + 1);
  client.stop();
});

it("reconnects after loss and ignores events from the old socket", async () => {
  const client = new Realtime();
  client.start();
  const first = Socket.instances[0];
  first.open();
  first.event({ type: "ready", peerId: "first" });
  first.close();
  expect(client.getSnapshot().status).toBe("reconnecting");
  await vi.advanceTimersByTimeAsync(500);
  const second = Socket.instances[1];
  first.event({ type: "ready", peerId: "stale" });
  expect(client.getSnapshot().status).toBe("reconnecting");
  second.open();
  second.event({ type: "ready", peerId: "second" });
  expect(client.getSnapshot().status).toBe("connected");
  client.stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(Socket.instances).toHaveLength(2);
});

it("measures the round trip to the server from the heartbeat", async () => {
  const client = new Realtime();
  const seen: (number | null)[] = [];
  client.onLatency(ms => seen.push(ms));
  client.start();
  const socket = Socket.instances[0];
  socket.open();
  socket.event({ type: "ready", peerId: "peer" });
  await vi.advanceTimersByTimeAsync(42);
  socket.event({ type: "pong" });
  expect(client.latency).toBe(42);
  // A pong nobody waits for (duplicate) changes nothing.
  await vi.advanceTimersByTimeAsync(100);
  socket.event({ type: "pong" });
  expect(client.latency).toBe(42);
  socket.close();
  expect(client.latency).toBeNull();
  expect(seen).toEqual([42, null]);
  client.stop();
});

it("fetches a server's data once per switch: after its subscription is acknowledged", () => {
  const client = new Realtime();
  client.watch("server-1");
  client.start();
  // The first connection is still being made: read from the API meanwhile.
  expect(synced(client.getSnapshot(), "server-1")).toBe(-1);
  expect(synced(client.getSnapshot())).toBe(-1);
  const socket = Socket.instances[0];
  socket.open();
  socket.event({ type: "ready", peerId: "peer" });
  // Connected, but the subscription is not acknowledged yet.
  expect(synced(client.getSnapshot(), "server-1")).toBe(0);
  const account = synced(client.getSnapshot());
  expect(account).toBeGreaterThan(0);
  socket.event({ type: "server.snapshot", serverId: "server-1", channels: {} });
  const first = synced(client.getSnapshot(), "server-1");
  expect(first).toBeGreaterThan(0);
  // Switching: nothing for the new server until its snapshot, then one new value.
  client.watch("server-2");
  expect(synced(client.getSnapshot(), "server-2")).toBe(0);
  socket.event({ type: "server.snapshot", serverId: "server-2", channels: {} });
  const second = synced(client.getSnapshot(), "server-2");
  expect(second).toBeGreaterThan(first);
  expect(synced(client.getSnapshot())).toBe(account);
  // Offline: what was fetched stays; a server opened now is read from the API.
  socket.close();
  expect(synced(client.getSnapshot(), "server-2")).toBe(second);
  expect(synced(client.getSnapshot())).toBe(account);
  client.stop();
});

it("reads from the API right away when the first connection fails", () => {
  const client = new Realtime();
  client.start();
  Socket.instances[0].close();
  expect(synced(client.getSnapshot(), "server-1")).toBe(-1);
  expect(synced(client.getSnapshot())).toBe(-1);
  client.stop();
});
