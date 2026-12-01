import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, sessionToken } from "@/lib/api";
import { imageLinks, inviteLinks, InviteCard, mediaKind, MessageText, parseMessage } from "./MessageContent";

beforeEach(() => {
  const storage = () => {
    const items = new Map<string, string>();
    return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value); },
      removeItem: (key: string) => { items.delete(key); } };
  };
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("sessionStorage", storage());
});
afterEach(() => { vi.restoreAllMocks(); sessionToken.clear(); });
const code = "123e4567-e89b-12d3-a456-426614174000";
const url = `${window.location.origin}/?invite=${code}`;
const server = { id: "server-1", name: "Clube do Livro", ownerId: "owner" };
const invite = { code, url, expiresAt: "2026-12-30T10:00:00Z", maxUses: null, uses: 0, server };

describe("message text", () => {
  it("finds links without the punctuation around them", () => {
    expect(parseMessage("veja https://exemplo.com/a?b=1. e (https://x.dev/y)!")).toEqual([
      { kind: "text", text: "veja " },
      { kind: "link", url: "https://exemplo.com/a?b=1" },
      { kind: "text", text: ". e (" },
      { kind: "link", url: "https://x.dev/y" },
      { kind: "text", text: ")!" },
    ]);
    // Parentheses that belong to the URL stay.
    expect(parseMessage("https://pt.wikipedia.org/wiki/Java_(linguagem)")[0]).toEqual({ kind: "link", url: "https://pt.wikipedia.org/wiki/Java_(linguagem)" });
    expect(parseMessage("javascript:alert(1)")).toEqual([{ kind: "text", text: "javascript:alert(1)" }]);
  });

  it("understands the basic Discord markdown", () => {
    expect(parseMessage("**forte** *leve* ~~riscado~~ `x = 1`")).toEqual([
      { kind: "bold", children: [{ kind: "text", text: "forte" }] },
      { kind: "text", text: " " },
      { kind: "italic", children: [{ kind: "text", text: "leve" }] },
      { kind: "text", text: " " },
      { kind: "strike", children: [{ kind: "text", text: "riscado" }] },
      { kind: "text", text: " " },
      { kind: "code", text: "x = 1" },
    ]);
    expect(parseMessage("antes\n```js\nconst a = 1;\n```\ndepois")).toEqual([
      { kind: "text", text: "antes\n" },
      { kind: "codeblock", text: "const a = 1;" },
      { kind: "text", text: "\ndepois" },
    ]);
    // Links inside code are not links, and lone asterisks are just text.
    expect(parseMessage("`https://a.com`")).toEqual([{ kind: "code", text: "https://a.com" }]);
    expect(parseMessage("2 * 3 * 4")).toEqual([{ kind: "text", text: "2 * 3 * 4" }]);
  });

  it("understands headings, lists, quotes and rules", () => {
    expect(parseMessage("# Título\n\nIntro **x**\n\n## Novidades\n\n- **a:** um\n- dois\n\n---\n> citado\nfim")).toEqual([
      { kind: "heading", level: 1, children: [{ kind: "text", text: "Título" }] },
      { kind: "text", text: "Intro " },
      { kind: "bold", children: [{ kind: "text", text: "x" }] },
      { kind: "heading", level: 2, children: [{ kind: "text", text: "Novidades" }] },
      { kind: "list", ordered: false, start: 1, items: [
        [{ kind: "bold", children: [{ kind: "text", text: "a:" }] }, { kind: "text", text: " um" }],
        [{ kind: "text", text: "dois" }],
      ] },
      { kind: "rule" },
      { kind: "quote", children: [{ kind: "text", text: "citado" }] },
      { kind: "text", text: "fim" },
    ]);
    expect(parseMessage("3. três\n4. quatro")).toEqual([
      { kind: "list", ordered: true, start: 3, items: [[{ kind: "text", text: "três" }], [{ kind: "text", text: "quatro" }]] },
    ]);
    // Without a space it is not a heading.
    expect(parseMessage("#canal")).toEqual([{ kind: "text", text: "#canal" }]);
    render(<MessageText text={"## Melhorias\n- item"} />);
    expect(screen.getByRole("heading", { level: 2, name: "Melhorias" })).toBeTruthy();
    expect(screen.getByRole("listitem").textContent).toBe("item");
  });

  it("opens links outside the app", async () => {
    const popup = vi.spyOn(window, "open").mockReturnValue(null);
    render(<MessageText text="olha **isso** https://exemplo.com" />);
    expect(screen.getByText("isso").tagName).toBe("STRONG");
    await userEvent.setup().click(screen.getByRole("link", { name: "https://exemplo.com" }));
    expect(popup).toHaveBeenCalledWith("https://exemplo.com", "_blank", "noopener,noreferrer");
  });

  it("previews links to images and recognizes media", () => {
    expect(imageLinks("a https://i.imgur.com/x.PNG e https://site.com/pagina e https://c.com/f.gif?w=1")).toEqual([
      "https://i.imgur.com/x.PNG", "https://c.com/f.gif?w=1",
    ]);
    const file = { id: "1", url: "/api/files/x/a", size: 1, width: null, height: null };
    expect(mediaKind({ ...file, filename: "a.png", contentType: "image/png" })).toBe("image");
    expect(mediaKind({ ...file, filename: "a.svg", contentType: "image/svg+xml" })).toBe("file");
    expect(mediaKind({ ...file, filename: "a.mp4", contentType: null })).toBe("video");
    expect(mediaKind({ ...file, filename: "a.mp3", contentType: "audio/mpeg" })).toBe("audio");
    expect(mediaKind({ ...file, filename: "a.png", contentType: "image/png", unavailable: true })).toBe("file");
  });

  it("only extracts this app's invite links (at most three, without code or duplicates)", () => {
    const codes = [0, 1, 2, 3].map(n => `123e4567-e89b-12d3-a456-42661417400${n}`);
    expect(inviteLinks([
      `\`${url}\` https://other.example/?invite=${codes[0]}`,
      ...codes.map(value => `${window.location.origin}/?invite=${value}`),
      `${window.location.origin}/?invite=${codes[0]}`,
    ].join(" "))).toEqual(codes.slice(0, 3));
    expect(inviteLinks(`https://other.example/?invite=${code} https://other.example/photo.jpg`)).toEqual([]);
  });

  it("opens the internal flow for invite links, leaving external links alone", async () => {
    const onInviteOpen = vi.fn();
    const popup = vi.spyOn(window, "open").mockReturnValue(null);
    render(<MessageText text={`${url} https://other.example/?invite=${code}`} onInviteOpen={onInviteOpen} />);
    await userEvent.setup().click(screen.getByRole("link", { name: url }));
    expect(onInviteOpen).toHaveBeenCalledWith(code);
    expect(popup).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole("link", { name: `https://other.example/?invite=${code}` }));
    expect(popup).toHaveBeenCalledOnce();
  });
});

