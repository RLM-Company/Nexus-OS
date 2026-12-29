import { describe, it, expect } from "vitest";
import {
  parseStarsCase,
  type StarsOrganizationInput,
  type OrganizationCanvas
} from "@cosmora/contracts";
import { caseRelevance, learningExamples, networkDistances } from "../src/stars-case-recall.js";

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
  it("matches the selected chat subject, not the wrapper or a partial word", () => {
    const relevance = caseRelevance("Ответь на сообщение №5. Создай reply.md", [
      "Проверь НДС и ＡＰＩ"
    ]);
    expect(relevance({ situation: "ндс", action: "API" })).toBe(2);
    expect(relevance({ situation: "Ответь на сообщение", action: "Создай reply.md" })).toBe(0);
    expect(relevance({ situation: "capitals", action: "индс" })).toBe(0);
    expect(caseRelevance("Tax totals", [])({ situation: "PreTax", action: "Taxable" })).toBe(0);
  });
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
  it("retains a matching alternative even when a stronger unrelated match filled the third slot", () => {
    const warning = example("failure", "failed", 0, 6, "Guess");
    const alternate = example("solution", "worked", 2, 1, "Verify");
    alternate.entry.record.situation = " PURCHASING  ";
    const selected = learningExamples([
      warning,
      example("other", "unknown", 1, 5, "Check"),
      example("third", "unknown", 1, 4, "Review"),
      alternate
    ]);
    expect(selected.map((x) => x.source_work)).toEqual(["failure", "other", "solution"]);
    expect(selected[0]).toMatchObject({
      approach: "compare_alternative",
      alternative_source: "solution"
    });
    expect(selected[2]?.approach).toBe("adapt_and_verify");
  });
  it("does not turn irrelevant, mixed or different situations into recommendations", () => {
    const other = example("other", "worked", 1, 3, "Recalculate");
    other.entry.record.situation = "Shipping";
    const matches = learningExamples([
      example("warning", "failed", 0, 5),
      example("mixed", "worked", 1, 4),
      other,
      example("irrelevant", "worked", 1, 0, "Verify")
    ]);
    expect(matches.map((x) => x.source_work)).toEqual(["warning", "other"]);
    expect(matches[0]?.approach).toBe("test_assumptions");
    expect(matches[0]).not.toHaveProperty("alternative_source");
    expect(learningExamples([example("none", "worked", 0, 0)])).toEqual([]);
  });
  it("keeps a warning when positive peer examples would fill the prompt", () => {
    const selected = learningExamples([
      example("a", "worked"),
      example("b", "worked", 1, 1, "audit"),
      example("c", "worked", 1, 1, "review"),
      example("d", "failed", 0, 1, "guess")
    ]);
    expect(selected).toHaveLength(3);
    const warning = selected.find((item) => item.source_work === "d");
    expect(warning?.approach).toBe("compare_alternative");
    expect(selected.some((item) => item.source_work === warning?.alternative_source)).toBe(true);
  });
  it("continues past an unrelated warning and keeps the top ranked item", () => {
    const first = example("first", "failed", 0, 6);
    first.entry.record.situation = "Shipping";
    const selected = learningExamples([
      first,
      example("second", "failed", 1, 4),
      example("third", "unknown", 1, 3, "audit"),
      example("fourth", "worked", 1, 2, "verify")
    ]);
    expect(selected.map((x) => x.source_work)).toEqual(["first", "second", "fourth"]);
    expect(selected[1]?.alternative_source).toBe("fourth");
  });
  it("offers a peer method only for a relevant unfamiliar approach", () => {
    const peer = example("1", "worked");
    expect(learningExamples([peer])[0]?.mentor_example).toBe(true);
    expect(learningExamples([peer, example("2", "worked", 0)])[0]?.mentor_example).toBe(false);
    expect(learningExamples([example("1", "worked", 2, 0)])).toEqual([]);
    expect(
      learningExamples([
        peer,
        ...[2, 3, 4, 5].map((i) => example(String(i), "unknown", 0, i, String(i)))
      ]).map((m) => m.source_work)
    ).toEqual(["5", "4", "3"]);
  });
});
