import { describe, expect, it } from "vitest";
import type { ContextMemoryBundle, ContextMemoryEvidence } from "@cosmora/contracts";
import { selectContextBundle } from "../src/context-memory.js";
const item = (
  reference: string,
  text: string,
  extra: Partial<ContextMemoryEvidence> = {}
): ContextMemoryEvidence => ({
  kind: "memory",
  reference,
  title: "Условие работы",
  text,
  source: null,
  memory_kind: "constraint",
  memory_scope: "project",
  memory_scope_id: "project-a",
  version: 1,
  excerpt_only: false,
  priority: true,
  ...extra
});
const bundle = (items: ContextMemoryEvidence[]): ContextMemoryBundle => ({
  format: "kosmora.context-memory.v1",
  target: { kind: "chat", id: "chat" },
  items,
  omitted: 0,
  priority_omitted: 0,
  bytes: 0,
  budget_bytes: 10000,
  retrieval: "lexical",
  matched_items: 0,
  answer_evidence: "absent"
});
describe("Memory v2", () => {
  it("keeps independent same-title records and only replaces the same stable identity", () => {
    const first = item("M:a", "Не меняй дизайн");
    const second = item("M:b", "Не удаляй базу", { memory_scope_id: "project-b" });
    const revision = item("M:a", "Не меняй дизайн и цвета", { version: 2 });
    const result = selectContextBundle(bundle([first, second, revision]), {
      owner: "owner",
      query: "Работа"
    })!;
    expect(result.items.map((x) => x.text)).toEqual(
      expect.arrayContaining([second.text, revision.text])
    );
    expect(result.items).toHaveLength(2);
    expect(result.bytes).toBe(Buffer.byteLength(JSON.stringify(result)));
  });
  it("keeps a granted preference without inventing answer evidence", () => {
    const preference = item("M:style", "Краткие ответы", {
      memory_kind: "preference",
      memory_scope: "personal",
      memory_scope_id: null,
      priority: false
    });
    const result = selectContextBundle(bundle([preference]), {
      owner: "owner",
      query: "Какой бюджет?"
    })!;
    expect(result.items).toHaveLength(1);
    expect(result.answer_evidence).toBe("absent");
    expect(result.matched_items).toBe(0);
  });
  it("retains different quotes with the same timestamp and independent source IDs", () => {
    const history = (reference: string, text: string) =>
      item(reference, text, {
        kind: "history",
        title: "2026-12-08T10:00:00Z",
        matched: true,
        priority: false
      });
    const result = selectContextBundle(
      bundle([history("H:g:a", "Первый факт"), history("H:g:b", "Второй факт")]),
      { owner: "owner", query: "факт" }
    )!;
    expect(result.items).toHaveLength(2);
    expect(result.matched_items).toBe(2);
    expect(result.bytes).toBe(Buffer.byteLength(JSON.stringify(result)));
  });
});
