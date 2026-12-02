import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Reaction } from "@noxxie/shared";
import { sparkFrom } from "@/shared/ClickSpark";
import { Reactions } from "./MessageActions";

vi.mock("@/shared/ClickSpark", () => ({ sparkFrom: vi.fn() }));

const names = { me: "Eu", bia: "Bia" };
const view = (reactions: Reaction[]) => <Reactions reactions={reactions} names={names} selfId="me" onToggle={() => {}} onAdd={() => {}} />;

describe("reaction sparks", () => {
  beforeEach(() => vi.mocked(sparkFrom).mockClear());

  it("fly from a reaction the moment it becomes the user's, and only then", () => {
    // Already reacted when the channel opens: nothing.
    const { rerender } = render(view([{ emoji: "👍", count: 1, users: ["me"] }, { emoji: "🎉", count: 1, users: ["bia"] }]));
    expect(sparkFrom).not.toHaveBeenCalled();

    // Joining Bia's 🎉 (a chip, the toolbar or the picker all end here).
    rerender(view([{ emoji: "👍", count: 1, users: ["me"] }, { emoji: "🎉", count: 2, users: ["bia", "me"] }]));
    expect(sparkFrom).toHaveBeenCalledTimes(1);
    expect(sparkFrom).toHaveBeenCalledWith(screen.getByRole("button", { name: /🎉/ }));

    // A new one of ours, from the picker.
    rerender(view([{ emoji: "👍", count: 1, users: ["me"] }, { emoji: "🎉", count: 2, users: ["bia", "me"] }, { emoji: "🔥", count: 1, users: ["me"] }]));
    expect(sparkFrom).toHaveBeenCalledTimes(2);
    expect(sparkFrom).toHaveBeenLastCalledWith(screen.getByRole("button", { name: /🔥/ }));

    // Removing ours, or someone else reacting: nothing.
    rerender(view([{ emoji: "🎉", count: 2, users: ["bia", "me"] }, { emoji: "🔥", count: 2, users: ["me", "bia"] }]));
    rerender(view([{ emoji: "🎉", count: 2, users: ["bia", "me"] }, { emoji: "🔥", count: 2, users: ["me", "bia"] }, { emoji: "😂", count: 1, users: ["bia"] }]));
    expect(sparkFrom).toHaveBeenCalledTimes(2);
  });
});
