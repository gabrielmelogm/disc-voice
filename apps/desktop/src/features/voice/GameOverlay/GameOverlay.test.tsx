import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { GameOverlayState, OverlayPerson } from "@/lib/gameOverlay";
import { defaultGameOverlayPrefs } from "@/lib/gameOverlayPrefs";
import { GameOverlayView } from "./GameOverlay";
import { VoiceWidget, tintOf, visiblePeople } from "./VoiceWidget";

const person = (peerId: string, name: string, extra: Partial<OverlayPerson> = {}): OverlayPerson => ({
  peerId, userId: `u-${peerId}`, name, avatar: null, avatarStill: null, speaking: false, muted: false, deafened: false,
  live: false, me: false, silenced: false, ...extra,
});

const people = [
  person("ana", "Ana Souza", { speaking: true }),
  person("diego", "Diego Rocha", { live: true }),
  person("me", "Levi", { me: true }),
  person("carla", "Carla Mendes", { muted: true }),
];

const widget = (layout: "list" | "avatars" | "pill", showUsers: "always" | "speaking" = "always") =>
  render(<VoiceWidget people={people} room="Sala de reunião" layout={layout} showUsers={showUsers} avatarSize="small" />);

describe("VoiceWidget", () => {
  it("A lists everyone with their full name", () => {
    widget("list");
    const list = screen.getByRole("list", { name: "Pessoas na sala de voz" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);
    expect(within(list).getByText("Ana Souza")).toBeVisible();
    expect(within(list).getByText("Você")).toBeInTheDocument();
    expect(within(list).getByText("AO VIVO")).toBeInTheDocument();
    expect(within(list).getByRole("img", { name: "Microfone desligado" })).toBeInTheDocument();
  });

  it("B shows a name only for who speaks", () => {
    const { container } = widget("avatars");
    expect(screen.getByText("Ana")).toBeInTheDocument();
    // The others are named only for screen readers.
    expect(screen.getByText("Diego Rocha")).toHaveClass("sr-only");
    expect(container.querySelector(".is-speaking")).not.toBeNull();
  });

  it("C ends with the room's name and names people only for screen readers", () => {
    widget("pill");
    expect(screen.getByText("Sala de reunião")).toBeInTheDocument();
    expect(screen.getByText("Ana Souza")).toHaveClass("sr-only");
    expect(screen.queryByText("Ana")).toBeNull();
    expect(screen.getByText("AO VIVO")).toBeInTheDocument();
  });

  it("can show only who speaks", () => {
    expect(visiblePeople(people, "speaking").map(p => p.peerId)).toEqual(["ana"]);
    widget("list", "speaking");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("keeps each person's color", () => {
    expect(tintOf("u-ana")).toBe(tintOf("u-ana"));
    expect(tintOf("u-ana")).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe("GameOverlayView", () => {
  const state = (extra: Partial<GameOverlayState["prefs"]> = {}, interactive = false): GameOverlayState => ({
    room: "Sala", people, interactive,
    prefs: { ...defaultGameOverlayPrefs, ...extra },
  });

  it("shows nothing while hidden, outside the interactive mode", () => {
    const { container } = render(<GameOverlayView state={state({ hidden: true })} send={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("the interactive bar switches the layout, hides and finishes", () => {
    const send = vi.fn();
    render(<GameOverlayView state={state({}, true)} send={send} />);
    expect(screen.getByText("Ctrl + ` para mover ou ocultar")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "C · Pílula no topo" }));
    expect(send).toHaveBeenCalledWith({ type: "layout", layout: "pill" });
    fireEvent.click(screen.getByRole("button", { name: "Ocultar" }));
    expect(send).toHaveBeenCalledWith({ type: "hidden", hidden: true });
    fireEvent.click(screen.getByRole("button", { name: "Concluir" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(send).toHaveBeenCalledTimes(4);
    expect(send).toHaveBeenLastCalledWith({ type: "done" });
  });

  it("offers to reset the position only away from the layout's place", () => {
    const send = vi.fn();
    const { rerender } = render(<GameOverlayView state={state({}, true)} send={send} />);
    expect(screen.queryByRole("button", { name: "Redefinir posição" })).not.toBeInTheDocument();
    const moved = { ...defaultGameOverlayPrefs.positions, list: { x: 0.4, y: 0.3 } };
    rerender(<GameOverlayView state={state({ positions: moved }, true)} send={send} />);
    fireEvent.click(screen.getByRole("button", { name: "Redefinir posição" }));
    expect(send).toHaveBeenCalledWith({ type: "reset" });
  });

  it("anchors B by the middle of its left side", () => {
    render(<GameOverlayView state={state({ layout: "avatars" })} send={vi.fn()} />);
    const widget = screen.getByRole("list", { name: "Pessoas na sala de voz" }).parentElement!;
    expect(widget.className).toContain("left");
    expect(widget.style.top).toBe("50%");
  });

  it("is click-through outside the interactive mode", () => {
    render(<GameOverlayView state={state()} send={vi.fn()} />);
    expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
  });
});
