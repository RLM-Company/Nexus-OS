import { randomUUID } from "node:crypto";
import { openDatabase, ProjectStore, runMigrations } from "@cosmora/db";
import { expect, it } from "vitest";
import {
  compileCustomConnectorDraft,
  previewCustomConnectorDraft
} from "../src/integrations/custom-connector-draft.js";
import { planCustomConnectorRequest } from "../src/integrations/custom-connector-request.js";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";
import { CustomConnectorModeStore } from "../src/integrations/custom-connector-mode-store.js";
import {
  exportCustomConnectorPackage,
  previewCustomConnectorPackage
} from "../src/integrations/custom-connector-package.js";

const source = (choice: object = { type: "string", enum: ["new", "закрыт"] }) => ({
  connectorId: "orders",
  baseUrl: "https://service.example.com",
  document: JSON.stringify({
    openapi: "3.1.0",
    components: { schemas: { Choice: choice } },
    paths: {
      "/orders/{id}": {
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "integer", minimum: 0, maximum: 20 }
          },
          { name: "state", in: "query", schema: { $ref: "#/components/schemas/Choice" } }
        ],
        get: {},
        patch: {
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  additionalProperties: false,
                  required: ["amount", "states"],
                  properties: {
                    amount: { type: "number", minimum: -0.5, maximum: 0 },
                    states: { type: "array", items: { $ref: "#/components/schemas/Choice" } },
                    priority: { type: "integer", minimum: 1, maximum: 5, enum: [1, 3, 5] }
                  }
                }
              }
            }
          }
        }
      }
    }
  })
});
const args = {
  path: { id: 0 },
  query: { state: "new" },
  body: { amount: -0.5, priority: 3, states: ["new", "закрыт"] }
};