describe("invite cards", () => {
  it("loads once per code, joins and lets existing members open their server", async () => {
    const preview = vi.spyOn(api, "previewInvite").mockResolvedValue(invite);
    const join = vi.spyOn(api, "join").mockResolvedValue(server);
    const onJoined = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<><InviteCard code={code} servers={[]} onJoined={onJoined} /><InviteCard code={code} servers={[]} onJoined={onJoined} /></>);
    expect((await screen.findAllByText("Clube do Livro")).length).toBe(2);
    expect(preview).toHaveBeenCalledTimes(1);
    await user.click(screen.getAllByRole("button", { name: "Entrar" })[0]);
    expect(join).toHaveBeenCalledWith(code);
    expect(onJoined).toHaveBeenCalledWith(server);
    rerender(<InviteCard code={code} servers={[server]} onJoined={onJoined} />);
    await user.click(screen.getByRole("button", { name: "Abrir" }));
    expect(join).toHaveBeenCalledTimes(1);
    expect(onJoined).toHaveBeenCalledTimes(2);
  });

  it("shows invalid invites without an action", async () => {
    vi.spyOn(api, "previewInvite").mockRejectedValue(new ApiError("Convite não encontrado.", 404));
    render(<InviteCard code={code} servers={[]} onJoined={vi.fn()} />);
    expect(await screen.findByText("Convite inválido")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Entrar" })).not.toBeInTheDocument();
  });

  it("shows expired invites as invalid", async () => {
    vi.spyOn(api, "previewInvite").mockRejectedValue(new ApiError("Convite expirado. Peça um novo para quem enviou.", 410));
    render(<InviteCard code="123e4567-e89b-12d3-a456-4266141740ff" servers={[]} onJoined={vi.fn()} />);
    expect(await screen.findByText("Convite inválido")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Entrar" })).not.toBeInTheDocument();
  });

  it("keeps the card and shows the join error when banned", async () => {
    vi.spyOn(api, "previewInvite").mockResolvedValue(invite);
    vi.spyOn(api, "join").mockRejectedValue(new ApiError("Você foi banido deste servidor.", 403));
    const user = userEvent.setup();
    render(<InviteCard code={code} servers={[]} onJoined={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "Entrar" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Você foi banido deste servidor."));
    expect(screen.getByRole("button", { name: "Entrar" })).toBeEnabled();
  });
});
