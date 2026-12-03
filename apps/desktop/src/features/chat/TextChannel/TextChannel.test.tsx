import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage, RealtimeEvent } from "@noxxie/shared";
import { refreshMessages, TextChannel } from "./TextChannel";
import { ServerRolesProvider } from "@/features/servers/ServerRoles";
import type { Realtime } from "@/lib/realtime";
import { api } from "@/lib/api";
import { isHeldAwake } from "@/lib/traySleep";
import { everyone, role, serverRoles } from "@/test/serverRoles";
import { imageLinks } from "@/features/chat/MessageContent";

// Spied, to tell whether a keystroke parses the messages again.
vi.mock("@/features/chat/MessageContent", async original => {
  const actual = await original<typeof import("@/features/chat/MessageContent")>();
  return { ...actual, imageLinks: vi.fn(actual.imageLinks) };
});

const channel = { id: "channel-1", serverId: "server-1", name: "geral", type: "text" as const };
const author = { id: "user-1", email: "amigo@example.com", name: "Amigo" };
const chat = (id: string, content: string): ChatMessage => ({
  id, channelId: channel.id, clientId: `client-${id}`, author, content, createdAt: "2026-11-17T10:00:00Z",
});
function realtime() {
  const listeners = new Set<(event: RealtimeEvent) => void>();
  const send = vi.fn();
  return {
    client: {
      onEvent: (fn: (event: RealtimeEvent) => void) => { listeners.add(fn); return () => listeners.delete(fn); },
      send,
    } as unknown as Realtime,
    send,
    emit: (event: RealtimeEvent) => act(() => listeners.forEach(fn => fn(event))),
  };
}

