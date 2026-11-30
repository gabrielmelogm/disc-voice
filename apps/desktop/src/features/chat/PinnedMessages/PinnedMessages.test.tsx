import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ChatMessage, RealtimeEvent } from "@disc-voice/shared";
import { PinnedMessages } from "./PinnedMessages";
import { usePins } from "@/hooks/usePins";
import { ChannelHeader } from "@/features/workspace/ChannelDetails";
import { ServerRolesProvider } from "@/features/servers/ServerRoles";
import type { Realtime } from "@/lib/realtime";
import { api } from "@/lib/api";
import { everyone, role, serverRoles } from "@/test/serverRoles";

const channel = { id: "channel-1", serverId: "server-1", name: "geral", type: "text" as const };
const me = { id: "00000000-0000-4000-8000-0000000000aa", email: "eu@example.com", name: "Levi" };
const ana = { id: "00000000-0000-4000-8000-0000000000bb", email: "ana@example.com", name: "Ana Souza" };
const chat = (id: string, content: string, pinnedAt?: string): ChatMessage => ({
  id, channelId: channel.id, clientId: `client-${id}`, author: ana, content, createdAt: "2026-11-17T10:00:00Z", pinnedAt,
});

function realtime() {
  const listeners = new Set<(event: RealtimeEvent) => void>();
  return {
    client: { onEvent: (fn: (event: RealtimeEvent) => void) => { listeners.add(fn); return () => listeners.delete(fn); } } as unknown as Realtime,
    emit: (event: RealtimeEvent) => act(() => listeners.forEach(fn => fn(event))),
  };
}

describe("pinned messages", () => {
  it("keeps the list current with live pins, unpins and deletes", async () => {
    vi.spyOn(api, "pins").mockResolvedValue([chat("1", "Pauta", "2026-11-30T10:00:00Z")]);
    const live = realtime();
    const { result } = renderHook(() => usePins(live.client, 1, channel.id));
    await waitFor(() => expect(result.current.pins).toHaveLength(1));
    live.emit({ type: "message.updated", message: chat("2", "Documento", "2026-11-30T11:00:00Z") });
    expect(result.current.pins.map(m => m.id)).toEqual(["2", "1"]);
    // An edit to a message that is not pinned changes nothing.
    live.emit({ type: "message.updated", message: chat("3", "Outra") });
    live.emit({ type: "message.updated", message: chat("1", "Pauta") });
    expect(result.current.pins.map(m => m.id)).toEqual(["2"]);
    live.emit({ type: "message.deleted", channelId: channel.id, messageId: "2" });
    expect(result.current.pins).toEqual([]);
    // Another channel's events are ignored.
    live.emit({ type: "message.updated", message: { ...chat("4", "Longe", "2026-11-30T12:00:00Z"), channelId: "other" } });
    expect(result.current.pins).toEqual([]);
  });

  it("shows the counter on the Fixadas tab and switches sections", async () => {
    const user = userEvent.setup();
    const onTab = vi.fn();
    const { rerender } = render(<ChannelHeader channel={channel} pinCount={0} onTab={onTab} />);
    expect(screen.getByRole("button", { name: "Conversa" })).toHaveAttribute("aria-current", "page");
    await user.click(screen.getByRole("button", { name: "Fixadas" }));
    expect(onTab).toHaveBeenCalledWith("pins");
    rerender(<ChannelHeader channel={channel} pinCount={3} tab="pins" onTab={onTab} />);
    expect(screen.getByRole("button", { name: "Fixadas, 3 mensagens" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "Arquivos" })).toBeDisabled();
  });

  it("lists text, files and media; jumps to a message and unpins it", async () => {
    const user = userEvent.setup();
    const image = { id: "i1", filename: "foto.png", url: "/api/files/i1", size: 1024, contentType: "image/png", width: null, height: null };
    const pins = [chat("2", "", "2026-11-30T11:00:00Z"), chat("1", "Pauta da semana", "2026-11-30T10:00:00Z")];
    pins[0].attachments = [image];
    const apply = vi.fn();
    const unpin = vi.spyOn(api, "pin").mockResolvedValue(chat("1", "Pauta da semana"));
    const onJump = vi.fn();
    const members = [{ user: me, owner: false, roles: ["pin"] }, { user: ana, owner: false, roles: [] }];
    render(<ServerRolesProvider value={serverRoles(me.id, members, [role("pin", "Fixadores", 1, 128), everyone()])}>
      <PinnedMessages channel={channel} self={me} onJump={onJump}
        pins={{ pins, loading: false, error: "", retry: vi.fn(), apply }} /></ServerRolesProvider>);
    expect(screen.getByText("Pauta da semana")).toBeVisible();
    expect(screen.getByRole("button", { name: "Ver imagem foto.png" })).toBeVisible();
    await user.click(screen.getAllByRole("button", { name: "Ir para a mensagem de Ana Souza" })[1]);
    expect(onJump).toHaveBeenCalledWith("1");
    await user.click(screen.getAllByRole("button", { name: "Desafixar mensagem de Ana Souza" })[1]);
    expect(unpin).toHaveBeenCalledWith(channel.id, "1", false);
    await waitFor(() => expect(apply).toHaveBeenCalledWith(chat("1", "Pauta da semana")));
  });

  it("hides unpinning without permission and explains an empty list", () => {
    const members = [{ user: me, owner: false, roles: [] }];
    const { rerender } = render(<ServerRolesProvider value={serverRoles(me.id, members)}>
      <PinnedMessages channel={channel} self={me} onJump={vi.fn()}
        pins={{ pins: [chat("1", "Pauta", "2026-11-30T10:00:00Z")], loading: false, error: "", retry: vi.fn(), apply: vi.fn() }} /></ServerRolesProvider>);
    expect(screen.queryByRole("button", { name: /Desafixar/ })).not.toBeInTheDocument();
    rerender(<ServerRolesProvider value={serverRoles(me.id, members)}>
      <PinnedMessages channel={channel} self={me} onJump={vi.fn()}
        pins={{ pins: [], loading: false, error: "", retry: vi.fn(), apply: vi.fn() }} /></ServerRolesProvider>);
    expect(screen.getByText("Nenhuma mensagem fixada")).toBeVisible();
  });
});
