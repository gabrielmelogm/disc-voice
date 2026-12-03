import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { sessionToken } from "@/lib/api";
import { CHANGELOG } from "@/lib/changelog";
import { setAnimations } from "@/lib/motion";
import { removeTheme, setAppearance, THEME_EXAMPLE, THEME_TOKENS, themeById } from "@/lib/theme";

const tauri = vi.hoisted(() => ({ isTauri: vi.fn(() => false), invoke: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined) }));
vi.mock("@tauri-apps/api/core", async original => ({ ...await original<object>(), isTauri: tauri.isTauri, invoke: tauri.invoke }));

const account = { id: "user-1", email: "amigo@example.com", name: "Amigo", pronouns: "", bio: "", banner: "brand" };
const friend = { id: "user-2", email: "bia@example.com", name: "Bia", pronouns: "ela/dela", bio: "Toco violão.", banner: "green" };
const servers = [{ id: "server-1", name: "Amigos", ownerId: account.id }, { id: "server-2", name: "Clube", ownerId: friend.id }];
const channels = {
  "server-1": [{ id: "channel-1", serverId: "server-1", name: "geral", type: "text" }],
  "server-2": [{ id: "channel-2", serverId: "server-2", name: "livros", type: "text" }, { id: "voice-2", serverId: "server-2", name: "leitura", type: "voice" }],
};
type Handler = (path: string, init?: RequestInit) => { status?: number; body?: unknown } | undefined;

function mockApi(handler: Handler) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = String(input);
    const result = handler(path, init) ?? (
      path.endsWith("/me") ? { body: account }
      : path.endsWith("/servers") ? { body: servers }
      : path.match(/servers\/(server-\d)\/channels$/) ? { body: channels[path.match(/servers\/(server-\d)/)![1] as keyof typeof channels] }
      : path.includes("/messages?") ? { body: { messages: [], hasMore: false } }
      : undefined);
    if (!result) throw new Error(`Unexpected request: ${init?.method || "GET"} ${path}`);
    return new Response(result.status === 204 ? null : JSON.stringify(result.body), {
      status: result.status || 200, headers: { "Content-Type": "application/json" },
    });
  });
}

beforeEach(() => {
  vi.stubGlobal("WebSocket", class { static OPEN = 1; readyState = 0; close() {} send() {} });
  sessionStorage.clear();
  // Theme state lives in the module: reset it, then the stored copy.
  for (const stored of JSON.parse(localStorage.getItem("noxxie.themes") || "[]") as { id: string }[]) {
    if (themeById(`theme:${stored.id}`)) removeTheme(stored.id);
  }
  setAppearance("system");
  setAnimations(true);
  localStorage.clear();
  document.documentElement.removeAttribute("style");
  sessionToken.set("session-token");
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute("open", ""); },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute("open"); },
  });
});

const settings = () => screen.getByRole("dialog", { name: "Configurações" });

async function openSettings(page: string) {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Sua conta e configurações" }));
  await user.click(screen.getByRole("menuitem", { name: "Configurações" }));
  await user.click(await screen.findByRole("button", { name: page }, { timeout: 5_000 }));
  return user;
}

// The dialogs load on demand: transform them up front, or the first open can outlast `findBy` under load.
beforeAll(async () => { await Promise.all([import("@/features/settings/Settings"), import("@/features/workspace/SearchDialog")]); });

describe("settings dialog", () => {
  it("floats over the workspace, filters pages and closes with Esc", async () => {
    mockApi(() => undefined);
    const user = await openSettings("Visão geral");
    expect(settings()).toBeVisible();
    // The workspace stays open behind the dialog.
    expect(screen.getByRole("navigation", { name: "Barra do app", hidden: true })).toBeInTheDocument();
    await user.type(within(settings()).getByRole("searchbox", { name: "Buscar nas configurações" }), "camera");
    expect(within(settings()).getByRole("button", { name: "Voz e vídeo" })).toBeVisible();
    expect(within(settings()).queryByRole("button", { name: "Perfil" })).not.toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(within(settings()).getByRole("heading", { name: "Voz e vídeo" })).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Configurações" })).not.toBeInTheDocument());
  });
});

