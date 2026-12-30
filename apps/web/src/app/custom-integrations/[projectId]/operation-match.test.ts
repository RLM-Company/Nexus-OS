import { expect, it } from "vitest";
import { orderConnectorTools } from "@cosmora/core/integrations-browser";
import { proposalCapacity, suggestActions } from "./operation-match";
import { revisionChanges } from "./revision-changes";
import type { Draft } from "./compatibility";

const ops = [
  ["GET", "/v1/orders"],
  ["GET", "/v1/orders/{id}"],
  ["PATCH", "/v1/orders/{id}"],
  ["DELETE", "/v1/orders/{id}"],
  ["POST", "/issues"],
  ["GET", "/issues"],
  ["POST", "/issues/{id}/comments"],
  ["GET", "/mail"]
].map(([method, path], i) => ({
  id: String(i),
  method: method!,
  path: path!,
  exact_auth: { kind: "none" as const },
  parameters: [],
  body: null
}));
it.each([
  ["Покажи список заказов", "0"],
  ["Найди заказ 42", "1"],
  ["Обнови заказ", "2"],
  ["Удалить заказ", "3"],
  ["Создай задачу", "4"],
  ["Только покажи задачи", "5"],
  ["Добавь комментарий к задаче", "6"],
  ["read my email", "7"],
  ["Change order", "2"]
])("ranks relevant operations for %s", (task, first) => {
  expect(suggestActions(ops, task)[0]?.id).toBe(first);
});
it("never recommends writes on negation and ignores unsupported authentication", () => {
  for (const task of [
    "Не удаляй заказ",
    "Read orders without update",
    "don't delete orders",
    "без изменений заказа"
  ])
    expect(suggestActions(ops, task).every((op) => op.method === "GET")).toBe(true);
  expect(suggestActions([{ ...ops[0]!, exact_auth: null }], "Show orders")).toEqual([]);
  expect(suggestActions(ops, "подготовь презентацию")).toEqual([]);
  expect(suggestActions(ops, "")).toEqual([]);
  const tools = ops.map((op) => ({ proposalTarget: op }));
  expect(orderConnectorTools(tools, "unknown")).toEqual(tools);
  const sorted = orderConnectorTools(tools, "создай задачу");
  expect(sorted[0]).toBe(tools[4]);
  expect(new Set(sorted)).toEqual(new Set(tools));
});
it("counts active grants from the same mode and assignment without counting the current replacement twice", () => {
  const grant = {
    mode: "stars",
    subject_id: "one",
    operations: ["a", "b"],
    available: true,
    connector_id: "crm"
  };
  const grants = [
    grant,
    { ...grant, connector_id: "archive", available: false },
    { ...grant, connector_id: "other" },
    { ...grant, mode: "work", connector_id: "work" },
    { ...grant, subject_id: "two", connector_id: "another" }
  ];
  const capacity = proposalCapacity(grants, "crm", "stars", "one");
  expect(capacity).toMatchObject({ previous: grant, used: 2, remaining: 6 });
  expect(capacity.others.map((x) => x.connector_id)).toEqual(["other"]);
  expect(proposalCapacity(grants, "crm", "chat", "").remaining).toBe(8);
});
it("detects removal, changed auth, bounds and added methods without inventing differences", () => {
  const old: Draft = {
    connector_id: "crm",
    base_url: "https://service.example.com",
    draft_sha256: "v1",
    operations: ops,
    skipped: [],
    execution_enabled: false
  };
  expect(revisionChanges(old, old)).toEqual([]);
  const result = revisionChanges(old, {
    ...old,
    operations: [
      { ...ops[0]!, exact_auth: { kind: "bearer" }, parameters: [{ name: "page", minimum: 1 }] },
      ...ops.slice(2),
      { ...ops[0]!, method: "POST" }
    ]
  });
  expect(result.map((r) => r.label)).toEqual([
    "GET /v1/orders · доступ, параметры",
    "Добавлено · POST /v1/orders",
    "Удалено · GET /v1/orders/{id}"
  ]);
});
