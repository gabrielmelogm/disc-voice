import { describe, expect, it } from "vitest";
import { PERMISSIONS, type Role } from "@noxxie/shared";
import { accessOf, can, PERMISSION_OPTIONS } from "./roles";

const role = (id: string, permissions: number, position: number, everyone = false): Role =>
  ({ id, name: id, color: null, permissions, position, everyone });

describe("server permissions", () => {
  it("offers a toggle for every permission the API knows", () => {
    expect(PERMISSION_OPTIONS.map(option => option.id).sort()).toEqual(Object.keys(PERMISSIONS).sort());
  });

  it("lets only the owner and the roles chosen call people into a voice room", () => {
    const roles = [role("server", 8, 0, true), role("recepcao", PERMISSIONS.callMembers, 1)];
    expect(can(accessOf({ owner: true, roles: [] }, roles), "callMembers")).toBe(true);
    expect(can(accessOf({ owner: false, roles: [] }, roles), "callMembers")).toBe(false);
    expect(can(accessOf({ owner: false, roles: ["recepcao"] }, roles), "callMembers")).toBe(true);
    // Given to @everyone, everyone calls.
    const open = [role("server", 8 | PERMISSIONS.callMembers, 0, true)];
    expect(can(accessOf({ owner: false, roles: [] }, open), "callMembers")).toBe(true);
  });
});
