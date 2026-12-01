import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiscordStatus, RealtimeEvent } from "@noxxie/shared";
import { api } from "@/lib/api";
import type { Realtime } from "@/lib/realtime";
import { ServerDialog } from "./ServerDialog";

function realtime() {
  const listeners = new Set<(event: RealtimeEvent) => void>();
  return {
    client: { onEvent: (fn: (event: RealtimeEvent) => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; } } as unknown as Realtime,
    emit: (event: RealtimeEvent) => act(() => listeners.forEach(listener => listener(event))),
  };
}

const account = { id: "31", username: "bia", displayName: "Bia", avatar: null, shareActivity: true, presenceSeen: false, canListGuilds: true };
const status = (linked: boolean): DiscordStatus => ({ enabled: true, presence: true, account: linked ? account : null, clientId: null });
const server = { id: "server-8", name: "Outro Servidor", ownerId: "user-1", icon: null };

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute("open", ""); },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute("open"); },
  });
});
afterEach(() => vi.restoreAllMocks());

function open(live = realtime()) {
  const onServer = vi.fn();
  render(<ServerDialog mode={{ kind: "create" }} realtime={live.client} onClose={() => {}} onServer={onServer} onChannel={() => {}} />);
  return { onServer, live };
}

describe("creating a server", () => {
  it("imports a Discord server whose bot is added in the browser", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "discord").mockResolvedValue(status(true));
    vi.spyOn(api, "discordGuilds").mockResolvedValue([
      { id: "700", name: "Comunidade", icon: null, botInstalled: true, importedServerId: "server-7" },
      { id: "800", name: "Outro Servidor", icon: null, botInstalled: false, importedServerId: null },
    ]);
    const start = vi.spyOn(api, "importDiscordGuild").mockResolvedValue({
      server: { code: "c", url: "u", expiresAt: "2026-12-30T10:00:00Z", maxUses: null, uses: 0, server }, installUrl: "https://discord.com/oauth2/authorize?guild_id=800", channels: 0, warning: null,
    });
    const popup = vi.spyOn(window, "open").mockReturnValue(null);
    const { onServer, live } = open();
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /Importar do Discord/ }));
    const list = await within(dialog).findByRole("list", { name: "Seus servidores do Discord" });
    // Already imported servers are not offered again.
    expect(within(list).getByText("Já importado")).toBeVisible();
    await user.click(within(list).getByRole("button", { name: "Importar Outro Servidor" }));
    expect(start).toHaveBeenCalledWith("800");
    expect(onServer).toHaveBeenCalledWith(server);
    expect(popup).toHaveBeenCalledWith("https://discord.com/oauth2/authorize?guild_id=800", "_blank", "noopener,noreferrer");
    expect(within(list).getByText(/Adicione o bot no navegador/)).toBeVisible();
    // The API announces the channels once the bot is in.
    live.emit({ type: "discord.updated", serverId: server.id });
    expect(await within(list).findByText("Importado com os canais do Discord.")).toBeVisible();
  });

  it("asks to connect Discord before listing its servers", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "discord").mockResolvedValue(status(false));
    vi.spyOn(api, "linkDiscord").mockResolvedValue({ url: "https://discord.com/oauth2/authorize?scope=identify+guilds" });
    vi.spyOn(window, "open").mockReturnValue(null);
    open();
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /Importar do Discord/ }));
    await user.click(await within(dialog).findByRole("button", { name: "Conectar conta do Discord" }));
    expect(await within(dialog).findByText(/Conclua a autorização no navegador/)).toBeVisible();
    // Or go back and just give it a name.
    await user.click(within(dialog).getByRole("button", { name: "Voltar" }));
    await user.click(within(dialog).getByRole("button", { name: /Criar do zero/ }));
    expect(within(dialog).getByLabelText("Nome do servidor")).toBeVisible();
  });
});

describe("editing a channel", () => {
  it("renames the channel and hands back the API's version", async () => {
    const user = userEvent.setup();
    const channel = { id: "channel-1", serverId: server.id, name: "geral", type: "text" as const };
    const rename = vi.spyOn(api, "renameChannel").mockResolvedValue({ ...channel, name: "conversa" });
    const onChannel = vi.fn();
    const onClose = vi.fn();
    render(<ServerDialog mode={{ kind: "edit-channel", server, channel }} onClose={onClose} onServer={() => {}} onChannel={onChannel} />);
    const field = screen.getByLabelText("Nome do canal");
    expect(field).toHaveValue("geral");
    await user.clear(field);
    await user.type(field, "conversa");
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    expect(rename).toHaveBeenCalledWith("channel-1", "conversa");
    expect(onChannel).toHaveBeenCalledWith({ ...channel, name: "conversa" });
    expect(onClose).toHaveBeenCalled();
  });
});

describe("inviting friends", () => {
  it("filters friends, excludes members, and sends the server link by DM", async () => {
    const user = userEvent.setup();
    const first = { id: "friend-1", name: "Ana", email: "ana@example.com" };
    const other = { id: "friend-2", name: "Bruno", email: "bruno@example.com" };
    const member = { id: "member-1", name: "Ana Maria", email: "maria@example.com" };
    const link = "https://noxxie.io/?invite=123e4567-e89b-12d3-a456-426614174000";
    const getInvite = vi.spyOn(api, "invite").mockResolvedValue({ code: "123e4567-e89b-12d3-a456-426614174000", url: link, expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(), maxUses: null, uses: 0, server });
    const onInviteFriend = vi.fn().mockResolvedValue(undefined);
    render(<ServerDialog mode={{ kind: "invite", server }} friends={[first, other, member].map(person => ({ user: person, status: "online" as const, since: "2026-11-30T00:00:00Z" }))}
      memberIds={[member.id]} onInviteFriend={onInviteFriend} onClose={() => {}} onServer={() => {}} onChannel={() => {}} />);
    await user.type(screen.getByLabelText("Buscar amigos"), "ana");
    expect(screen.getByText("Ana")).toBeVisible();
    expect(screen.queryByText("Ana Maria")).not.toBeInTheDocument();
    expect(screen.queryByText("Bruno")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Convidar" }));
    await waitFor(() => expect(onInviteFriend).toHaveBeenCalledWith(first, link));
    expect(getInvite).toHaveBeenCalledWith(server.id);
    expect(screen.getByRole("button", { name: "Enviado" })).toBeDisabled();
  });

  it("creates a link with the chosen validity", async () => {
    const user = userEvent.setup();
    const link = "https://noxxie.io/?invite=abc";
    const create = vi.spyOn(api, "createInvite").mockResolvedValue({ code: "abc", url: link, createdAt: "2026-11-30T10:00:00Z", expiresAt: null, maxUses: 5, uses: 0, author: null });
    render(<ServerDialog mode={{ kind: "invite", server }} friends={[]} memberIds={[]} onClose={() => {}} onServer={() => {}} onChannel={() => {}} />);
    expect(screen.getByLabelText("Expira em")).toHaveValue("30d");
    expect(screen.getByLabelText("Limite de usos")).toHaveValue("");
    await user.selectOptions(screen.getByLabelText("Expira em"), "7d");
    await user.selectOptions(screen.getByLabelText("Limite de usos"), "5 usos");
    await user.click(screen.getByRole("button", { name: "Criar link de convite" }));
    expect(create).toHaveBeenCalledWith(server.id, { expiresIn: "7d", maxUses: 5 });
    expect(await screen.findByLabelText("Seu link de convite")).toHaveValue(link);
    expect(screen.getByText(/O link nunca expira e vale para 5 pessoas\./)).toBeVisible();
  });
});
