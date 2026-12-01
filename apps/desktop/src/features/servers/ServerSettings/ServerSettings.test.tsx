import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Server, ServerMember } from "@noxxie/shared";
import { api } from "@/lib/api";
import * as files from "@/lib/files";
import { expiresIn, usesLabel } from "@/lib/invites";
import { ServerSettings, settingsPages } from "./ServerSettings";
import { ServerRolesProvider } from "@/features/servers/ServerRoles";
import { everyone, role, serverRoles } from "@/test/serverRoles";

vi.mock("@/lib/files", async original => ({ ...await original<typeof import("@/lib/files")>(), uploadFile: vi.fn() }));

const person = (id: string, name: string) => ({ id, email: `${id}@example.com`, name });
const member = (user: ReturnType<typeof person>, roles: string[], owner = false): ServerMember =>
  ({ user, owner, roles, status: "online", joinedAt: "2026-11-01T00:00:00Z" });
const ana = person("ana", "Ana Lima");
const bia = person("bia", "Bia Souza");
const members = [member(ana, [], true), member(bia, ["mod"])];
// Moderação only bans: it sees the settings, but not the overview.
const roles = [role("mod", "Moderação", 1, 64), everyone()];
const server = (icon: string | null = null): Server => ({ id: "server", name: "Estúdio", ownerId: "ana", icon, description: "" });

function open(self: string, value: Server = server()) {
  return render(<ServerRolesProvider value={serverRoles(self, members, roles)}>
    <ServerSettings server={value} members={members} onClose={vi.fn()} />
  </ServerRolesProvider>);
}

const image = () => new File(["png"], "logo.png", { type: "image/png" });

beforeEach(() => {
  vi.restoreAllMocks();
  vi.mocked(files.uploadFile).mockReset();
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute("open", ""); },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute("open"); },
  });
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn(() => "blob:icon") });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
});

