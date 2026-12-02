import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WarmTooltip, WarmTooltipGroup } from "./WarmTooltip";

const label = () => document.querySelector<HTMLElement>(".warm-tooltip");
const text = () => label()?.querySelector("[data-state='in']")?.textContent;
const enter = (name: string) => fireEvent.pointerEnter(screen.getByRole("button", { name }).parentElement!, { pointerType: "mouse" });
const leave = (name: string) => fireEvent.pointerLeave(screen.getByRole("button", { name }).parentElement!, { pointerType: "mouse" });
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

function Bar({ disabled = false }: { disabled?: boolean }) {
  return <WarmTooltipGroup>
    <WarmTooltip content="Silenciar"><button>mic</button></WarmTooltip>
    <WarmTooltip content="Câmera e qualidade" disabled={disabled}><button>cam</button></WarmTooltip>
  </WarmTooltipGroup>;
}

describe("WarmTooltip", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("opens cold after a moment, then glides to the next button while warm", () => {
    render(<Bar />);
    enter("mic");
    wait(399);
    expect(label()).toBeNull();
    wait(1);
    expect(label()).toHaveAttribute("data-mode", "cold");
    expect(label()).toHaveAttribute("aria-hidden", "true");
    expect(text()).toBe("Silenciar");

    // To the neighbour: the same label moves there at once, swapping its text.
    leave("mic");
    enter("cam");
    expect(label()).toHaveAttribute("data-mode", "move");
    expect(label()).toHaveAttribute("data-glide");
    expect(text()).toBe("Câmera e qualidade");
    expect(label()!.querySelector("[data-state='out']")).toHaveTextContent("Silenciar");
    wait(200);
    expect(label()!.querySelector("[data-state='out']")).toBeNull();

    // Gone, but warm for a moment: coming back shows it at once, without the pop.
    leave("cam");
    wait(300);
    expect(label()).toBeNull();
    enter("mic");
    expect(label()).toHaveAttribute("data-mode", "warm");
    leave("mic");
    // Cold again later.
    wait(1000);
    enter("cam");
    expect(label()).toBeNull();
  });

  it("shows on keyboard focus and steps aside on Esc and when pressed", () => {
    render(<Bar />);
    const mic = screen.getByRole("button", { name: "mic" });
    // jsdom has no :focus-visible.
    const visible = vi.spyOn(Element.prototype, "matches").mockReturnValue(true);
    fireEvent.focus(mic);
    visible.mockRestore();
    expect(label()).toHaveAttribute("data-mode", "instant");
    fireEvent.keyDown(mic, { key: "Escape" });
    expect(label()).toBeNull();

    enter("mic");
    wait(400);
    expect(label()).not.toBeNull();
    fireEvent.pointerDown(mic);
    expect(label()).toBeNull();
  });

  it("stays shut while disabled (its menu is open), and closes when it gets disabled", () => {
    const { rerender } = render(<Bar />);
    enter("cam");
    wait(400);
    expect(text()).toBe("Câmera e qualidade");
    rerender(<Bar disabled />);
    expect(label()).toBeNull();
    leave("cam");
    wait(1000);
    enter("cam");
    wait(400);
    expect(label()).toBeNull();
  });
});
