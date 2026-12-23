import { describe, it, expect } from "vitest";
import {
  parseStarsCase,
  type StarsOrganizationInput,
  type OrganizationCanvas
} from "@cosmora/contracts";
import { learningExamples, networkDistances } from "../src/stars-case-recall.js";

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

describe("Stars learning from eligible cases", () => {
  const example = (
    source_work: string,
    result?: "worked" | "failed" | "unknown",
    hops = 2,
    score = 1,
    action = "Check prices"
  ) => ({
    score,
    entry: {
      source_work,
      author: hops ? "peer" : "self",
      hops,
      record: {
        action,
        situation: "Purchasing",
        outcome: "Observation",
        lesson: "Check currency",
        ...(result ? { result } : {})
      }
    }
  });
  it("never treats legacy approval as evidence of success", () => {
    expect(learningExamples([example("1")])[0]).toMatchObject({
      mentor_example: false,
      reports: { unknown: 1, worked: 0, assessment: "unconfirmed" }
    });
    expect(parseStarsCase(JSON.stringify(example("2", "worked").entry.record))?.result).toBe(
      "worked"
    );
    for (const result of ["true", 1, null, ["worked"], "other"])
      expect(parseStarsCase(JSON.stringify({ ...example("3").entry.record, result }))).toBeNull();
  });
  it("retains a warning when a newer success contradicts an earlier failure", () => {
    const positive = example("b", "worked");
    expect(
      learningExamples([positive, positive, example("a", "failed", 1, 1, " check  PRICES ")])
    ).toEqual([
      expect.objectContaining({
        source_work: "a",
        mentor_example: false,
        reports: { worked: 1, failed: 1, unknown: 0, assessment: "mixed" }
      })
    ]);
    expect(learningExamples([example("a", "failed")])[0]?.reports.assessment).toBe("caution");
  });
  it("offers a peer method only for a relevant unfamiliar approach", () => {
    const peer = example("1", "worked");
    expect(learningExamples([peer])[0]?.mentor_example).toBe(true);
    expect(learningExamples([peer, example("2", "worked", 0)])[0]?.mentor_example).toBe(false);
    expect(learningExamples([example("1", "worked", 2, 0)])[0]?.mentor_example).toBe(false);
    expect(
      learningExamples([
        peer,
        ...[2, 3, 4, 5].map((i) => example(String(i), "unknown", 0, i, String(i)))
      ]).map((m) => m.source_work)
    ).toEqual(["5", "4", "3"]);
  });
});