it("keeps typed bounds and choices through export and enforces them at every argument location", () => {
  const draft = compileCustomConnectorDraft(source());
  expect(draft.skipped).toEqual([]);
  const reopened = previewCustomConnectorPackage(
    JSON.stringify(exportCustomConnectorPackage(draft))
  ).draft;
  expect(reopened.operations).toEqual(draft.operations);
  const op = reopened.operations.find((item) => item.method === "PATCH")!;
  const plan = (input: unknown) => planCustomConnectorRequest(reopened, op.id, input);
  expect(plan(args).url).toBe("https://service.example.com/orders/0?state=new");
  expect(plan({ ...args, path: { id: 20 }, body: { ...args.body, amount: 0 } }).method).toBe(
    "PATCH"
  );
  for (const partial of [
    { path: { id: -1 } },
    { path: { id: 21 } },
    { query: { state: "closed" } },
    { body: { ...args.body, states: ["new", "bad"] } },
    { body: { ...args.body, amount: -0.51 } },
    { body: { ...args.body, amount: 0.1 } },
    { body: { ...args.body, priority: 2 } },
    { body: { ...args.body, priority: "3" } }
  ])
    expect(() => plan({ ...args, ...partial })).toThrow("CUSTOM_ARGUMENT_TYPE_INVALID");
});
it.each([
  { type: "number", minimum: 1, maximum: 0 },
  { type: "integer", minimum: 1.5 },
  { type: "string", maximum: 3 },
  { type: "number", minimum: "1" },
  { type: "string", enum: ["a", "a"] },
  { type: "number", enum: [1, "2"] },
  { type: "integer", enum: [1, 2], maximum: 1 },
  { type: "string", enum: ["a", "sk-private-fixture"] },
  { type: "string", enum: [] },
  { type: "string", enum: ["new", "arbitrary text"] },
  { type: "integer", enum: Array.from({ length: 33 }, (_, i) => i) },
  { type: "number", exclusiveMinimum: 0 }
])("blocks invalid or unsupported constraints %j without leaking values", (choice) => {
  const preview = previewCustomConnectorDraft(source(choice));
  expect(preview.operations).toHaveLength(0);
  expect(preview.compatibility.can_save).toBe(false);
  expect(JSON.stringify(preview)).not.toContain("private-fixture");
});
it("bounds expanded enums across repeated local references, including nested array items", () => {
  const values = Array.from({ length: 32 }, (_, i) => "choice_" + i + "x".repeat(32));
  const item = { $ref: "#/components/schemas/Choice" };
  const operation = {
    parameters: Array.from({ length: 7 }, (_, i) => ({
      name: "key" + i,
      in: "query",
      schema: item
    })),
    requestBody: {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            additionalProperties: false,
            properties: Object.fromEntries(
              Array.from({ length: 7 }, (_, i) => ["field" + i, { type: "array", items: item }])
            )
          }
        }
      }
    }
  };
  function preview(paths: object) {
    return previewCustomConnectorDraft({
      ...source(),
      document: JSON.stringify({
        openapi: "3.0.3",
        components: { schemas: { Choice: { type: "string", enum: values } } },
        paths
      })
    });
  }
  const overflow = preview({ "/orders": { post: operation } });
  expect(overflow.compatibility.can_save).toBe(false);
  expect(overflow.skipped[0]?.reason).toBe("CUSTOM_ENUM_EXPANSION_LIMIT");
  const many = preview(
    Object.fromEntries(
      Array.from({ length: 32 }, (_, i) => [
        "/orders" + i,
        { get: { parameters: operation.parameters } }
      ])
    )
  );
  expect(many.operations.length).toBeGreaterThan(0);
  expect(many.skipped[0]?.reason).toBe("CUSTOM_ENUM_EXPANSION_LIMIT");
  expect(many.compatibility.can_save).toBe(false);
});
it("enforces Swagger 2 parameters with no coercion", () => {
  const draft = compileCustomConnectorDraft({
    ...source(),
    document: JSON.stringify({
      swagger: "2.0",
      paths: {
        "/jobs": {
          get: {
            parameters: [
              { name: "page", in: "query", type: "integer", minimum: 1, maximum: 8 },
              { name: "done", in: "query", type: "boolean", enum: [false, true] }
            ]
          }
        }
      }
    })
  });
  const plan = (page: number, done: unknown) =>
    planCustomConnectorRequest(draft, draft.operations[0]!.id, { query: { page, done } });
  expect(plan(1, false).url).toContain("done=false");
  expect(() => plan(0, false)).toThrow();
  expect(() => plan(8, "false")).toThrow();
});
it("orders only scoped proposal tools, validates both alternatives and fences revocation", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const ownerId = "owner-a";
    const scope = {
      ownerId,
      projectId: new ProjectStore(db.sqlite).createEmptyProject(
        "fixture",
        "Orders",
        ownerId,
        "ACTIVE"
      ).id
    };
    const saved = new CustomConnectorStore(db.sqlite);
    const draft = compileCustomConnectorDraft(source());
    saved.save(scope, source(), 0, draft.draft_sha256);
    const store = new CustomConnectorModeStore(db.sqlite, saved);
    const grant = store.configure(scope, "orders", {
      mode: "stars",
      subject_id: "job-1",
      revision: 1,
      draft_sha256: draft.draft_sha256,
      operations: draft.operations.map((op) => op.id),
      expected_generation: null,
      lifetime_seconds: 60
    });
    let authorized = true;
    store.setStarsAuthority((_, subject) => authorized && subject === "job-1");
    const tools = (task: string, subject = "job-1") =>
      store.tools(scope, "stars", () => true, subject, task);
    const ordered = tools("Измени заказ 8");
    const patch = ordered[0]!;
    authorized = false;
    expect(tools("Измени заказ 8")).toEqual([]);
    expect(patch.active?.()).toBe(false);
    await expect(patch.invoke({}, "revoked")).rejects.toThrow("CUSTOM_MODE_CHANGED");
    authorized = true;
    expect(patch.definition.function.description).toContain("PATCH /orders");
    expect(tools("Покажи заказ 8")[0]!.definition.function.description).toContain("GET /orders");
    expect(ordered).toHaveLength(2);
    expect(tools("Покажи заказ", "job-2")).toEqual([]);
    expect(patch.definition.function.parameters).toMatchObject({
      properties: {
        query: { properties: { state: { enum: ["new", "закрыт"] } } },
        path: { properties: { id: { minimum: 0, maximum: 20 } } },
        body: { properties: { amount: { minimum: -0.5, maximum: 0 } } },
        alternative_body: { properties: { priority: { enum: [1, 3, 5] } } }
      }
    });
    await expect(async () =>
      patch.invoke({ ...args, alternative_body: { ...args.body, amount: 1 } }, randomUUID())
    ).rejects.toThrow("CUSTOM_ARGUMENT_TYPE_INVALID");
    expect(store.proposals(scope)).toHaveLength(0);
    expect(await patch.invoke(args, randomUUID())).toMatchObject({ external_dispatched: false });
    store.revoke(scope, grant.generation);
    expect(tools("Измени заказ")).toEqual([]);
    await expect(patch.invoke(args, randomUUID())).rejects.toThrow("CUSTOM_MODE_CHANGED");
  } finally {
    db.close();
  }
});
