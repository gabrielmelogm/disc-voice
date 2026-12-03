import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Channel, Server, User } from "@noxxie/shared";
import { api, ApiError } from "@/lib/api";
import type { CommandContext } from "./commands";
import { SearchDialog, snippet } from "./SearchDialog";
import { matchScore, parseQuery, PART_MAX, rankByName } from "./spotlight";

const bia: User = { id: "u2", email: "", name: "Bia", pronouns: "ela/dela", bio: "", banner: "brand" };
const caio: User = { id: "u3", email: "", name: "Caio", pronouns: "", bio: "", banner: "brand" };
const servers: Server[] = [
  { id: "s1", name: "Noxxie Dev", ownerId: "u1" },
  { id: "s2", name: "Clube do Livro", ownerId: "u2" },
  { id: "s3", name: "Jogos", ownerId: "u2" },
];
const channels: Channel[] = [
  { id: "c1", serverId: "s1", name: "geral", type: "text" },
  { id: "v1", serverId: "s1", name: "Sala", type: "voice" },
];
const remote: Record<string, Channel[]> = {
  s2: [{ id: "c2", serverId: "s2", name: "geral", type: "text" }, { id: "c3", serverId: "s2", name: "resenhas", type: "text" }],
  s3: [{ id: "c4", serverId: "s3", name: "geral", type: "text" }],
};

function context(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    server: servers[0], servers, canInvite: true, canServerSettings: true, inCall: false, muted: false, deafened: false,
    people: [bia, caio],
    copyInvite: vi.fn(async () => {}), openSettings: vi.fn(), openServerSettings: vi.fn(), messagePerson: vi.fn(async () => {}),
    toggleMute: vi.fn(), toggleDeafen: vi.fn(), leaveCall: vi.fn(), setStatus: vi.fn(),
    ...overrides,
  };
}

function open(props: Partial<Parameters<typeof SearchDialog>[0]> = {}) {
  const handlers = { onClose: vi.fn(), onPick: vi.fn() };
  const loadChannels = vi.fn(async (id: string) => remote[id] ?? []);
  const commands = props.commands ?? context();
  render(<SearchDialog servers={servers} serverId="s1" channels={channels} contacts={[bia]} loadChannels={loadChannels} commands={commands} {...handlers} {...props} />);
  return { ...handlers, loadChannels, commands, input: screen.getByRole("combobox"), user: userEvent.setup() };
}

const optionNames = () => screen.queryAllByRole("option").map(o => o.getAttribute("aria-label"));

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute("open", ""); },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute("open"); },
  });
  vi.spyOn(api, "search").mockResolvedValue({ channels: [], people: [], messages: [], nextCursor: null });
});
afterEach(() => vi.restoreAllMocks());

describe("parsing", () => {
  it("tells commands, channel shortcuts and searches apart", () => {
    expect(parseQuery("  ")).toEqual({ mode: "empty" });
    expect(parseQuery("/Invite  Clube do Livro ")).toEqual({ mode: "command", name: "invite", arg: "Clube do Livro", hasArg: true });
    expect(parseQuery("/dm")).toEqual({ mode: "command", name: "dm", arg: "", hasArg: false });
    expect(parseQuery("nox#ger")).toEqual({ mode: "channel", server: "nox", channel: "ger" });
    expect(parseQuery("#ger")).toEqual({ mode: "channel", server: null, channel: "ger" });
    expect(parseQuery("nox#")).toEqual({ mode: "channel", server: "nox", channel: "" });
    expect(parseQuery("bom dia")).toEqual({ mode: "search", text: "bom dia" });
    // A slash in the middle is just text.
    expect(parseQuery("e/ou")).toEqual({ mode: "search", text: "e/ou" });
  });

  it("limits each part of the shortcut", () => {
    const parsed = parseQuery(`${"a".repeat(80)}#${"b".repeat(80)}`);
    expect(parsed).toEqual({ mode: "channel", server: "a".repeat(PART_MAX), channel: "b".repeat(PART_MAX) });
  });

  it("ranks exact matches, then prefixes, then the rest, ignoring case and accents", () => {
    expect(matchScore("Ação", "acao")).toBe(3);
    expect(matchScore("geral", "ger")).toBe(2);
    expect(matchScore("off-geral", "ger")).toBe(1);
    expect(matchScore("voz", "ger")).toBe(0);
    expect(rankByName(["off-geral", "geral-2", "geral"], "geral", s => s)).toEqual(["geral", "geral-2", "off-geral"]);
  });
});

