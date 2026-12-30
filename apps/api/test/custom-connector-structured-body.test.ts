import { randomUUID } from "node:crypto";
import { openDatabase, ProjectStore, runMigrations } from "@cosmora/db";
import { expect, it } from "vitest";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import {
  exportCustomConnectorPackage,
  previewCustomConnectorPackage
} from "../src/integrations/custom-connector-package.js";
import { planCustomConnectorRequest } from "../src/integrations/custom-connector-request.js";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";
import { CustomConnectorModeStore } from "../src/integrations/custom-connector-mode-store.js";

const string = { type: "string" };
const obj = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required
});
const array = (items: unknown) => ({ type: "array", items });
const item = obj({ sku: string, count: { type: "integer" }, tags: array(string) }, [
  "sku",
  "count"
]);
const lines = { ...array({ $ref: "#/components/schemas/Item" }), minItems: 1, maxItems: 3 };
const order = obj({ address: obj({ city: string }), lines });
const ref = { $ref: "#/components/schemas/Loop" };
function source(schema: unknown = order) {
  return {
    connectorId: "orders",
    baseUrl: "https://api.example.com/v1",
    document: JSON.stringify({
      openapi: "3.1.0",
      components: {
        schemas: {
          Item: { ...item, description: "ignored-note", example: { sku: "ignored-sample" } },
          Loop: obj({ child: ref })
        }
      },
      paths: {
        "/orders": {
          post: { requestBody: { required: true, content: { "application/json": { schema } } } }
        }
      }
    })
  };
}
const draft = compileCustomConnectorDraft(source());
const op = draft.operations[0]!.id;
const address = { city: "Казань" };
const row = { sku: "K-1", count: 2, tags: ["a", "b"] };
const payload = { lines: [row], address };
const plan = (body: unknown) => planCustomConnectorRequest(draft, op, { body });

it("resolves local object references, keeps lists ordered and round-trips closed fields without samples", () => {
  expect(draft.skipped).toEqual([]);
  expect(draft.operations[0]).toMatchObject({
    proposed_kind: "write",
    enabled: false,
    confirmation_required: true
  });
  const output = plan(payload);
  expect(output).toMatchObject({
    method: "POST",
    url: "https://api.example.com/v1/orders",
    confirmation_required: true
  });
  expect(output.body).toBe(
    JSON.stringify({ address, lines: [{ count: 2, sku: "K-1", tags: ["a", "b"] }] })
  );
  expect(plan({ address, lines: [{ count: 2, sku: "K-1", tags: ["a", "b"] }] })).toEqual(output);
  expect(plan({ address, lines: [{ ...row, tags: ["b", "a"] }] })).not.toEqual(output);
  const pkg = exportCustomConnectorPackage(draft);
  expect(pkg.document).not.toContain("ignored-");
  const imported = previewCustomConnectorPackage(JSON.stringify(pkg));
  expect(imported.draft.operations).toEqual(draft.operations);
  expect(imported.review_required).toBe(true);
  expect(exportCustomConnectorPackage(imported.draft)).toEqual(pkg);
});

it("exposes the full schema to the selected agent and keeps its proposal inert", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const project = new ProjectStore(db.sqlite).createEmptyProject(
      "test",
      "Orders",
      "owner-a",
      "ACTIVE"
    );
    const scope = { ownerId: "owner-a", projectId: project.id };
    const drafts = new CustomConnectorStore(db.sqlite);
    drafts.save(scope, source(), 0, draft.draft_sha256);
    const store = new CustomConnectorModeStore(db.sqlite, drafts);
    const grant = store.configure(scope, "orders", {
      mode: "chat",
      revision: 1,
      draft_sha256: draft.draft_sha256,
      operations: [op],
      expected_generation: null,
      lifetime_seconds: 60
    });
    const tool = store.tools(scope, "chat", () => true)[0]!;
    expect(tool.definition.function.parameters).toMatchObject({
      properties: {
        body: {
          additionalProperties: false,
          properties: {
            lines: {
              type: "array",
              minItems: 1,
              maxItems: 3,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["count", "sku"],
                properties: { tags: array(string) }
              }
            }
          }
        }
      }
    });
    const id = randomUUID();
    expect(await tool.invoke({ body: payload }, id)).toMatchObject({
      status: "PROPOSAL_ONLY",
      external_dispatched: false
    });
    expect(store.review(scope, grant.generation, id)).toMatchObject({
      plan: plan(payload),
      execution_authorized: false
    });
    expect(store.tools({ ...scope, ownerId: "other" }, "chat", () => true)).toEqual([]);
  } finally {
    db.close();
  }
});