describe("server icon", () => {
  it("keeps the header outside the scrollable settings panel", () => {
    open("ana");
    const dialog = screen.getByRole("dialog", { name: "Configurações de Estúdio" });
    const panel = screen.getByRole("tabpanel", { name: "Visão geral" });
    expect(dialog.querySelector(".dialog-heading")?.parentElement).toBe(dialog);
    expect(panel).not.toContainElement(screen.getByRole("heading", { name: "Configurações de Estúdio" }));
    expect(panel).toHaveClass("settings-content");
    const body = screen.getByLabelText("Nome do servidor").closest(".settings-body");
    expect(body?.parentElement).toBe(panel);
  });

  it("uploads the picked image and saves it as the icon", async () => {
    const user = userEvent.setup();
    vi.mocked(files.uploadFile).mockImplementation(async (_file, progress) => {
      progress?.(1);
      return { id: "f1", name: "logo.png", url: "/api/files/f1/logo.png", size: 3, contentType: "image/png", width: 16, height: 16, createdAt: "2026-11-27T10:00:00Z" };
    });
    const update = vi.spyOn(api, "updateServer").mockResolvedValue(server("/api/files/f1/logo.png"));
    open("ana");
    await user.upload(screen.getByLabelText("Arquivo do ícone"), image());
    expect(files.uploadFile).toHaveBeenCalledWith(expect.objectContaining({ name: "logo.png" }), expect.any(Function), expect.any(AbortSignal));
    const save = screen.getByRole("button", { name: "Salvar alterações" });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(update).toHaveBeenCalledWith("server", { name: "Estúdio", description: "", icon: "f1" }));
    expect(await screen.findByText("Alterações salvas.")).toBeVisible();
  });

  it("removes the current icon", async () => {
    const user = userEvent.setup();
    const update = vi.spyOn(api, "updateServer").mockResolvedValue(server());
    open("ana", server("https://cdn.discordapp.com/icons/1/a.png"));
    await user.click(screen.getByRole("button", { name: "Remover ícone" }));
    expect(screen.queryByRole("button", { name: "Remover ícone" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Salvar alterações" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith("server", { name: "Estúdio", description: "", icon: null }));
  });

  it("refuses files that aren't images before uploading", async () => {
    const user = userEvent.setup({ applyAccept: false });
    open("ana");
    await user.upload(screen.getByLabelText("Arquivo do ícone"), new File(["oi"], "notas.txt", { type: "text/plain" }));
    expect(screen.getByRole("alert")).toHaveTextContent("O ícone deve ser uma imagem");
    expect(files.uploadFile).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Salvar alterações" })).toBeDisabled();
  });

  it("is not shown to who can't manage the server", () => {
    vi.spyOn(api, "bans").mockResolvedValue([]);
    vi.spyOn(api, "invites").mockResolvedValue([]);
    open("bia");
    expect(screen.queryByLabelText("Arquivo do ícone")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Excluir servidor" })).not.toBeInTheDocument();
  });
});

describe("invites", () => {
  const day = 24 * 60 * 60 * 1000;
  const invite = (code: string, author: ReturnType<typeof person>, daysLeft: number | null, maxUses: number | null = null, uses = 0) => ({
    code, url: `https://app.noxxie.io/?invite=${code}`, createdAt: "2026-11-30T10:00:00Z",
    expiresAt: daysLeft === null ? null : new Date(Date.now() + daysLeft * day + 60 * 60 * 1000).toISOString(), maxUses, uses, author,
  });

  it("counts uses", () => {
    expect(usesLabel(0, null)).toBe("0 usos");
    expect(usesLabel(1, null)).toBe("1 uso");
    expect(usesLabel(3, 10)).toBe("3 de 10 usos");
    expect(usesLabel(0, 1)).toBe("0 de 1 uso");
  });

  it("tells how long until an invite expires", () => {
    const now = Date.parse("2026-11-30T10:00:00Z");
    expect(expiresIn("2026-12-30T10:00:00Z", now)).toBe("expira em 30 dias");
    expect(expiresIn("2026-11-30T15:30:00Z", now)).toBe("expira em 5 horas");
    expect(expiresIn("2026-11-30T10:00:30Z", now)).toBe("expira em 1 minuto");
    expect(expiresIn("2026-11-30T09:00:00Z", now)).toBe("expirado");
    expect(expiresIn(null, now)).toBe("nunca expira");
  });

  it("is a page for whoever can create invites", () => {
    expect(settingsPages({ owner: false, permissions: 8, top: 0 })).toEqual(["invites"]);
    expect(settingsPages({ owner: false, permissions: 0, top: 0 })).toEqual([]);
  });

  it("lists, copies, creates and revokes invites", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    vi.spyOn(api, "invites").mockResolvedValue([invite("aaa", bia, 12, 10, 3)]);
    const create = vi.spyOn(api, "createInvite").mockResolvedValue(invite("bbb", ana, null));
    const revoke = vi.spyOn(api, "revokeInvite").mockResolvedValue();
    open("ana");
    await user.click(screen.getByRole("tab", { name: "Convites" }));
    const list = await screen.findByRole("list", { name: "Convites ativos" });
    expect(within(list).getByRole("listitem")).toHaveTextContent("Bia Souzaexpira em 12 dias · 3 de 10 usos");
    expect(list).not.toHaveTextContent("aaa");

    await user.click(screen.getByRole("button", { name: "Copiar link do convite de Bia Souza" }));
    expect(writeText).toHaveBeenCalledWith("https://app.noxxie.io/?invite=aaa");
    expect(screen.getByRole("button", { name: "Link copiado" })).toBeVisible();

    expect(screen.getByLabelText("Validade do novo convite")).toHaveValue("30d");
    expect(screen.getByLabelText("Limite de usos do novo convite")).toHaveValue("");
    await user.selectOptions(screen.getByLabelText("Validade do novo convite"), "never");
    await user.click(screen.getByRole("button", { name: "Criar convite" }));
    expect(create).toHaveBeenCalledWith("server", { expiresIn: "never", maxUses: null });
    expect(await screen.findByText("nunca expira · 0 usos")).toBeVisible();
    expect(screen.getByText("Ana Lima")).toBeVisible();

    await user.click(screen.getAllByRole("button", { name: "Revogar" })[1]);
    expect(revoke).toHaveBeenCalledWith("server", "aaa");
    await waitFor(() => expect(screen.queryByText("Bia Souza")).not.toBeInTheDocument());
    expect(screen.getByText("Ana Lima")).toBeVisible();
  });

  it("shows members only their own invites", async () => {
    vi.spyOn(api, "bans").mockResolvedValue([]);
    vi.spyOn(api, "invites").mockResolvedValue([invite("ccc", bia, 3)]);
    open("bia");
    expect(screen.getByRole("tab", { name: "Convites" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText("Os convites que você criou e que ainda funcionam.", { exact: false })).toBeVisible();
    expect(screen.getByRole("list", { name: "Convites ativos" })).toHaveTextContent("Bia Souzaexpira em 3 dias · 0 usos");
  });
});