describe("destinations", () => {
  it("lists people with a conversation first, then servers, channels and messages", async () => {
    vi.mocked(api.search).mockResolvedValue({
      channels: [{ id: "c3", serverId: "s2", serverName: "Clube do Livro", name: "resenhas", type: "text" }],
      people: [caio, bia],
      messages: [],
      nextCursor: null,
    });
    const { input, user } = open();
    await user.type(input, "i");
    await screen.findByRole("option", { name: "Canal resenhas em Clube do Livro" });
    // Bia has a conversation: she comes before Caio even though the API listed him first.
    expect(optionNames()).toEqual(["Conversar com Bia", "Conversar com Caio", "Servidor Noxxie Dev", "Servidor Clube do Livro", "Canal resenhas em Clube do Livro"]);
    expect(screen.getByRole("option", { name: "Conversar com Bia" })).toHaveAttribute("aria-selected", "true");
  });

  it("glides the highlight to the chosen result, by keys or pointer", async () => {
    vi.mocked(api.search).mockResolvedValue({ channels: [], people: [caio, bia], messages: [], nextCursor: null });
    // jsdom lays nothing out: each result 50 px below the last.
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "option" ? Number(this.id.replace("search-result-", "")) * 50 : 0;
    });
    const { input, user } = open();
    await user.type(input, "i");
    await screen.findByRole("option", { name: "Conversar com Caio" });
    const pill = document.querySelector<HTMLElement>(".glide-menu__pill")!;
    // On the first result at once, without gliding from nowhere.
    expect(pill.style.transform).toBe("translate(0px, 0px)");
    expect(pill.style.opacity).toBe("1");
    expect(pill.style.transitionDuration).not.toBe("");
    await user.keyboard("{ArrowDown}");
    expect(pill.style.transform).toBe("translate(0px, 50px)");
    expect(pill.style.transitionDuration).toBe("");
    fireEvent.mouseMove(screen.getByRole("option", { name: "Conversar com Bia" }));
    expect(pill.style.transform).toBe("translate(0px, 0px)");
    // No results, no highlight.
    vi.mocked(api.search).mockResolvedValue({ channels: [], people: [], messages: [], nextCursor: null });
    await user.type(input, "zzz");
    await screen.findByText(/Nada encontrado/);
    expect(pill.style.opacity).toBe("0");
  });

  it("opens the conversation with Enter and the profile with Shift+Enter", async () => {
    const first = open();
    await first.user.type(first.input, "bia{Enter}");
    expect(first.onPick).toHaveBeenCalledWith({ kind: "person", user: bia });
    first.onPick.mockClear();
    await first.user.type(first.input, "{Shift>}{Enter}{/Shift}");
    expect(first.onPick).toHaveBeenCalledWith({ kind: "profile", user: bia });
  });

  it("opens a server, without searching the API for it by name only", async () => {
    const { input, user, onPick, onClose } = open();
    await user.type(input, "jogos");
    await user.click(screen.getByRole("option", { name: "Servidor Jogos" }));
    expect(onPick).toHaveBeenCalledWith({ kind: "server", server: servers[2] });
    expect(onClose).toHaveBeenCalled();
  });

  it("moves with the arrows and wraps around", async () => {
    const { input, user, onPick } = open({ contacts: [bia, caio] });
    await user.type(input, "i");
    await user.keyboard("{ArrowUp}{Enter}");
    // "i": Bia, Caio, then the servers with an "i" (Noxxie Dev, Clube do Livro); up from the first is the last.
    expect(onPick).toHaveBeenCalledWith({ kind: "server", server: servers[1] });
  });
});

describe("servidor#canal", () => {
  it("finds the channel in the matching servers, without calling /search", async () => {
    const { input, user, onPick, loadChannels } = open();
    await user.type(input, "clube#ger");
    await screen.findByRole("option", { name: "Canal geral em Clube do Livro" });
    expect(optionNames()).toEqual(["Canal geral em Clube do Livro"]);
    expect(loadChannels).toHaveBeenCalledTimes(1);
    expect(loadChannels).toHaveBeenCalledWith("s2", expect.anything());
    await user.keyboard("{Enter}");
    expect(onPick).toHaveBeenCalledWith({ kind: "channel", channel: { id: "c2", serverId: "s2", serverName: "Clube do Livro", name: "geral", type: "text" } });
    expect(api.search).not.toHaveBeenCalled();
  });

  it("lists every channel of a server, and #canal looks only in the open one", async () => {
    const { input, user, loadChannels } = open();
    await user.type(input, "noxxie#");
    expect(optionNames()).toEqual(["Canal geral em Noxxie Dev", "Sala Sala em Noxxie Dev"]);
    // The open server's channels are already loaded.
    expect(loadChannels).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, "#ger");
    expect(optionNames()).toEqual(["Canal geral em Noxxie Dev"]);
    expect(api.search).not.toHaveBeenCalled();
  });

  it("explains when nothing matches", async () => {
    const { input, user } = open({ serverId: null, channels: [] });
    await user.type(input, "#ger");
    expect(screen.getByRole("status")).toHaveTextContent("Abra um servidor");
    await user.clear(input);
    await user.type(input, "xyz#");
    expect(screen.getByRole("status")).toHaveTextContent("Nenhum servidor encontrado para “xyz”.");
  });

  it("shows the tip while empty", () => {
    open();
    expect(screen.getByText(/para ir direto a um canal/)).toBeVisible();
  });
});

