import { expect, it } from "vitest";
import type { CapabilityGrant } from "@cosmora/contracts";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import {
  createdRecordRead,
  createdRecordId,
  sameRecord
} from "../src/integrations/custom-connector-created-record.js";
import { supportsConnectorScope } from "../src/integrations/custom-connector-execution.js";

function pair(type: string, sibling = false) {
  const draft = compileCustomConnectorDraft({
    connectorId: "orders",
    baseUrl: "https://service.example.com",
    document: JSON.stringify({
      openapi: "3.0.3",
      paths: {
        "/v1/orders": {
          post: {
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    additionalProperties: false,
                    required: ["name"],
                    properties: { name: { type: "string" } }
                  }
                }
              }
            }
          }
        },
        "/v1/orders/{id}": {
          get: { parameters: [{ name: "id", in: "path", required: true, schema: { type } }] }
        },
        ...(sibling ? { "/v1/orders/latest": { get: {} } } : {})
      }
    })
  });
  const write = draft.operations.find((x) => x.method === "POST")!;
  const get = draft.operations.find((x) => x.method === "GET" && x.path.endsWith("{id}"))!;
  return { draft, write, get };
}

it.each(["string", "integer"])("selects just the declared %s ID reader", (type) => {
  const { draft, write, get } = pair(type);
  expect(createdRecordRead(draft, write.id)).toEqual({
    id: get.id,
    parameter: "id",
    numeric: type === "integer"
  });
  expect(createdRecordRead(draft, get.id)).toBeUndefined();
  for (const base_url of [
    "https://api.github.com/repos/a/b",
    "https://gitlab.com/api/v4/projects/724"
  ])
    expect(createdRecordRead({ ...draft, base_url }, write.id)).toBeUndefined();
  for (const candidate of [
    { ...get, path: "/v1/orders/{slug}" },
    { ...get, path: "/v2/orders/{id}" },
    {
      ...get,
      parameters: [
        ...get.parameters,
        { ...get.parameters[0]!, location: "query" as const, name: "view" }
      ]
    }
  ])
    expect(
      createdRecordRead({ ...draft, operations: [write, candidate] }, write.id)
    ).toBeUndefined();
});
it("refuses ambiguous reserved routes", () => {
  const { draft, write } = pair("string", true);
  expect(createdRecordRead(draft, write.id)).toBeUndefined();
});
it.each([0, 31, "00021", "order_2-7"])(
  "checks the original typed ID %j without conversion",
  (id) => {
    const record = { id, url: "https://unrelated.example" };
    expect(createdRecordId(201, record, false, "{}")).toBe(id);
    expect(createdRecordId(201, record, true, "{}")).toBe(typeof id === "number" ? id : undefined);
    expect(sameRecord(200, record, id)).toBe(true);
    expect(sameRecord(200, { id: typeof id === "number" ? String(id) : Number(id) }, id)).toBe(
      false
    );
    expect(sameRecord(202, record, id)).toBe(false);
    expect(sameRecord(200, {}, id)).toBe(false);
    expect(createdRecordId(201, record, false, '{"id":"other"}')).toBeUndefined();
    for (const status of [200, 202, 204, 409])
      expect(createdRecordId(status, record, false, "{}")).toBeUndefined();
  }
);
it.each([
  null,
  undefined,
  {},
  ["ok"],
  "",
  "../a",
  "x%2fy",
  "x?y",
  "x#y",
  "https://wrong.example",
  "x".repeat(129),
  -1,
  2.1,
  Number.MAX_SAFE_INTEGER + 1
])("never derives a read path from invalid ID %j", (id) => {
  expect(createdRecordId(201, { id }, false, "{}")).toBeUndefined();
});
it("only accepts private integration scope after the other authorities allow the reviewed call", () => {
  const caps: CapabilityGrant[] = [
    { capability_id: "integration.private.use", mode: "SCOPED", scope: [], conditions: [] },
    { capability_id: "workspace.write", mode: "AUTONOMOUS", scope: [], conditions: [] },
    { capability_id: "external.communicate", mode: "AUTONOMOUS", scope: [], conditions: [] }
  ];
  expect(supportsConnectorScope(caps)).toBe(true);
  expect(supportsConnectorScope(caps.slice(1))).toBe(false);
  for (const cap of caps) {
    for (const change of [
      { scope: ["other"] },
      { conditions: ["extra"] },
      { mode: "DENY" as const },
      { mode: "CONFIRM" as const },
      ...(cap.mode === "SCOPED" ? [] : [{ mode: "SCOPED" as const }])
    ]) {
      expect(
        supportsConnectorScope(
          caps.map((entry) => (entry === cap ? { ...entry, ...change } : entry))
        )
      ).toBe(false);
    }
  }
});