describe("text chat", () => {
  it("does not parse the messages again on each keystroke", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "messages").mockResolvedValue({ messages: [chat("1", "primeira"), chat("2", "veja https://example.com/a.png"), chat("3", "terceira")], hasMore: false });
    render(<TextChannel channel={channel} realtime={realtime().client} revision={1} />);
    expect(await screen.findByText("terceira")).toBeVisible();
    vi.mocked(imageLinks).mockClear();
    await user.type(screen.getByRole("textbox"), "digitando");
    expect(imageLinks).not.toHaveBeenCalled();
  });

  it("waits for the subscription before loading the history, then loads it once", async () => {
    const messages = vi.spyOn(api, "messages").mockResolvedValue({ messages: [chat("1", "oi")], hasMore: false });
    const live = realtime();
    const view = render(<TextChannel channel={channel} realtime={live.client} revision={0} />);
    await act(async () => {});
    expect(messages).not.toHaveBeenCalled();
    view.rerender(<TextChannel channel={channel} realtime={live.client} revision={4} />);
    expect(await screen.findByText("oi")).toBeVisible();
    expect(messages).toHaveBeenCalledTimes(1);
  });

  it("retries with the same client id and deduplicates the live acknowledgement", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "messages").mockResolvedValue({ messages: [], hasMore: false });
    const send = vi.spyOn(api, "sendMessage").mockRejectedValueOnce(new Error("Sem conexão"));
    const live = realtime();
    render(<TextChannel channel={channel} realtime={live.client} revision={1} />);
    await user.type(screen.getByRole("textbox"), "Olá comunidade");
    await user.click(screen.getByRole("button", { name: "Enviar mensagem" }));
    expect(await screen.findByText(/Sem conexão/)).toBeVisible();
    const [, clientId] = send.mock.calls[0];
    const saved = { ...chat("1", "Olá comunidade"), clientId };
    send.mockResolvedValue(saved);
    await user.click(screen.getByRole("button", { name: "Reenviar" }));
    await waitFor(() => expect(screen.queryByText("Não enviada")).not.toBeInTheDocument());
    live.emit({ type: "message.created", message: saved });
    expect(screen.getAllByText("Olá comunidade")).toHaveLength(1);
    expect(send.mock.calls[1]).toEqual([channel.id, clientId, "Olá comunidade"]);
  });

  it("keeps its interface in the tray while a message is being typed", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "messages").mockResolvedValue({ messages: [], hasMore: false });
    const { unmount } = render(<TextChannel channel={channel} realtime={realtime().client} revision={1} />);
    expect(isHeldAwake()).toBe(false);
    await user.type(screen.getByRole("textbox"), "Rascunho");
    expect(isHeldAwake()).toBe(true);
    await user.clear(screen.getByRole("textbox"));
    expect(isHeldAwake()).toBe(false);
    await user.type(screen.getByRole("textbox"), "De novo");
    unmount();
    expect(isHeldAwake()).toBe(false);
  });

  it("recovers gaps from the REST watermark rather than the last live event", async () => {
    const history = vi.spyOn(api, "messages").mockResolvedValueOnce({ messages: [chat("1", "Primeira")], hasMore: false })
      .mockResolvedValueOnce({ messages: [chat("2", "Perdida"), chat("3", "Ao vivo")], hasMore: false })
      .mockResolvedValueOnce({ messages: [chat("1", "Primeira"), chat("2", "Perdida"), chat("3", "Ao vivo")], hasMore: false });
    const live = realtime();
    const { rerender } = render(<TextChannel channel={channel} realtime={live.client} revision={1} />);
    await screen.findByText("Primeira");
    live.emit({ type: "message.created", message: chat("3", "Ao vivo") });
    rerender(<TextChannel channel={channel} realtime={live.client} revision={2} />);
    await screen.findByText("Perdida");
    expect(history.mock.calls[1][1]).toEqual({ after: "1" });
    // Then the newest page again, for edits and deletions missed meanwhile.
    await waitFor(() => expect(history.mock.calls[2]?.[1]).toEqual({ before: "4" }));
    expect(screen.getAllByText("Ao vivo")).toHaveLength(1);
    expect([...screen.getByRole("log").querySelectorAll("article .message-text")].map(p => p.textContent)).toEqual(["Primeira", "Perdida", "Ao vivo"]);
  });

  it("shows the current author name after a profile update", async () => {
    vi.spyOn(api, "messages").mockResolvedValue({ messages: [chat("1", "Oi")], hasMore: false });
    const live = realtime();
    render(<TextChannel channel={channel} realtime={live.client} revision={1} />);
    await screen.findByText("Oi");
    live.emit({ type: "user.updated", user: { ...author, name: "Amiga Nova" } });
    expect(screen.getByRole("button", { name: "Amiga Nova" })).toBeVisible();
    expect(screen.queryByText("Amigo")).not.toBeInTheDocument();
  });

  it("shows who left the server as a quiet line without actions", async () => {
    const left: ChatMessage = { ...chat("1", "saiu do servidor."), kind: "member_left" };
    vi.spyOn(api, "messages").mockResolvedValue({ messages: [left, { ...chat("2", "Voltei"), createdAt: "2026-11-17T10:01:00Z" }], hasMore: false });
    render(<TextChannel channel={channel} realtime={realtime().client} revision={1} self={{ id: "me", email: "eu@example.com", name: "Eu" }} />);
    await screen.findByText("Voltei");
    const notice = screen.getByText("saiu do servidor.", { exact: false }).closest("p")!;
    expect(notice).toHaveClass("system-message");
    expect(notice).toHaveTextContent("Amigo saiu do servidor.");
    expect(notice.closest("article")).toBeNull();
    // Only the name opens the profile: no reactions, replies or menu.
    expect(within(notice).getAllByRole("button").map(b => b.textContent)).toEqual(["Amigo"]);
    // The next message from the same person starts a new group.
    expect(screen.getByText("Voltei").closest("article")).not.toHaveClass("grouped");
  });

  it("opens at a focused message and catches up to the latest ones", async () => {
    const history = vi.spyOn(api, "messages")
      .mockResolvedValueOnce({ messages: [chat("4", "Antes"), chat("5", "Procurada")], hasMore: true })
      .mockResolvedValueOnce({ messages: [chat("6", "Depois")], hasMore: false });
    render(<TextChannel channel={channel} realtime={realtime().client} revision={1} focusId="5" />);
    await screen.findByText("Depois");
    expect(history.mock.calls[0][1]).toEqual({ before: "6" });
    expect(history.mock.calls[1][1]).toEqual({ after: "5" });
    expect(screen.getByText("Procurada").closest("article")).toHaveClass("is-focused");
    expect(screen.getByRole("button", { name: "Carregar mensagens anteriores" })).toBeVisible();
  });

  it("tells others the user is typing, at most once every few seconds", async () => {
    vi.spyOn(Date, "now").mockReturnValue(10_000);
    const user = userEvent.setup();
    vi.spyOn(api, "messages").mockResolvedValue({ messages: [], hasMore: false });
    const live = realtime();
    render(<TextChannel channel={channel} realtime={live.client} revision={1} />);
    await user.type(screen.getByRole("textbox"), "Oi");
    expect(live.send).toHaveBeenCalledTimes(1);
    expect(live.send).toHaveBeenCalledWith({ type: "typing.start", channelId: channel.id });
    vi.mocked(Date.now).mockReturnValue(13_500);
    await user.type(screen.getByRole("textbox"), "!");
    expect(live.send).toHaveBeenCalledTimes(2);
  });

  it("keeps working when the realtime connection is down", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "messages").mockResolvedValue({ messages: [], hasMore: false });
    const live = realtime();
    live.send.mockImplementation(() => { throw new Error("offline"); });
    render(<TextChannel channel={channel} realtime={live.client} revision={1} />);
    await user.type(screen.getByRole("textbox"), "Oi");
    expect(screen.getByRole("textbox")).toHaveValue("Oi");
  });

  it("shows who is typing until they stop or send the message", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.spyOn(api, "messages").mockResolvedValue({ messages: [], hasMore: false });
      const live = realtime();
      const elisa = { id: "user-2", email: "elisa@example.com", name: "Elisa Prado" };
      render(<TextChannel channel={channel} realtime={live.client} revision={1} self={{ id: "me", email: "eu@example.com", name: "Eu" }} />);
      live.emit({ type: "typing", channelId: channel.id, user: elisa });
      // Typing elsewhere, or our own echo, shows nothing.
      live.emit({ type: "typing", channelId: "other", user: author });
      live.emit({ type: "typing", channelId: channel.id, user: { id: "me", email: "eu@example.com", name: "Eu" } });
      expect(screen.getByText("Elisa Prado está digitando…")).toBeVisible();
      live.emit({ type: "typing", channelId: channel.id, user: author });
      expect(screen.getByText("Elisa Prado e Amigo estão digitando…")).toBeVisible();
      // Her message arrived: only Amigo is still typing.
      live.emit({ type: "message.created", message: { ...chat("9", "Pronto"), author: elisa } });
      expect(screen.getByText("Amigo está digitando…")).toBeVisible();
      // Without a new announcement, the indicator goes away.
      act(() => { vi.advanceTimersByTime(6_100); });
      expect(screen.queryByText(/digitando/)).not.toBeInTheDocument();
      expect(screen.getByText(/Enter para enviar/)).toBeVisible();
    } finally { vi.useRealTimers(); }
  });

  it("reports the newest message as read while the user sees the bottom of the chat", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(api, "messages").mockResolvedValue({ messages: [chat("1", "Oi"), chat("2", "Tudo bem?")], hasMore: false });
    const live = realtime();
    const onRead = vi.fn();
    render(<TextChannel channel={channel} realtime={live.client} revision={1} readState={null} onRead={onRead} />);
    await waitFor(() => expect(onRead).toHaveBeenLastCalledWith("2", 0));
    live.emit({ type: "message.created", message: chat("3", "Nova") });
    expect(onRead).toHaveBeenLastCalledWith("3", 0);
  });

  it("waits for the read marker before loading the chat", async () => {
    const history = vi.spyOn(api, "messages").mockResolvedValue({ messages: [chat("1", "Oi")], hasMore: false });
    const props = { channel, realtime: realtime().client, revision: 1, onRead: vi.fn() };
    const { rerender } = render(<TextChannel {...props} />);
    await act(async () => {});
    expect(history).not.toHaveBeenCalled();
    rerender(<TextChannel {...props} readState={null} />);
    await screen.findByText("Oi");
    expect(history.mock.calls[0][1]).toEqual({});
  });

  describe("loaded history limit", () => {
    const many = (from: number, count: number) => Array.from({ length: count }, (_, i) => chat(String(from + i), `Mensagem ${from + i}`));
    const rows = () => screen.getByRole("log").querySelectorAll("[data-message-id]");

    it("lets the oldest messages go at the bottom of a long chat", async () => {
      vi.spyOn(api, "messages").mockResolvedValueOnce({ messages: many(1000, 350), hasMore: false });
      render(<TextChannel channel={channel} realtime={realtime().client} revision={1} />);
      await screen.findByText("Mensagem 1349");
      await waitFor(() => expect(rows()).toHaveLength(200));
      expect(screen.queryByText("Mensagem 1149")).not.toBeInTheDocument();
      expect(screen.getByText("Mensagem 1150")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Carregar mensagens anteriores" })).toBeVisible();
    });

    it("lets each row skip layout off screen only after its first layout", async () => {
      vi.spyOn(api, "messages").mockResolvedValueOnce({ messages: many(1000, 3), hasMore: false });
      const realtimeClient = realtime();
      render(<TextChannel channel={channel} realtime={realtimeClient.client} revision={1} />);
      await screen.findByText("Mensagem 1002");
      await waitFor(() => rows().forEach(row => expect(row).toHaveAttribute("data-settled")));
      realtimeClient.emit({ type: "message.created", message: chat("1003", "Nova") });
      expect(screen.getByText("Nova").closest("article")).not.toHaveAttribute("data-settled");
      await waitFor(() => expect(screen.getByText("Nova").closest("article")).toHaveAttribute("data-settled"));
    });

    it("lets the newest go while reading older pages, and the oldest on the way back", async () => {
      let resolveNewer: (page: { messages: ChatMessage[]; hasMore: boolean }) => void = () => {};
      const history = vi.spyOn(api, "messages")
        .mockResolvedValueOnce({ messages: many(1050, 200), hasMore: true })
        .mockResolvedValueOnce({ messages: many(900, 150), hasMore: true })
        .mockReturnValueOnce(new Promise(resolve => { resolveNewer = resolve; }));
      render(<TextChannel channel={channel} realtime={realtime().client} revision={1} />);
      await screen.findByText("Mensagem 1249");
      await userEvent.click(screen.getByRole("button", { name: "Carregar mensagens anteriores" }));
      await screen.findByText("Mensagem 900");
      expect(history.mock.calls[1][1]).toEqual({ before: "1050" });
      expect(rows()).toHaveLength(300);
      expect(screen.queryByText("Mensagem 1200")).not.toBeInTheDocument();
      // Scrolling back down loads them again, from the last one kept.
      await waitFor(() => expect(history).toHaveBeenCalledTimes(3));
      expect(history.mock.calls[2][1]).toEqual({ after: "1199" });
      await act(async () => resolveNewer({ messages: many(1200, 100), hasMore: false }));
      expect(screen.getByText("Mensagem 1299")).toBeInTheDocument();
      expect(rows()).toHaveLength(300);
      expect(screen.queryByText("Mensagem 999")).not.toBeInTheDocument();
      expect(screen.getByText("Mensagem 1000")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Carregar mensagens anteriores" })).toBeVisible();
      // Back at the bottom, only the newest stay.
      fireEvent.scroll(screen.getByRole("log"));
      await waitFor(() => expect(rows()).toHaveLength(200));
      expect(screen.getByText("Mensagem 1100")).toBeInTheDocument();
      expect(screen.queryByText("Mensagem 1099")).not.toBeInTheDocument();
    });
  });

  describe("new messages divider", () => {
    const me = { id: "me", email: "eu@example.com", name: "Eu" };
    const mine = (id: string, content: string): ChatMessage => ({ ...chat(id, content), author: me });
    const unread = (lastReadId: string, count = 3) => ({ channelId: channel.id, serverId: channel.serverId, lastReadId, unread: count });
    const rect = (top: number, bottom: number) => ({ top, bottom, height: bottom - top, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;

    it("opens at the last read message, with the divider before the first unread one", async () => {
      const history = vi.spyOn(api, "messages")
        .mockResolvedValueOnce({ messages: [chat("4", "Lida antes"), chat("5", "Última lida")], hasMore: true })
        .mockResolvedValueOnce({ messages: [chat("6", "Primeira nova"), chat("7", "Segunda nova")], hasMore: false });
      render(<TextChannel channel={channel} realtime={realtime().client} revision={1} self={me} readState={unread("5")} onRead={vi.fn()} />);
      await screen.findByText("Segunda nova");
      expect(history.mock.calls[0][1]).toEqual({ before: "6" });
      expect(history.mock.calls[1][1]).toEqual({ after: "5" });
      const divider = screen.getByRole("separator", { name: "Novas mensagens" });
      expect(divider.nextElementSibling).toBe(screen.getByText("Primeira nova").closest("article"));
      expect(screen.getByRole("button", { name: "Carregar mensagens anteriores" })).toBeVisible();
    });

    it("skips the user's own messages when placing the divider", async () => {
      vi.spyOn(api, "messages")
        .mockResolvedValueOnce({ messages: [chat("5", "Última lida")], hasMore: false })
        .mockResolvedValueOnce({ messages: [mine("6", "Minha"), chat("7", "Do amigo")], hasMore: false });
      render(<TextChannel channel={channel} realtime={realtime().client} revision={1} self={me} readState={unread("5")} onRead={vi.fn()} />);
      await screen.findByText("Do amigo");
      expect(screen.getByRole("separator", { name: "Novas mensagens" }).nextElementSibling).toBe(screen.getByText("Do amigo").closest("article"));
    });

    it.each([["nothing unread", unread("5", 0)], ["a channel never read", unread("0")], ["no marker", null]])("shows no divider with %s", async (_, readState) => {
      const history = vi.spyOn(api, "messages").mockResolvedValue({ messages: [chat("5", "Oi"), chat("6", "Tudo bem?")], hasMore: false });
      render(<TextChannel channel={channel} realtime={realtime().client} revision={1} self={me} readState={readState} onRead={vi.fn()} />);
      await screen.findByText("Tudo bem?");
      expect(history.mock.calls[0][1]).toEqual({});
      expect(screen.queryByRole("separator", { name: "Novas mensagens" })).not.toBeInTheDocument();
    });

    it("scrolls the divider near the top of the view instead of the bottom", async () => {
      vi.spyOn(api, "messages")
        .mockResolvedValueOnce({ messages: [chat("5", "Última lida")], hasMore: false })
        .mockResolvedValueOnce({ messages: [chat("6", "Nova")], hasMore: false });
      const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute("role") === "log") return rect(100, 500);
        if (this.hasAttribute("data-new-divider")) return rect(900, 901);
        return rect(0, 0);
      });
      try {
        render(<TextChannel channel={channel} realtime={realtime().client} revision={1} self={me} readState={unread("5")} onRead={vi.fn()} />);
        await screen.findByText("Nova");
        // 900 - 100 - 16: the divider sits 16px below the top of the list.
        expect(screen.getByRole("log").scrollTop).toBe(784);
      } finally { bounds.mockRestore(); }
    });

    it("pages newer messages in, and holds live ones until the gap closes", async () => {
      let resolve: (page: { messages: ChatMessage[]; hasMore: boolean }) => void = () => {};
      const history = vi.spyOn(api, "messages")
        .mockResolvedValueOnce({ messages: [chat("5", "Última lida")], hasMore: false })
        .mockResolvedValueOnce({ messages: [chat("6", "Nova")], hasMore: true })
        .mockImplementationOnce(() => new Promise(done => { resolve = done; }));
      const live = realtime();
      render(<TextChannel channel={channel} realtime={live.client} revision={1} self={me} readState={unread("5")} onRead={vi.fn()} />);
      await screen.findByText("Nova");
      await waitFor(() => expect(history.mock.calls[2]?.[1]).toEqual({ after: "6" }));
      expect(screen.getByText("Carregando mensagens mais novas…")).toBeVisible();
      live.emit({ type: "message.created", message: chat("99", "Ao vivo") });
      expect(screen.queryByText("Ao vivo")).not.toBeInTheDocument();
      await act(async () => resolve({ messages: [chat("7", "Mais nova")], hasMore: false }));
      expect(screen.getByText("Mais nova")).toBeVisible();
      expect(screen.queryByText("Carregando mensagens mais novas…")).not.toBeInTheDocument();
      live.emit({ type: "message.created", message: chat("100", "Agora sim") });
      expect(screen.getByText("Agora sim")).toBeVisible();
    });

    it("marks as read only the messages the user has seen", async () => {
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      vi.spyOn(api, "messages")
        .mockResolvedValueOnce({ messages: [chat("5", "Última lida")], hasMore: false })
        .mockResolvedValueOnce({ messages: [chat("6", "Vista"), chat("7", "Abaixo"), chat("8", "Bem abaixo")], hasMore: false });
      const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute("role") === "log") return rect(0, 300);
        const id = this.dataset.messageId;
        // Messages 5 and 6 fit in the view; 7 and 8 are below it.
        return id ? rect(Number(id) * 100 - 450, Number(id) * 100 - 350) : rect(0, 0);
      });
      try {
        const onRead = vi.fn();
        render(<TextChannel channel={channel} realtime={realtime().client} revision={1} self={me} readState={unread("5")} onRead={onRead} />);
        await screen.findByText("Bem abaixo");
        await waitFor(() => expect(onRead).toHaveBeenCalledWith("6", 2));
        expect(onRead).not.toHaveBeenCalledWith("8", expect.anything());
      } finally { bounds.mockRestore(); }
    });

    it("shows a bar while the divider is above the view, which marks everything as read", async () => {
      const user = userEvent.setup();
      vi.spyOn(api, "messages")
        .mockResolvedValueOnce({ messages: [chat("5", "Última lida")], hasMore: false })
        .mockResolvedValueOnce({ messages: [chat("6", "Nova"), chat("7", "Outra")], hasMore: false });
      const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute("role") === "log") return rect(100, 500);
        if (this.hasAttribute("data-new-divider")) return rect(20, 21);
        return rect(0, 0);
      });
      try {
        const onRead = vi.fn();
        render(<TextChannel channel={channel} realtime={realtime().client} revision={1} self={me} readState={unread("5", 2)} onRead={onRead} />);
        expect(await screen.findByRole("button", { name: "2 novas mensagens" })).toBeVisible();
        await user.click(screen.getByRole("button", { name: "Marcar como lida" }));
        expect(onRead).toHaveBeenLastCalledWith("7", 0);
        expect(screen.queryByRole("separator", { name: "Novas mensagens" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Marcar como lida" })).not.toBeInTheDocument();
      } finally { bounds.mockRestore(); }
    });

    it("removes the divider when the user sends a message", async () => {
      const user = userEvent.setup();
      vi.spyOn(api, "messages")
        .mockResolvedValueOnce({ messages: [chat("5", "Última lida")], hasMore: false })
        .mockResolvedValueOnce({ messages: [chat("6", "Nova")], hasMore: false });
      vi.spyOn(api, "sendMessage").mockResolvedValue(mine("7", "Respondi"));
      render(<TextChannel channel={channel} realtime={realtime().client} revision={1} self={me} readState={unread("5")} onRead={vi.fn()} />);
      await screen.findByRole("separator", { name: "Novas mensagens" });
      await user.type(screen.getByRole("textbox"), "Respondi{Enter}");
      expect(screen.queryByRole("separator", { name: "Novas mensagens" })).not.toBeInTheDocument();
    });

    it("works in direct conversations too", async () => {
      const dm = { id: "dm-1", serverId: null, name: "dm", type: "dm" as const };
      vi.spyOn(api, "messages")
        .mockResolvedValueOnce({ messages: [{ ...chat("5", "Oi"), channelId: dm.id }], hasMore: false })
        .mockResolvedValueOnce({ messages: [{ ...chat("6", "Sumiu?"), channelId: dm.id }], hasMore: false });
      render(<TextChannel channel={dm} peer={author} realtime={realtime().client} revision={1} self={me}
        readState={{ channelId: dm.id, serverId: null, lastReadId: "5", unread: 1 }} onRead={vi.fn()} />);
      await screen.findByText("Sumiu?");
      expect(screen.getByRole("separator", { name: "Novas mensagens" }).nextElementSibling).toBe(screen.getByText("Sumiu?").closest("article"));
    });
  });

  it("waits for the window to have focus before marking messages as read", async () => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    vi.spyOn(api, "messages").mockResolvedValue({ messages: [chat("1", "Oi")], hasMore: false });
    const onRead = vi.fn();
    render(<TextChannel channel={channel} realtime={realtime().client} revision={1} readState={null} onRead={onRead} />);
    await screen.findByText("Oi");
    expect(onRead).not.toHaveBeenCalled();
    focus.mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event("focus")); });
    expect(onRead).toHaveBeenCalledWith("1", 0);
  });

  it("names the other person in a direct conversation", async () => {
    vi.spyOn(api, "messages").mockResolvedValue({ messages: [], hasMore: false });
    const dm = { id: "dm-1", serverId: null, name: "dm", type: "dm" as const };
    render(<TextChannel channel={dm} peer={author} realtime={realtime().client} revision={1} />);
    expect(await screen.findByText("Esse é o começo da sua conversa com Amigo.")).toBeVisible();
    expect(screen.getByPlaceholderText("Conversar com Amigo")).toBeVisible();
  });

  describe("reactions, mentions, edits and deletes", () => {
    const me = { id: "00000000-0000-4000-8000-0000000000aa", email: "eu@example.com", name: "Levi" };
    const ana = { id: "00000000-0000-4000-8000-0000000000bb", email: "ana@example.com", name: "Ana Souza" };
    beforeEach(() => {
      Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
        configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute("open", ""); },
      });
      Object.defineProperty(HTMLDialogElement.prototype, "close", {
        configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute("open"); },
      });
    });

    it("shows reaction counts, highlights the user's own, and toggles them", async () => {
      const user = userEvent.setup();
      const reacted = { ...chat("1", "Bom dia"), author: ana, reactions: [
        { emoji: "🔥", count: 2, users: [ana.id, me.id] },
        { emoji: "👀", count: 1, users: [ana.id] },
      ] };
      vi.spyOn(api, "messages").mockResolvedValue({ messages: [reacted], hasMore: false });
      const react = vi.spyOn(api, "react").mockResolvedValue([{ emoji: "👀", count: 1, users: [ana.id] }]);
      const live = realtime();
      render(<TextChannel channel={channel} realtime={live.client} revision={1} self={me} members={[me, ana]} />);
      const fire = await screen.findByRole("button", { name: /Ana Souza e Você reagiram com 🔥/ });
      expect(fire).toHaveAttribute("aria-pressed", "true");
      expect(fire).toHaveTextContent("2");
      expect(screen.getByRole("button", { name: /Ana Souza reagiu com 👀/ })).toHaveAttribute("aria-pressed", "false");
      await user.click(fire);
      expect(react).toHaveBeenCalledWith(channel.id, "1", "🔥", false);
      await waitFor(() => expect(screen.queryByRole("button", { name: /com 🔥/ })).not.toBeInTheDocument());
      // Someone else reacts: the count updates live.
      live.emit({ type: "message.reactions", channelId: channel.id, messageId: "1", reactions: [{ emoji: "👀", count: 2, users: [ana.id, "x"] }] });
      expect(screen.getByRole("button", { name: /Ana Souza, Alguém reagiram com 👀|Ana Souza e Alguém reagiram com 👀/ })).toHaveTextContent("2");
      // Quick reactions from the message's toolbar.
      await user.click(screen.getByRole("button", { name: "Reagir com 👍" }));
      expect(react).toHaveBeenLastCalledWith(channel.id, "1", "👍", true);
    });

    it("suggests members after @ and sends the mention by id", async () => {
      const user = userEvent.setup();
      vi.spyOn(api, "messages").mockResolvedValue({ messages: [], hasMore: false });
      const send = vi.spyOn(api, "sendMessage").mockImplementation(async (_, clientId, content) => ({ ...chat("5", content), clientId, author: me }));
      render(<TextChannel channel={channel} realtime={realtime().client} revision={1} self={me} members={[me, ana]} />);
      const field = screen.getByRole("textbox");
      await user.type(field, "oi @so");
      const option = screen.getByRole("option", { name: "Ana Souza" });
      expect(option).toHaveAttribute("aria-selected", "true");
      // The user's own name is not offered.
      await user.keyboard("{Enter}");
      expect(field).toHaveValue("oi @Ana Souza ");
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
      await user.type(field, "revisa?{Enter}");
      expect(send).toHaveBeenCalledWith(channel.id, expect.any(String), `oi <@${ana.id}> revisa?`);
    });

    it("says when nobody can be mentioned", async () => {
      const user = userEvent.setup();
      vi.spyOn(api, "messages").mockResolvedValue({ messages: [], hasMore: false });
      render(<TextChannel channel={channel} realtime={realtime().client} revision={1} self={me} members={[me]} />);
      await user.type(screen.getByRole("textbox"), "@");
      expect(screen.getByRole("listbox")).toHaveTextContent("Ninguém para mencionar ainda");
      expect(screen.queryByRole("option")).not.toBeInTheDocument();
    });

    it("offers @everyone only to who may mention everyone", async () => {
      const user = userEvent.setup();
      vi.spyOn(api, "messages").mockResolvedValue({ messages: [], hasMore: false });
      const send = vi.spyOn(api, "sendMessage").mockImplementation(async (_, clientId, content) => ({ ...chat("5", content), clientId, author: me }));
      const plain = serverRoles(me.id, [{ user: me, owner: false, roles: [] }, { user: ana, owner: true, roles: [] }]);
      const { unmount } = render(<ServerRolesProvider value={plain}><TextChannel channel={channel} realtime={realtime().client} revision={1} self={me} members={[me, ana]} /></ServerRolesProvider>);
      await user.type(screen.getByRole("textbox"), "@ev");
      expect(screen.queryByRole("option", { name: /@everyone/ })).not.toBeInTheDocument();
      expect(screen.getByRole("listbox")).toHaveTextContent("Ninguém encontrado");
      unmount();

      const announcer = serverRoles(me.id, [{ user: me, owner: false, roles: ["mod"] }], [role("mod", "Avisos", 1, 32), everyone()]);
      render(<ServerRolesProvider value={announcer}><TextChannel channel={channel} realtime={realtime().client} revision={1} self={me} members={[me, ana]} /></ServerRolesProvider>);
      const field = screen.getByRole("textbox");
      await user.type(field, "@");
      expect(screen.getByRole("option", { name: /@everyone/ })).toHaveAttribute("aria-selected", "true");
      expect(screen.getByRole("option", { name: "Ana Souza" })).toBeInTheDocument();
      await user.keyboard("{Enter}");
      expect(field).toHaveValue("@everyone ");
      await user.type(field, "reunião{Enter}");
      expect(send).toHaveBeenCalledWith(channel.id, expect.any(String), "<@everyone> reunião");
    });

    it("highlights @everyone for the others", async () => {
      vi.spyOn(api, "messages").mockResolvedValue({ messages: [{ ...chat("1", "<@everyone> reunião"), author: ana }], hasMore: false });
      render(<TextChannel channel={channel} realtime={realtime().client} revision={1} self={me} />);
      const mention = await screen.findByText("@everyone");
      expect(mention).toHaveClass("mention", "self");
      expect(mention.closest("article")).toHaveClass("mentions-me");
    });

    it("highlights messages that mention the user", async () => {
      const mentioned = { ...chat("1", `<@${me.id}> consegue revisar?`), author: ana, mentions: [me] };
      vi.spyOn(api, "messages").mockResolvedValue({ messages: [mentioned, { ...chat("2", "outra"), author: ana }], hasMore: false });
      render(<TextChannel channel={channel} realtime={realtime().client} revision={1} self={me} />);
      const mention = await screen.findByText("@Levi");
      expect(mention).toHaveClass("mention", "self");
      expect(mention.closest("article")).toHaveClass("mentions-me");
      expect(screen.getByText("outra").closest("article")).not.toHaveClass("mentions-me");
    });

    it("edits the user's own messages and shows the marker", async () => {
      const user = userEvent.setup();
      const mine = { ...chat("1", `Oi <@${ana.id}>`), author: me, mentions: [ana] };
      vi.spyOn(api, "messages").mockResolvedValue({ messages: [{ ...chat("0", "Dela"), author: ana }, mine], hasMore: false });
      const edit = vi.spyOn(api, "editMessage").mockImplementation(async (_, id, content) =>
        ({ ...mine, id, content, editedAt: "2026-11-17T10:05:00Z" }));
      const live = realtime();
      render(<TextChannel channel={channel} realtime={live.client} revision={1} self={me} members={[me, ana]} />);
      await screen.findByText("Dela");
      // Only one's own messages can be edited.
      expect(within(screen.getByText("Dela").closest("article")!).queryByRole("button", { name: "Editar mensagem" })).not.toBeInTheDocument();
      // ↑ in the empty composer edits the last one, with names instead of ids.
      await user.click(screen.getByRole("textbox"));
      await user.keyboard("{ArrowUp}");
      const box = screen.getByRole("textbox", { name: "Editar mensagem" });
      expect(box).toHaveValue("Oi @Ana Souza");
      await user.type(box, ", tudo bem?{Enter}");
      expect(edit).toHaveBeenCalledWith(channel.id, "1", `Oi <@${ana.id}>, tudo bem?`);
      expect(await screen.findByText("(editado)")).toBeVisible();
      // An edit from elsewhere arrives live.
      live.emit({ type: "message.updated", message: { ...chat("0", "Dela, editada"), author: ana, editedAt: "2026-11-17T10:06:00Z" } });
      expect(screen.getByText("Dela, editada")).toBeVisible();
      // Escape cancels.
      await user.click(within(screen.getByText(/tudo bem/).closest("article")!).getByRole("button", { name: "Editar mensagem" }));
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("textbox", { name: "Editar mensagem" })).not.toBeInTheDocument();
    });

    it("deletes after confirming, and removes messages deleted by others", async () => {
      const user = userEvent.setup();
      vi.spyOn(api, "messages").mockResolvedValue({ messages: [{ ...chat("1", "Dela"), author: ana }, { ...chat("2", "Minha"), author: me }], hasMore: false });
      const remove = vi.spyOn(api, "deleteMessage").mockResolvedValue(undefined);
      const live = realtime();
      render(<TextChannel channel={channel} realtime={live.client} revision={1} self={me} />);
      await user.click(within((await screen.findByText("Minha")).closest("article")!).getByRole("button", { name: "Excluir mensagem" }));
      const dialog = screen.getByRole("dialog", { name: "Excluir mensagem" });
      await user.click(within(dialog).getByRole("button", { name: "Excluir" }));
      expect(remove).toHaveBeenCalledWith(channel.id, "2");
      await waitFor(() => expect(screen.queryByText("Minha")).not.toBeInTheDocument());
      live.emit({ type: "message.deleted", channelId: channel.id, messageId: "1" });
      expect(screen.queryByText("Dela")).not.toBeInTheDocument();
    });

    it("lets who manages messages delete others' messages, and colors names by role", async () => {
      const user = userEvent.setup();
      vi.spyOn(api, "messages").mockResolvedValue({ messages: [{ ...chat("1", "Dela"), author: ana }], hasMore: false });
      const remove = vi.spyOn(api, "deleteMessage").mockResolvedValue(undefined);
      const members = [{ user: me, owner: false, roles: [] }, { user: ana, owner: false, roles: ["vip"] }];
      const roles = [role("mod", "Moderação", 2, 16), role("vip", "VIP", 1, 0, 0xe91e63), everyone()];
      const { unmount } = render(<ServerRolesProvider value={serverRoles(me.id, members, roles)}>
        <TextChannel channel={channel} realtime={realtime().client} revision={1} self={me} /></ServerRolesProvider>);
      const article = (await screen.findByText("Dela")).closest("article")!;
      expect(within(article).getByText("VIP")).toHaveClass("role-badge");
      expect(within(article).getByRole("button", { name: "Ana Souza" }).parentElement).toHaveStyle({ color: "#e91e63" });
      expect(within(article).queryByRole("button", { name: "Excluir mensagem" })).not.toBeInTheDocument();
      unmount();

      members[0].roles = ["mod"];
      render(<ServerRolesProvider value={serverRoles(me.id, members, roles)}>
        <TextChannel channel={channel} realtime={realtime().client} revision={1} self={me} /></ServerRolesProvider>);
      const theirs = (await screen.findByText("Dela")).closest("article")!;
      // Deleting, not editing.
      expect(within(theirs).queryByRole("button", { name: "Editar mensagem" })).not.toBeInTheDocument();
      await user.click(within(theirs).getByRole("button", { name: "Excluir mensagem" }));
      const dialog = screen.getByRole("dialog", { name: "Excluir mensagem" });
      expect(dialog).toHaveTextContent("A mensagem de Ana Souza some para todo mundo");
      await user.click(within(dialog).getByRole("button", { name: "Excluir" }));
      expect(remove).toHaveBeenCalledWith(channel.id, "1");
    });

    it("pins any kind of message from the right-click menu with Fixar mensagens", async () => {
      const user = userEvent.setup();
      const file = { id: "f1", filename: "pauta.pdf", url: "/api/files/f1", size: 2048, contentType: "application/pdf", width: null, height: null };
      vi.spyOn(api, "messages").mockResolvedValue({ messages: [{ ...chat("1", ""), author: ana, attachments: [file] }], hasMore: false });
      const pin = vi.spyOn(api, "pin").mockResolvedValue({ ...chat("1", ""), author: ana, attachments: [file], pinnedAt: "2026-11-30T12:00:00Z" });
      const members = [{ user: me, owner: false, roles: [] as string[] }, { user: ana, owner: false, roles: [] as string[] }];
      const roles = [role("pin", "Fixadores", 1, 128), everyone()];
      const live = realtime();
      const { unmount } = render(<ServerRolesProvider value={serverRoles(me.id, members, roles)}>
        <TextChannel channel={channel} realtime={live.client} revision={1} self={me} /></ServerRolesProvider>);
      // Without the permission, the menu has no pin option.
      fireEvent.contextMenu((await screen.findByText("pauta.pdf")).closest("article")!);
      expect(screen.getByRole("menuitem", { name: "Responder" })).toBeVisible();
      expect(screen.queryByRole("menuitem", { name: "Fixar mensagem" })).not.toBeInTheDocument();
      unmount();

      members[0].roles = ["pin"];
      render(<ServerRolesProvider value={serverRoles(me.id, members, roles)}>
        <TextChannel channel={channel} realtime={live.client} revision={1} self={me} /></ServerRolesProvider>);
      const article = (await screen.findByText("pauta.pdf")).closest("article")!;
      fireEvent.contextMenu(article);
      await user.click(screen.getByRole("menuitem", { name: "Fixar mensagem" }));
      expect(pin).toHaveBeenCalledWith(channel.id, "1", true);
      expect(await within(article).findByText("Fixada")).toBeVisible();
      // Someone unpins it elsewhere: the menu offers to pin again.
      live.emit({ type: "message.updated", message: { ...chat("1", ""), author: ana, attachments: [file] } });
      expect(within(article).queryByText("Fixada")).not.toBeInTheDocument();
      fireEvent.contextMenu(article);
      expect(screen.getByRole("menuitem", { name: "Fixar mensagem" })).toBeVisible();
    });

    it("lets both people of a direct conversation unpin, and shows why pinning failed", async () => {
      const user = userEvent.setup();
      const dm = { id: "dm-1", serverId: null, name: "Ana Souza", type: "dm" as const };
      const pinned = { ...chat("1", "Endereço da festa"), channelId: dm.id, author: ana, pinnedAt: "2026-11-30T12:00:00Z" };
      vi.spyOn(api, "messages").mockResolvedValue({ messages: [pinned], hasMore: false });
      const pin = vi.spyOn(api, "pin").mockRejectedValue(new Error("Sem conexão"));
      render(<TextChannel channel={dm} realtime={realtime().client} revision={1} self={me} peer={ana} />);
      fireEvent.contextMenu((await screen.findByText("Endereço da festa")).closest("article")!);
      await user.click(screen.getByRole("menuitem", { name: "Desafixar mensagem" }));
      expect(pin).toHaveBeenCalledWith(dm.id, "1", false);
      expect(await screen.findByRole("alert")).toHaveTextContent("Sem conexão");
    });

    it("inserts emoji from the composer's picker", async () => {
      const user = userEvent.setup();
      vi.spyOn(api, "messages").mockResolvedValue({ messages: [], hasMore: false });
      render(<TextChannel channel={channel} realtime={realtime().client} revision={1} self={me} />);
      await user.type(screen.getByRole("textbox"), "Bom dia ");
      await user.click(screen.getByRole("button", { name: "Inserir emoji" }));
      await user.type(screen.getByRole("searchbox", { name: "Buscar emoji" }), "sol");
      await user.click(screen.getByRole("button", { name: "☀️" }));
      expect(screen.getAllByRole("textbox")[0]).toHaveValue("Bom dia ☀️");
    });
  });
});

describe("refreshMessages", () => {
  it("applies the newest page and drops what was deleted in its range", () => {
    const current = [chat("1", "Antiga"), chat("5", "Apagada"), chat("6", "Velha"), chat("9", "Nova ao vivo")];
    const page = { messages: [chat("4", "Quatro"), chat("6", "Editada")], hasMore: true };
    expect(refreshMessages(current, page, "8").map(m => `${m.id}:${m.content}`))
      .toEqual(["1:Antiga", "4:Quatro", "6:Editada", "9:Nova ao vivo"]);
    // The whole history fits in the page: anything missing was deleted.
    expect(refreshMessages(current, { messages: [chat("6", "Editada")], hasMore: false }, "9").map(m => m.id)).toEqual(["6"]);
  });
});