it("rejects undeclared fields, invalid types, missing fields, sparse or oversize lists before transport", () => {
  for (const bad of [null, undefined, {}, [], new Date(), { ...address, foo: "bar" }])
    expect(() => plan({ ...payload, address: bad })).toThrow(/CUSTOM_ARGUMENT/);
  for (const rows of [
    [],
    Array(4).fill(row),
    Array(2),
    [null],
    [1],
    [row, { sku: "no-count" }],
    [{ ...row, extra: 1 }],
    [{ ...row, count: 2.1 }],
    [{ ...row, count: "2" }],
    [{ ...row, count: Infinity }],
    [{ ...row, tags: ["a", false] }],
    [{ ...row, tags: Array(101).fill("a") }],
    [{ ...row, tags: ["a\nb"] }],
    [{ ...row, tags: ["x".repeat(4097)] }],
    [JSON.parse('{"sku":"x","count":1,"__proto__":{}}')]
  ])
    expect(() => plan({ address, lines: rows })).toThrow(/CUSTOM_ARGUMENT/);
  expect(() =>
    plan({ address, lines: [{ ...row, tags: Array(20).fill("Я".repeat(2000)) }] })
  ).toThrow("CUSTOM_REQUEST_SIZE_LIMIT");
});

it("limits expanded data even when individual lists and wire size are small", () => {
  const table = compileCustomConnectorDraft(
    source(obj({ rows: array(obj({ cells: array({ type: "integer" }) })) }))
  );
  expect(() =>
    planCustomConnectorRequest(table, op, {
      body: { rows: Array(25).fill({ cells: Array(100).fill(1) }) }
    })
  ).toThrow("CUSTOM_REQUEST_SIZE_LIMIT");
});

it("rejects open and recursive shapes, ignored constraints, unsupported list forms and sensitive fields at any depth", () => {
  for (const invalid of [
    ref,
    { ...item, additionalProperties: true },
    obj({ access_token: string }),
    obj({ cookie: string }),
    { ...item, required: ["missing"] },
    { ...item, oneOf: [item] },
    { ...item, readOnly: true },
    { type: "array" },
    array(array(string)),
    array({ ...string, enum: ["x"] }),
    array({ ...string, format: "url" }),
    { ...lines, uniqueItems: true },
    { ...lines, maxItems: 0 },
    { ...lines, minItems: null },
    { ...lines, maxItems: 101 },
    { ...lines, maxItems: 1.5 },
    { ...lines, prefixItems: [string] },
    { ...lines, items: { $ref: "#/missing" } },
    obj(
      Object.fromEntries(
        Array.from({ length: 64 }, (_, i) => ["group" + i, { $ref: "#/components/schemas/Item" }])
      )
    )
  ]) {
    const result = compileCustomConnectorDraft(source(obj({ nested: invalid })));
    expect(result.operations).toEqual([]);
    expect(result.skipped).toHaveLength(1);
  }
  expect(() =>
    compileCustomConnectorDraft(source(obj({ rows: array({ $ref: "https://example.com/Item" }) })))
  ).toThrow("CUSTOM_SPEC_EXTERNAL_REFERENCE");
});

it("preserves the original flat field shape and query/GET restrictions", () => {
  const flat = compileCustomConnectorDraft(source(obj({ value: string })));
  expect(flat.operations[0]!.body?.fields).toStrictEqual([
    { name: "value", type: "string", required: true }
  ]);
  const input = source();
  const doc = JSON.parse(input.document) as {
    paths: { "/orders": { post: unknown; get?: unknown }; "/other"?: unknown };
  };
  doc.paths["/orders"].get = doc.paths["/orders"].post;
  doc.paths["/other"] = {
    get: { parameters: [{ in: "query", name: "tags", schema: array(string) }] }
  };
  const result = compileCustomConnectorDraft({ ...input, document: JSON.stringify(doc) });
  expect(result.operations.map((o) => o.method)).toEqual(["POST"]);
  expect(result.skipped).toHaveLength(2);
});
