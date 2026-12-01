import { fireEvent, render, renderHook, act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FloatingPanel, usePanelWidth } from "./FloatingPanel";

beforeEach(() => localStorage.clear());

describe("floating panel", () => {
  it("resizes with the arrow keys and closes", async () => {
    const onResize = vi.fn();
    const onClose = vi.fn();
    render(<FloatingPanel title="Detalhes" label="Detalhes da conversa" closeLabel="Fechar detalhes" width={320} min={280} max={480}
      onResize={onResize} onClose={onClose}><p>conteúdo</p></FloatingPanel>);
    expect(screen.getByRole("complementary", { name: "Detalhes da conversa" })).toHaveTextContent("conteúdo");
    const handle = screen.getByRole("separator", { name: "Largura: Detalhes da conversa" });
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(onResize).toHaveBeenLastCalledWith(340);
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(onResize).toHaveBeenLastCalledWith(300);
    await userEvent.click(screen.getByRole("button", { name: "Fechar detalhes" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("keeps the width within its limits and remembers it", () => {
    const first = renderHook(() => usePanelWidth("test.width", 320, 280, 480));
    act(() => first.result.current[1](900));
    expect(first.result.current[0]).toBe(480);
    const again = renderHook(() => usePanelWidth("test.width", 320, 280, 480));
    expect(again.result.current[0]).toBe(480);
  });
});