describe("commands", () => {
  it("lists the commands with / and filters them as the name is typed", async () => {
    const { input, user } = open();
    await user.type(input, "/");
    expect(optionNames().length).toBeGreaterThan(5);
    expect(screen.getByRole("option", { name: /^\/sair: Você não está em uma chamada/ })).toHaveAttribute("aria-disabled", "true");
    await user.type(input, "inv");
    expect(optionNames()).toEqual(["/invite [servidor]: Copia o link de convite do servidor aberto ou do servidor informado."]);
    expect(api.search).not.toHaveBeenCalled();
  });

  it("copies the open server's invite with /invite", async () => {
    const { input, user, commands, onClose } = open();
    await user.type(input, "/invite{Enter}");
    expect(commands.copyInvite).toHaveBeenCalledWith("s1");
    expect(await screen.findByRole("status")).toHaveTextContent("Convite copiado");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("copies another server's invite, completing its name with Tab", async () => {
    const { input, user, commands } = open();
    await user.type(input, "/inv{Tab}");
    expect(input).toHaveValue("/invite ");
    await user.type(input, "clu{Tab}");
    expect(input).toHaveValue("/invite Clube do Livro");
    await user.keyboard("{Enter}");
    expect(commands.copyInvite).toHaveBeenCalledWith("s2");
  });

  it("does not run a command without permission or outside its context, and says why", async () => {
    const { input, user, commands } = open({ commands: context({ canInvite: false }) });
    await user.type(input, "/invite{Enter}");
    expect(commands.copyInvite).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Você não tem a permissão “Criar convite” neste servidor.");

    await user.clear(input);
    await user.type(input, "/sair{Enter}");
    expect(commands.leaveCall).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Você não está em uma chamada.");
  });

  it("shows the API's error inside the spotlight", async () => {
    const ctx = context({ copyInvite: vi.fn(async () => { throw new ApiError("Você não tem permissão para convidar pessoas.", 403); }) });
    const { input, user } = open({ commands: ctx });
    await user.type(input, "/invite jogos");
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("Você não tem permissão para convidar pessoas.");
  });

  it("opens a conversation with /dm, asking for the person first", async () => {
    const { input, user, commands, onClose } = open();
    await user.type(input, "/dm{Enter}");
    expect(input).toHaveValue("/dm ");
    await user.type(input, "cai{Enter}");
    await waitFor(() => expect(commands.messagePerson).toHaveBeenCalledWith(caio));
    expect(onClose).toHaveBeenCalled();
  });

  it("toggles the call controls and the status", async () => {
    const ctx = context({ inCall: true });
    const { input, user } = open({ commands: ctx });
    await user.type(input, "/mute{Enter}");
    expect(ctx.toggleMute).toHaveBeenCalled();
    await user.clear(input);
    await user.type(input, "/status aus{Enter}");
    expect(ctx.setStatus).toHaveBeenCalledWith("idle");
  });

  it("lists every command with /ajuda and explains unknown ones", async () => {
    const { input, user } = open();
    await user.type(input, "/ajuda{Enter}");
    expect(input).toHaveValue("/");
    await user.type(input, "nada ");
    expect(screen.getByRole("status")).toHaveTextContent("O comando /nada não existe.");
  });
});

describe("snippet", () => {
  const filler = (n: number) => Array.from({ length: n }, (_, i) => `palavra${i}`).join(" ");

  it("keeps short messages whole", () => {
    expect(snippet("o jogo travou", "travou")).toBe("o jogo travou");
  });

  it("shows the part of a long message around the word found, from the start of a word", () => {
    const text = `${filler(100)} o jogo travou de novo ${filler(100)}`;
    const part = snippet(text, "travou");
    expect(part.length).toBeLessThanOrEqual(242);
    expect(part).toMatch(/^…palavra\d+ /);
    expect(part).toContain("o jogo travou de novo");
    expect(part.endsWith("…")).toBe(true);
  });

  it("starts at the beginning when the word is near it, and ignores case", () => {
    expect(snippet(`Travou logo no início ${filler(200)}`, "travou").startsWith("Travou logo")).toBe(true);
  });

  it("does not cut an emoji in half", () => {
    expect(snippet("🎮".repeat(300), "nada", 241)).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });
});
