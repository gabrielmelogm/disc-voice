import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Channel, Server, ServerMember } from "@noxxie/shared";
import { api, ApiError } from "@/lib/api";
import type { Voice, VoiceState } from "@/lib/voice";
import { ServerRolesProvider } from "@/features/servers/ServerRoles";
import { everyone, role, serverRoles } from "@/test/serverRoles";
import { LeaveServerDialog } from "./LeaveServerDialog";

const person = (id: string, name: string) => ({ id, email: `${id}@example.com`, name });
const member = (user: ReturnType<typeof person>, roles: string[], owner = false): ServerMember =>
  ({ user, owner, roles, status: "online", joinedAt: "2026-11-01T00:00:00Z" });
const ana = person("ana", "Ana Souza");
const levi = person("levi", "Levi");
const bruno = person("bruno", "Bruno Lima");
const roles = [role("mod", "Moderador", 2), everyone()];
const members = [member(ana, ["mod"], true), member(levi, ["mod"]), member(bruno, [])];
const server: Server = { id: "server", name: "Estúdio Norte", ownerId: "ana", icon: null, description: "", memberCount: 48 };
const room: Channel = { id: "room", serverId: "server", name: "Sala de reunião", type: "voice" } as Channel;
const idle = { channel: null, status: "idle" } as unknown as VoiceState;
const inRoom = { channel: room, status: "connected" } as unknown as VoiceState;

function open(self: ReturnType<typeof person>, options: { voiceState?: VoiceState; list?: ServerMember[] } = {}) {
  const list = options.list ?? members;
  const voice = { hangUp: vi.fn() } as unknown as Voice;
  const onLeft = vi.fn();
  render(<ServerRolesProvider value={serverRoles(self.id, list, roles)}>
    <LeaveServerDialog server={server} self={self} members={list} voice={voice} voiceState={options.voiceState ?? idle} onClose={vi.fn()} onLeft={onLeft} />
  </ServerRolesProvider>);
  return { voice, onLeft };
}

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute("open", ""); },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute("open"); },
  });
});

describe("leaving a server", () => {
  it("tells a member what they lose and leaves with a notice", async () => {
    const user = userEvent.setup();
    const leave = vi.spyOn(api, "leaveServer").mockResolvedValue(undefined);
    const { onLeft } = open(levi);
    expect(screen.getByRole("dialog", { name: "Sair de Estúdio Norte?" })).toBeInTheDocument();
    expect(screen.getByText("48 membros")).toBeInTheDocument();
    expect(screen.getByText("Você perde acesso aos canais e às mensagens.")).toBeInTheDocument();
    expect(screen.getByText("Seu cargo de Moderador é removido.")).toBeInTheDocument();
    expect(screen.getByText("Para voltar, vai precisar de um novo convite.")).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sair do servidor" }));
    expect(leave).toHaveBeenCalledWith("server", { newOwnerId: undefined, silent: false });
    expect(onLeft).toHaveBeenCalled();
  });

  it("leaves without the notice when asked", async () => {
    const user = userEvent.setup();
    const leave = vi.spyOn(api, "leaveServer").mockResolvedValue(undefined);
    open(bruno);
    expect(screen.queryByText(/Seu cargo de/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "Sair sem avisar no canal geral" }));
    await user.click(screen.getByRole("button", { name: "Sair do servidor" }));
    expect(leave).toHaveBeenCalledWith("server", { newOwnerId: undefined, silent: true });
  });

  it("warns about the call there and ends it on leaving", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "leaveServer").mockResolvedValue(undefined);
    const { voice } = open(levi, { voiceState: inRoom });
    expect(screen.getByRole("note")).toHaveTextContent("Você está em Sala de reunião neste servidor. Ao sair, a chamada também é encerrada para você.");
    await user.click(screen.getByRole("button", { name: "Sair e encerrar chamada" }));
    expect(voice.hangUp).toHaveBeenCalled();
  });

  it("makes the owner pick the new owner first", async () => {
    const user = userEvent.setup();
    const leave = vi.spyOn(api, "leaveServer").mockResolvedValue(undefined);
    open(ana);
    expect(screen.getByText("Você deixa de ser dono e perde o cargo de Moderador.")).toBeInTheDocument();
    expect(screen.getByText("Os canais e as mensagens continuam no servidor.")).toBeInTheDocument();
    const options = screen.getAllByRole("radio");
    // Highest role first; the owner isn't listed.
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveAccessibleName(/Levi/);
    expect(options[1]).toHaveAccessibleName(/Bruno Lima/);
    const confirm = screen.getByRole("button", { name: "Passar posse e sair" });
    expect(confirm).toBeDisabled();
    await user.click(screen.getByRole("radio", { name: /Bruno Lima/ }));
    await user.click(confirm);
    expect(leave).toHaveBeenCalledWith("server", { newOwnerId: "bruno", silent: false });
  });

  it("keeps an owner alone in the server from leaving", () => {
    open(ana, { list: [member(ana, [], true)] });
    expect(screen.getByText(/Você é a única pessoa do servidor/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Passar posse e sair" })).toBeDisabled();
  });

  it("shows why leaving failed", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "leaveServer").mockRejectedValue(new ApiError("Essa pessoa não faz parte do servidor.", 400));
    const { onLeft } = open(levi);
    await user.click(screen.getByRole("button", { name: "Sair do servidor" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Essa pessoa não faz parte do servidor."));
    expect(onLeft).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Sair do servidor" })).toBeEnabled();
  });
});