describe("light mode", () => {
  it("switches between the full and light presets, or each option apart, and remembers them", async () => {
    mockApi(() => undefined);
    const user = await openSettings("Visão geral");
    const full = within(settings()).getByRole("radio", { name: "Completo" });
    const light = within(settings()).getByRole("radio", { name: "Leve" });
    const gifs = within(settings()).getByRole("switch", { name: /^Sempre reproduzir os GIFs/ });
    const reduce = within(settings()).getByRole("switch", { name: /^Reduzir animações/ });
    expect(full).toBeChecked();
    expect(gifs).toBeChecked();
    expect(reduce).not.toBeChecked();

    await user.click(light);
    expect(gifs).not.toBeChecked();
    expect(reduce).toBeChecked();
    expect(document.documentElement.dataset.motion).toBe("reduced");
    expect(localStorage.getItem("noxxie.animations")).toBe("off");
    expect(localStorage.getItem("noxxie.gifs")).toBe("still");

    // One option apart: neither preset.
    await user.click(gifs);
    expect(full).not.toBeChecked();
    expect(light).not.toBeChecked();
    expect(within(settings()).getByText("Personalizado: escolha cada opção abaixo.")).toBeVisible();

    await user.click(full);
    expect(reduce).not.toBeChecked();
    expect(document.documentElement.dataset.motion).toBeUndefined();
    expect(localStorage.getItem("noxxie.animations")).toBeNull();
    expect(localStorage.getItem("noxxie.gifs")).toBeNull();
  });
});

describe("language", () => {
  it("switches the interface at once and saves the choice to the account", async () => {
    const fetch = mockApi((path, init) => {
      if (path.endsWith("/me") && init?.method === "PATCH") return { body: { ...account, ...JSON.parse(String(init.body)) } };
    });
    const user = await openSettings("Visão geral");
    await user.selectOptions(within(settings()).getByRole("combobox", { name: "Idioma" }), "en");
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    expect(within(dialog).getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Log out" })).toBeVisible();
    expect(within(dialog).getByRole("combobox", { name: "Language" })).toHaveValue("en");
    expect(fetch).toHaveBeenCalledWith("/api/me", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ language: "en" }) }));
    await waitFor(() => expect(within(dialog).getByRole("combobox", { name: "Language" })).toBeEnabled());
    expect(document.documentElement.lang).toBe("en");
  });

  it("goes back to the previous language when saving fails", async () => {
    mockApi((path, init) => {
      if (path.endsWith("/me") && init?.method === "PATCH") return { status: 500, body: { error: "Algo deu errado. Tente novamente." } };
    });
    const user = await openSettings("Visão geral");
    await user.selectOptions(within(settings()).getByRole("combobox", { name: "Idioma" }), "es");
    expect(await within(settings()).findByRole("alert")).toHaveTextContent("Algo deu errado. Tente novamente.");
    expect(within(settings()).getByRole("heading", { level: 1, name: "Visão geral" })).toBeVisible();
    expect(within(settings()).getByRole("combobox", { name: "Idioma" })).toHaveValue("pt-BR");
  });
});

describe("whats new", () => {
  it("is the last page, found by search, and marks the installed version", async () => {
    mockApi(() => undefined);
    const user = await openSettings("Visão geral");
    const nav = within(settings()).getByRole("navigation", { name: "Configurações" });
    const links = within(nav).getAllByRole("button").filter(button => button.classList.contains("settings-link") && !button.classList.contains("danger"));
    expect(links.at(-1)).toHaveTextContent("Novidades");
    await user.type(within(settings()).getByRole("searchbox", { name: "Buscar nas configurações" }), "o que mudou");
    expect(within(nav).getAllByRole("button", { name: /Novidades|Sair/ })).toHaveLength(2);
    await user.keyboard("{Enter}");
    expect(within(settings()).getByRole("heading", { level: 1, name: "Novidades" })).toBeVisible();
    // The web build shows the version it was built with.
    const current = within(settings()).getByRole("region", { name: `Versão ${CHANGELOG[0].version}` });
    expect(within(current).getByText("Sua versão")).toBeVisible();
    expect(within(settings()).getByRole("region", { name: "Versão 0.1.0-alpha.1" })).toHaveTextContent("Entre com a sua conta do Google ou do Discord.");
    expect(within(settings()).getAllByText("Sua versão")).toHaveLength(1);
  });
});

