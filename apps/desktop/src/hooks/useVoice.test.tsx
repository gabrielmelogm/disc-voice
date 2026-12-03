import { act, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { speakingStore } from "@/test/speaking";
import type { SpeakingSource } from "@/lib/voice";
import { useSpeaking } from "./useVoice";

describe("useSpeaking", () => {
  it("re-renders only the ring whose person started or stopped speaking", () => {
    const store = speakingStore();
    const renders: Record<string, number> = { ana: 0, bia: 0 };
    function Ring({ source, peerId }: { source: SpeakingSource; peerId: string }) {
      renders[peerId]++;
      return <span data-peer={peerId} data-speaking={useSpeaking(source, peerId)} />;
    }
    const { container } = render(<><Ring source={store} peerId="ana" /><Ring source={store} peerId="bia" /></>);
    const ring = (peerId: string) => container.querySelector(`[data-peer=${peerId}]`)!.getAttribute("data-speaking");

    act(() => store.set(["ana"]));
    expect(ring("ana")).toBe("true");
    expect(renders).toEqual({ ana: 2, bia: 1 });
    // Someone else joining in leaves Ana's ring alone.
    act(() => store.set(["ana", "carla"]));
    expect(renders).toEqual({ ana: 2, bia: 1 });
    act(() => store.set(["bia"]));
    expect([ring("ana"), ring("bia")]).toEqual(["false", "true"]);
    expect(renders).toEqual({ ana: 3, bia: 2 });
  });

  it("is quiet without a call", () => {
    function Ring() { return <span data-speaking={useSpeaking(undefined, "ana")} />; }
    const { container } = render(<Ring />);
    expect(container.querySelector("span")).toHaveAttribute("data-speaking", "false");
  });
});
