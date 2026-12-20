import { expect, it } from "vitest";
import {
  communicationWritePayload,
  isCommunicationPreferences,
  rebaseCommunicationPatch,
  type CommunicationPreferences
} from "./communication-settings-state";

const current: CommunicationPreferences = {
  version: 4,
  adaptive: true,
  address: "auto",
  tone: "auto",
  emoji: "auto",
  structure: "auto"
};

it("uses compare-and-swap version and preserves unrelated communication settings", () => {
  expect(communicationWritePayload(current, { tone: "friendly" })).toEqual({
    expected_version: 4,
    adaptive: true,
    address: "auto",
    tone: "friendly",
    emoji: "auto",
    structure: "auto"
  });
});

it("rebases only the user's intended field after a concurrent update", () => {
  const latest = { ...current, version: 5, address: "formal" as const, emoji: "none" as const };
  expect(rebaseCommunicationPatch(latest, { tone: "analytic" })).toEqual({
    ...latest,
    tone: "analytic"
  });
});

it("rejects malformed API state instead of rendering guessed defaults", () => {
  expect(isCommunicationPreferences(current)).toBe(true);
  expect(isCommunicationPreferences({ ...current, tone: "inject prompt" })).toBe(false);
  expect(isCommunicationPreferences({ ...current, version: -1 })).toBe(false);
  expect(isCommunicationPreferences(null)).toBe(false);
});
