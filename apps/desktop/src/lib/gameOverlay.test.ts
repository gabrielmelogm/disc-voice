import { describe, expect, it } from "vitest";
import type { VoiceParticipant } from "@noxxie/shared";
import type { VoiceState } from "./voice";
import { firstName, overlayPeople } from "./gameOverlay";

const participant = (peerId: string, id: string, name: string, extra: Partial<VoiceParticipant> = {}) =>
  ({ peerId, user: { id, name, avatar: null }, muted: false, deafened: false, screen: false, ...extra }) as unknown as VoiceParticipant;

describe("overlayPeople", () => {
  it("shows who speaks, is muted, live or silenced for us, in the room's order", () => {
    const state = {
      peerId: "p-me",
      participants: [
        participant("p-ana", "u-ana", "Ana Souza", { screen: true }),
        participant("p-me", "u-me", "Levi", { muted: false }),
        participant("p-carla", "u-carla", "Carla Mendes", { muted: true }),
      ],
      speaking: ["p-ana", "p-me"],
      muted: true,
      serverMuted: false,
      deafened: false,
      screen: "idle",
      voiceVolumes: { "u-carla": { volume: 1, muted: true } },
    } as unknown as VoiceState;
    const people = overlayPeople(state);
    expect(people.map(person => person.name)).toEqual(["Ana Souza", "Levi", "Carla Mendes"]);
    expect(people[0]).toMatchObject({ speaking: true, live: true, me: false, silenced: false });
    // Our own microphone switch answers before the server does.
    expect(people[1]).toMatchObject({ me: true, muted: true, speaking: true });
    expect(people[2]).toMatchObject({ muted: true, silenced: true, speaking: false });
  });
});

describe("firstName", () => {
  it("takes the first word", () => {
    expect(firstName("Ana Souza")).toBe("Ana");
    expect(firstName("  Levi ")).toBe("Levi");
  });
});
