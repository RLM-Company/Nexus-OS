import { expect, it } from "vitest";
import { canAdmitMedia, studioImageSlots } from "../src/media/image-studio-admission.js";

it("keeps legacy exclusive admission and limits explicit Studio jobs", () => {
  const a = { owner: "alice", studioImage: true };
  const b = { owner: "bob", studioImage: true };
  expect(studioImageSlots(undefined)).toBe(1);
  expect(() => studioImageSlots(5)).toThrow();
  expect(canAdmitMedia("alice", [a], 1, false, 4)).toBe(false);
  expect(canAdmitMedia("alice", [a], 1, true, 2)).toBe(true);
  expect(canAdmitMedia("alice", [a], 1, true, 1)).toBe(false);
  expect(canAdmitMedia("alice", [{ ...a, studioImage: false }], 1, true, 4)).toBe(false);
  expect(canAdmitMedia("alice", [a, b, b, b], 1, true, 4)).toBe(false);
  expect(canAdmitMedia("alice", [], 1, true, 4)).toBe(false);
});
