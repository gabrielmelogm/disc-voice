import { afterEach, describe, expect, it, vi } from "vitest";
import { api, cachedInvite, INVITE_PREVIEWS_MAX, sessionToken } from "./api";
import type { Invite } from "@noxxie/shared";

describe("cachedInvite", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    sessionToken.clear();
  });

  it("keeps only the most recently shown previews", async () => {
    const preview = vi.spyOn(api, "previewInvite").mockImplementation(code => Promise.resolve({ code } as unknown as Invite));
    await cachedInvite("first");
    for (let i = 0; i < INVITE_PREVIEWS_MAX - 1; i++) await cachedInvite(`code-${i}`);
    // Shown again: now the most recent, so the next one pushes out code-0.
    await cachedInvite("FIRST");
    await cachedInvite("one-more");
    expect(preview).toHaveBeenCalledTimes(INVITE_PREVIEWS_MAX + 1);

    await cachedInvite("first");
    expect(preview).toHaveBeenCalledTimes(INVITE_PREVIEWS_MAX + 1);
    await cachedInvite("code-0");
    expect(preview).toHaveBeenCalledTimes(INVITE_PREVIEWS_MAX + 2);
  });
});
