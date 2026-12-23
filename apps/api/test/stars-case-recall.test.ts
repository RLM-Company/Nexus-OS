import { describe, it, expect } from "vitest";
import {
  parseStarsCase,
  type StarsOrganizationInput,
  type OrganizationCanvas
} from "@cosmora/contracts";
import { networkDistances } from "../src/stars-case-recall.js";

describe("Stars case retrieval", () => {
  const allowed = new Set(["a", "b", "c", "d", "e", "f"]);
  const input = {
    participants: [...allowed].map((id) => ({ id, kind: "agent" })),
    assignments: [
      { id: "manager", participant_id: "c" },
      { id: "report", participant_id: "d", manager_assignment_id: "manager" }
    ]
  } as StarsOrganizationInput;
  const graph = {
    edges: [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
      { from: "c", to: "a" }
    ],
    nodes: [{ participant_id: "e", satellite_of: "d" }]
  } as OrganizationCanvas;
  it("finds shortest paths in cycles, through managers and satellites, in either direction", () => {
    expect(Object.fromEntries(networkDistances("a", input, graph, allowed))).toEqual({
      a: 0,
      b: 1,
      c: 1,
      d: 2,
      e: 3
    });
    expect(networkDistances("e", input, graph, allowed).get("b")).toBe(3);
    expect(networkDistances("a", input, graph, new Set(["a", "b", "d", "e"])).has("e")).toBe(false);
  });
  it.each([{ archived: true }, { status: "paused" }, { kind: "human" }])(
    "excludes unavailable bridges %j",
    (state) => {
      const changed = {
        ...input,
        participants: input.participants.map((p) => (p.id === "c" ? { ...p, ...state } : p))
      } as StarsOrganizationInput;
      expect([...networkDistances("a", changed, graph, allowed).keys()]).toEqual(["a", "b"]);
    }
  );
  it("only accepts bounded structured summaries without contact details or credentials", () => {
    const record = {
      situation: "delivery",
      action: "check",
      outcome: "late",
      lesson: "allow time"
    };
    expect(parseStarsCase(JSON.stringify(record))).toEqual(record);
    expect(parseStarsCase(JSON.stringify({ ...record, private: "text" }))).toBeNull();
    for (const lesson of [
      "",
      "a".repeat(361),
      "https://example.test",
      "a@example.test",
      "token: synthetic",
      "a\nb",
      4
    ])
      expect(parseStarsCase(JSON.stringify({ ...record, lesson }))).toBeNull();
  });
});