describe("profile editing", () => {
  it("validates inline, saves the profile and discards unsaved changes", async () => {
    const fetch = mockApi((path, init) => {
      if (path.endsWith("/me") && init?.method === "PATCH") return { body: { ...account, ...JSON.parse(String(init.body)) } };
    });
    const user = await openSettings("Perfil");
    const name = screen.getByLabelText("Nome de exibição");
    await user.clear(name);
    await user.tab();
    expect(screen.getByText("O nome deve ter entre 1 e 32 caracteres.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Salvar alterações" })).toBeDisabled();

    await user.type(name, "  Amigo   Novo ");
    await user.selectOptions(screen.getByRole("combobox", { name: "Pronomes" }), "ele/dele");
    await user.click(screen.getByRole("radio", { name: "Verde" }));
    await user.type(screen.getByLabelText("Sobre mim"), "Olá!");
    const preview = screen.getByRole("complementary", { name: "Prévia do perfil" });
    expect(within(preview).getByText("Amigo Novo")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Salvar alterações" }));
    expect(await within(settings()).findByRole("status")).toHaveTextContent("Perfil salvo.");
    expect(fetch).toHaveBeenCalledWith("/api/me", expect.objectContaining({
      method: "PATCH", body: JSON.stringify({ name: "Amigo Novo", pronouns: "ele/dele", bio: "Olá!", banner: "green" }),
    }));

    await user.selectOptions(screen.getByRole("combobox", { name: "Pronomes" }), "ela/dela");
    await user.click(screen.getByRole("button", { name: "Descartar" }));
    expect(screen.getByLabelText("Pronomes")).toHaveValue("ele/dele");
    expect(screen.getByRole("button", { name: "Salvar alterações" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Visão geral" }));
    expect(screen.getAllByText("Amigo Novo").length).toBeGreaterThan(0);
  });

  it("shows API validation errors without losing the form", async () => {
    mockApi((_path, init) => {
      if (init?.method === "PATCH") return { status: 400, body: { error: "Escolha uma das cores de banner disponíveis." } };
    });
    const user = await openSettings("Perfil");
    await user.selectOptions(screen.getByRole("combobox", { name: "Pronomes" }), "ela/dela");
    await user.click(screen.getByRole("button", { name: "Salvar alterações" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Escolha uma das cores de banner disponíveis.");
    expect(screen.getByLabelText("Pronomes")).toHaveValue("ela/dela");
  });

  it("offers preset pronouns without losing a previously saved custom value", async () => {
    mockApi(path => path.endsWith("/me") ? { body: { ...account, pronouns: "ela/elu" } } : undefined);
    const user = await openSettings("Perfil");
    const select = screen.getByRole("combobox", { name: "Pronomes" });
    expect(select).toHaveValue("ela/elu");
    expect(within(select).getAllByRole("option").map(option => option.textContent)).toEqual([
      "Prefiro não informar", "Ela/dela", "Ele/dele", "Elu/delu",
      "Ela/dela e ele/dele", "Qualquer pronome", "ela/elu",
    ]);
    await user.selectOptions(select, "elu/delu");
    expect(select).toHaveValue("elu/delu");
    await user.click(screen.getByRole("button", { name: "Descartar" }));
    expect(select).toHaveValue("ela/elu");
  });

  it("sets GIFs from Klipy as the avatar and the banner", async () => {
    const gif = {
      id: "1", slug: "oi-1", title: "Oi", width: 320, height: 240,
      url: "https://static.klipy.com/ii/1/md.webp", thumbnail: "https://static.klipy.com/ii/1/sm.webp", still: "https://static.klipy.com/ii/1/md.jpg",
    };
    const fetch = mockApi((path, init) => {
      if (path.startsWith("/api/gifs?")) return { body: { results: [gif], page: 1, hasNext: false } };
      if (path.endsWith("/me") && init?.method === "PATCH") {
        const changes = JSON.parse(String(init.body));
        return { body: { ...account, avatar: changes.avatarGif.url, avatarSource: "gif", avatarStill: changes.avatarGif.still, bannerGif: changes.bannerGif.url } };
      }
    });
    const user = await openSettings("Perfil");
    await user.click(screen.getAllByRole("button", { name: "Escolher GIF" })[0]);
    await user.click(await screen.findByRole("button", { name: "GIF: Oi" }));
    // Escape only goes back from the preview: the settings stay open.
    await user.keyboard("{Escape}");
    expect(settings()).toBeVisible();
    await user.click(await screen.findByRole("button", { name: "GIF: Oi" }));
    await user.click(screen.getByRole("button", { name: "Usar como avatar" }));
    await user.click(screen.getByRole("button", { name: "Escolher GIF" }));
    await user.click(await screen.findByRole("button", { name: "GIF: Oi" }));
    await user.click(screen.getByRole("button", { name: "Usar no banner" }));

    const preview = screen.getByRole("complementary", { name: "Prévia do perfil" });
    expect(preview.querySelector(".profile-banner-gif")).toHaveAttribute("src", gif.url);
    expect(preview.querySelector(".avatar-photo")).toHaveAttribute("src", gif.url);
    await user.click(screen.getByRole("button", { name: "Salvar alterações" }));
    expect(await within(settings()).findByRole("status")).toHaveTextContent("Perfil salvo.");
    const choice = { slug: "oi-1", title: "Oi", url: gif.url, still: gif.still, width: 320, height: 240 };
    const patch = fetch.mock.calls.find(([, init]) => init?.method === "PATCH")!;
    expect(JSON.parse(String(patch[1]!.body))).toMatchObject({ avatarGif: choice, bannerGif: choice });
    expect(screen.getAllByRole("button", { name: "Remover GIF" })).toHaveLength(2);
  });
});

describe("custom themes", () => {
  const file = (content: string, name = "tema.json") => new File([content], name, { type: "application/json" });

  it("imports, applies, persists and removes a theme file", async () => {
    mockApi(() => undefined);
    const user = await openSettings("Temas");
    await user.upload(screen.getByLabelText("Arquivo do tema"), file(JSON.stringify({ ...THEME_EXAMPLE, colors: { ...THEME_EXAMPLE.colors, ink: "#203038" } })));
    expect(await screen.findByText("Tema “Aurora” importado.")).toBeVisible();
    // Dark ink on a dark surface is adjusted, and the user is told.
    expect(within(settings()).getByRole("status")).toHaveTextContent("ink");
    await user.click(screen.getByRole("button", { name: "Usar tema Aurora" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.getPropertyValue("--brand")).toBe("#1fb5a3");
    expect(localStorage.getItem("noxxie.appearance")).toMatch(/^theme:/);
    await user.click(screen.getByRole("button", { name: "Remover tema Aurora" }));
    expect(screen.queryByRole("button", { name: "Usar tema Aurora" })).not.toBeInTheDocument();
    expect(document.documentElement.style.getPropertyValue("--brand")).toBe("");
  });

  it("rejects invalid files and keeps the current theme", async () => {
    mockApi(() => undefined);
    const user = await openSettings("Temas");
    await user.click(screen.getByRole("button", { name: "Usar tema Escuro" }));
    await user.upload(screen.getByLabelText("Arquivo do tema"), file(JSON.stringify({ name: "Ruim", base: "dark", colors: { primary: "#fff" } })));
    expect(await screen.findByRole("alert")).toHaveTextContent('Cor desconhecida: "primary"');
    expect(JSON.parse(localStorage.getItem("noxxie.themes") || "[]")).toEqual([]);
    expect(localStorage.getItem("noxxie.appearance")).toBe("dark");
  });

  it("imports a theme from a public link", async () => {
    const fetch = mockApi(path => path.startsWith("https://temas.example") ? { body: THEME_EXAMPLE } : undefined);
    const user = await openSettings("Temas");
    await user.type(screen.getByLabelText("Link do tema"), "https://temas.example/aurora.json");
    await user.click(screen.getByRole("button", { name: "Importar" }));
    expect(await screen.findByText("Tema “Aurora” importado.")).toBeVisible();
    expect(fetch).toHaveBeenCalledWith(new URL("https://temas.example/aurora.json"), expect.objectContaining({ credentials: "omit" }));
  });

  it("saves a template with every color in the desktop app", async () => {
    mockApi(() => undefined);
    const user = await openSettings("Temas");
    tauri.isTauri.mockReturnValue(true);
    tauri.invoke.mockImplementation(async command => command === "save_theme_template" ? "C:\\Downloads\\tema-noxxie.json" : undefined);
    try {
      await user.click(screen.getByRole("button", { name: "Baixar modelo" }));
      expect(await within(settings()).findByText("C:\\Downloads\\tema-noxxie.json")).toBeVisible();
      const call = tauri.invoke.mock.calls.find(([command]) => command === "save_theme_template")!;
      const template = JSON.parse((call[1] as { contents: string }).contents);
      expect(Object.keys(template.colors)).toEqual(THEME_TOKENS);
    } finally {
      tauri.isTauri.mockReturnValue(false);
      tauri.invoke.mockReset();
    }
  });
});

describe("your data and deleting the account", () => {
  it("saves a copy of the account's data in the desktop app", async () => {
    mockApi(path => path.endsWith("/me/export") ? { body: { profile: { id: account.id, email: account.email }, messages: [] } } : undefined);
    const user = await openSettings("Visão geral");
    tauri.isTauri.mockReturnValue(true);
    tauri.invoke.mockImplementation(async command => command === "save_data_export" ? "C:\\Downloads\\noxxie-meus-dados.json" : undefined);
    try {
      await user.click(within(settings()).getByRole("button", { name: "Baixar meus dados" }));
      expect(await within(settings()).findByText("C:\\Downloads\\noxxie-meus-dados.json")).toBeVisible();
      const call = tauri.invoke.mock.calls.find(([command]) => command === "save_data_export")!;
      expect(JSON.parse((call[1] as { contents: string }).contents).profile.email).toBe(account.email);
    } finally {
      tauri.isTauri.mockReturnValue(false);
      tauri.invoke.mockReset();
    }
  });

  it("asks before deleting, shows why it can't yet, then signs out", async () => {
    let deletes = 0;
    const refusal = "Você é dono de servidores com outras pessoas: \"Clube\".";
    mockApi((path, init) => {
      if (!(path.endsWith("/me") && init?.method === "DELETE")) return undefined;
      deletes += 1;
      return deletes === 1 ? { status: 409, body: { error: refusal } } : { status: 204 };
    });
    const user = await openSettings("Visão geral");
    await user.click(within(settings()).getByRole("button", { name: "Excluir conta" }));
    const dialog = screen.getByRole("dialog", { name: "Excluir sua conta?" });
    expect(within(dialog).getByText(/Servidores em que só você está são excluídos junto/)).toBeVisible();
    // Escape closes only the confirmation, not the settings.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Excluir sua conta?" })).not.toBeInTheDocument();
    expect(settings()).toBeVisible();

    await user.click(within(settings()).getByRole("button", { name: "Excluir conta" }));
    const confirm = () => within(screen.getByRole("dialog", { name: "Excluir sua conta?" })).getByRole("button", { name: "Excluir conta" });
    expect(confirm()).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "Entendi que não dá para desfazer." }));
    await user.click(confirm());
    expect(await screen.findByText(refusal)).toBeVisible();
    expect(deletes).toBe(1);

    await user.click(confirm());
    expect(await screen.findByText("Sua conta foi excluída.")).toBeVisible();
    expect(deletes).toBe(2);
    expect(sessionToken.get()).toBeFalsy();
  });
});

describe("global search", () => {
  const results = {
    channels: [{ id: "voice-2", serverId: "server-2", serverName: "Clube", name: "leitura", type: "voice" }],
    people: [friend],
    messages: [{ id: "42", channelId: "channel-2", channelName: "livros", serverId: "server-2", serverName: "Clube", author: friend, content: "Vamos ler juntos", createdAt: "2026-11-17T10:00:00Z" }],
    nextCursor: null,
  };

  it("opens with Ctrl+K, closes with Esc and opens a message in its channel", async () => {
    const fetch = mockApi(path => {
      if (path.startsWith("/api/search?")) return { body: results };
      if (path.includes("/channels/channel-2/messages?")) return { body: { messages: [{ ...results.messages[0], clientId: "c" }], hasMore: false } };
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("button", { name: "Buscar mensagens, pessoas e canais" });
    await user.keyboard("{Control>}k{/Control}");
    expect(await screen.findByRole("dialog", { name: "Buscar" }, { timeout: 5_000 })).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Buscar" })).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Buscar mensagens, pessoas e canais" }));
    await user.type(screen.getByRole("combobox"), "ler");
    expect(await screen.findByRole("option", { name: /Mensagem de Bia em livros/ })).toBeVisible();
    expect(fetch).toHaveBeenCalledWith("/api/search?q=ler", expect.anything());
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    const message = await screen.findByText("Vamos ler juntos");
    expect(message.closest("article")).toHaveClass("is-focused");
    expect(screen.getByRole("heading", { name: "livros" })).toBeVisible();
    expect(fetch).toHaveBeenCalledWith("/api/channels/channel-2/messages?before=43", expect.anything());
  });

  it("opens the settings, the servers and the friends with their shortcuts", async () => {
    mockApi(path => /\/(friends|dms)/.test(path) ? { body: [] } : undefined);
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("button", { name: "Buscar mensagens, pessoas e canais" });

    await user.keyboard("{Control>}[Semicolon]{/Control}");
    expect(await screen.findByRole("dialog", { name: "Configurações" })).toBeVisible();
    await user.keyboard("{Control>}[Semicolon]{/Control}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Configurações" })).not.toBeInTheDocument());

    await user.keyboard("{Control>}{Shift>}p{/Shift}{/Control}");
    expect(await screen.findByRole("dialog", { name: "Seus servidores" })).toBeVisible();

    // From the servers dialog straight to the friends: the dialog closes.
    await user.keyboard("{Control>}{Shift>}f{/Shift}{/Control}");
    expect(await screen.findByRole("heading", { name: "Amigos", level: 1 })).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "Seus servidores" })).not.toBeInTheDocument();
  });

  it("opens a channel or a person's profile card", async () => {
    mockApi(path => path.startsWith("/api/search?") ? { body: results } : undefined);
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Buscar mensagens, pessoas e canais" }));
    await user.type(screen.getByRole("combobox"), "bia");
    await screen.findByRole("option", { name: "Conversar com Bia" });
    await user.click(screen.getByRole("button", { name: "Ver perfil de Bia" }));
    const card = await screen.findByRole("dialog", { name: "Perfil de Bia" });
    expect(within(card).getByText("Toco violão.")).toBeVisible();
    expect(within(card).getByText("ela/dela")).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Perfil de Bia" })).not.toBeInTheDocument());

    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true })); });
    await user.type(screen.getByRole("combobox"), "leit");
    await user.click(await screen.findByRole("option", { name: "Sala leitura em Clube" }));
    expect(await screen.findByRole("button", { name: "Entrar no canal de voz" })).toBeVisible();
  });

  it("opens an existing conversation with Enter, without starting a new one", async () => {
    const conversation = { channel: { id: "dm-1", serverId: null, name: "Bia", type: "dm" }, user: friend, lastMessageId: null };
    // The conversations load once the realtime connection is ready.
    vi.stubGlobal("WebSocket", class {
      static OPEN = 1; readyState = 1; onopen?: () => void; onmessage?: (event: { data: string }) => void; close() {}
      constructor() { setTimeout(() => this.onopen?.()); }
      send(data: string) { if (data.includes("authenticate")) setTimeout(() => this.onmessage?.({ data: JSON.stringify({ type: "ready" }) })); }
    });
    const fetch = mockApi((path, init) => {
      if (path.endsWith("/dms") && init?.method !== "POST") return { body: [conversation] };
      if (path.includes("/channels/dm-1/messages?")) return { body: { messages: [], hasMore: false } };
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Buscar mensagens, pessoas e canais" }));
    // People with a conversation show up before the API answers.
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/dms", expect.anything()));
    await user.type(screen.getByRole("combobox"), "bi");
    expect(screen.getByRole("option", { name: "Conversar com Bia" })).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("dialog", { name: "Mensagens diretas" })).toBeVisible();
    expect(fetch).not.toHaveBeenCalledWith("/api/dms", expect.objectContaining({ method: "POST" }));
    expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining("/api/search"), expect.anything());
  });

  it("opens a server and goes to a channel with servidor#canal", async () => {
    mockApi(() => undefined);
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Buscar mensagens, pessoas e canais" }));
    await user.type(screen.getByRole("combobox"), "clu#liv");
    await user.click(await screen.findByRole("option", { name: "Canal livros em Clube" }));
    expect(await screen.findByRole("heading", { name: "livros" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Buscar mensagens, pessoas e canais" }));
    await user.type(screen.getByRole("combobox"), "#lei");
    await user.keyboard("{Enter}");
    // A voice room only opens its screen: nobody joins the call.
    expect(await screen.findByRole("button", { name: "Entrar no canal de voz" })).toBeVisible();
  });
});
