import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setAnimations } from "@/lib/motion";
import { ElasticSlider } from "./ElasticSlider";

const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

describe("ElasticSlider", () => {
  afterEach(() => setAnimations(true));

  it("stays still with the app's animations off: no stretch past an end, no growing", async () => {
    setAnimations(false);
    const { container } = render(<ElasticSlider defaultValue={50} thickness={6} activeThickness={12} ariaLabel="Volume" />);
    const root = container.querySelector<HTMLElement>(".elastic-slider")!;
    const track = container.querySelector<HTMLElement>(".elastic-slider__track")!;
    const slider = screen.getByRole("slider", { name: "Volume" });
    fireEvent.pointerEnter(root);
    // Pulled far past the end (jsdom gives the track no width).
    fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: 0 });
    fireEvent.pointerMove(slider, { pointerId: 1, clientX: 300 });
    await nextFrame();
    expect(slider).toHaveAttribute("aria-valuenow", "100");
    expect(track.style.transform).toBe("scale(1.0000, 1.0000)");
    expect(track.style.height).toBe("6.00px");
    fireEvent.pointerUp(slider, { pointerId: 1 });
  });

  it("is a slider with its range, value and text", () => {
    render(<ElasticSlider defaultValue={30} maxValue={200} ariaLabel="Volume" formatValue={value => `${value}%`} />);
    const slider = screen.getByRole("slider", { name: "Volume" });
    expect(slider).toHaveAttribute("aria-valuemin", "0");
    expect(slider).toHaveAttribute("aria-valuemax", "200");
    expect(slider).toHaveAttribute("aria-valuenow", "30");
    expect(slider).toHaveAttribute("aria-valuetext", "30%");
  });

  it("moves by steps with the keys and stops at the ends", () => {
    const change = vi.fn();
    const end = vi.fn();
    render(<ElasticSlider defaultValue={90} isStepped stepSize={5} ariaLabel="Volume" onChange={change} onChangeEnd={end} />);
    const slider = screen.getByRole("slider", { name: "Volume" });
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(change).toHaveBeenLastCalledWith(95);
    expect(end).toHaveBeenLastCalledWith(95);
    fireEvent.keyDown(slider, { key: "PageUp" });
    expect(change).toHaveBeenLastCalledWith(100);
    // Already at the end: the track bounces, the value stays.
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(change).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(slider, { key: "Home" });
    expect(change).toHaveBeenLastCalledWith(0);
  });

  it("leaves ↑ ↓ Home End to a menu around it", () => {
    const change = vi.fn();
    const outer = vi.fn();
    render(<div onKeyDown={event => outer(event.key, event.defaultPrevented)}>
      <ElasticSlider defaultValue={50} ariaLabel="Volume" containerKeys tabIndex={-1} onChange={change} />
    </div>);
    const slider = screen.getByRole("slider", { name: "Volume" });
    expect(slider).toHaveAttribute("tabindex", "-1");
    for (const key of ["ArrowDown", "ArrowUp", "Home", "End"]) fireEvent.keyDown(slider, { key });
    expect(change).not.toHaveBeenCalled();
    expect(outer.mock.calls.every(([, prevented]) => !prevented)).toBe(true);
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(change).toHaveBeenLastCalledWith(49);
  });

  it("follows a controlled value", () => {
    function Controlled() {
      const [value, setValue] = useState(10);
      return <><ElasticSlider value={value} ariaLabel="Volume" onChange={setValue} /><button onClick={() => setValue(70)}>set</button></>;
    }
    render(<Controlled />);
    const slider = screen.getByRole("slider", { name: "Volume" });
    fireEvent.keyDown(slider, { key: "ArrowUp" });
    expect(slider).toHaveAttribute("aria-valuenow", "11");
    fireEvent.click(screen.getByRole("button", { name: "set" }));
    expect(slider).toHaveAttribute("aria-valuenow", "70");
  });

  it("moves the fill after StrictMode mounts it twice", async () => {
    const { container } = render(<StrictMode><ElasticSlider defaultValue={0} ariaLabel="Volume" /></StrictMode>);
    const range = container.querySelector<HTMLElement>(".elastic-slider__range")!;
    const before = range.style.clipPath;
    fireEvent.keyDown(screen.getByRole("slider", { name: "Volume" }), { key: "End" });
    await waitFor(() => expect(range.style.clipPath).not.toBe(before));
  });

  it("moves with the scroll wheel over the slider, icons included", () => {
    const change = vi.fn();
    const { container } = render(<ElasticSlider defaultValue={50} isStepped stepSize={5} maxValue={55} wheel ariaLabel="Volume" onChange={change} />);
    const slider = screen.getByRole("slider", { name: "Volume" });
    fireEvent.wheel(slider, { deltaY: -100 });
    expect(change).toHaveBeenLastCalledWith(55);
    // At the end: it stays there.
    fireEvent.wheel(slider, { deltaY: -100 });
    expect(change).toHaveBeenCalledTimes(1);
    fireEvent.wheel(container.querySelector(".elastic-slider__icon")!, { deltaY: 100 });
    expect(change).toHaveBeenLastCalledWith(50);
  });

  it("ignores the wheel unless asked", () => {
    const change = vi.fn();
    render(<ElasticSlider defaultValue={50} ariaLabel="Volume" onChange={change} />);
    fireEvent.wheel(screen.getByRole("slider", { name: "Volume" }), { deltaY: -100 });
    expect(change).not.toHaveBeenCalled();
  });

  it("does nothing while disabled", () => {
    const change = vi.fn();
    render(<ElasticSlider disabled ariaLabel="Volume" onChange={change} />);
    const slider = screen.getByRole("slider", { name: "Volume" });
    expect(slider).toHaveAttribute("aria-disabled", "true");
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(change).not.toHaveBeenCalled();
  });
});
