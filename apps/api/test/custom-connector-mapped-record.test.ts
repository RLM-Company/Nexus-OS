import { expect, it } from "vitest";
import { recordIdPath, recordMapping } from "@cosmora/core/connector-records";
import {
  compileCustomConnectorDraft,
  previewCustomConnectorDraft
} from "../src/integrations/custom-connector-draft.js";
import {
  createdRecordId,
  createdRecordRead,
  recordFields,
  sameRecord
} from "../src/integrations/custom-connector-created-record.js";
import {
  exportCustomConnectorPackage,
  previewCustomConnectorPackage
} from "../src/integrations/custom-connector-package.js";

const mapping = { parameter: "ticketId", created_id: "data.id", read_id: "result.ticketId" };
function source(
  setting: unknown = mapping,
  extra: Record<string, unknown> = {},
  reader: Record<string, unknown> = {}
) {
  return {
    connectorId: "tickets",
    baseUrl: "https://service.example.com",
    document: JSON.stringify({
      openapi: "3.0.3",
      paths: {
        "/v1/tickets": {
          post: {
            ...(setting === false ? {} : { "x-kosmora-readback": setting }),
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
        "/v1/tickets/{ticketId}": {
          get: {
            parameters: [
              { name: "ticketId", in: "path", required: true, schema: { type: "string" } }
            ],
            ...reader
          }
        },
        ...extra
      }
    })
  };
}
it("offers an alias in preview without changing previously approved operations", () => {
  const plain = compileCustomConnectorDraft(source(false));
  const preview = previewCustomConnectorDraft(source(false));
  const [write, get] = plain.operations;
  expect(preview.draft_sha256).toBe(plain.draft_sha256);
  expect(preview.record_readers).toEqual([
    { operation_id: write!.id, read_operation_id: get!.id, parameter: "ticketId" }
  ]);
  expect(plain).not.toHaveProperty("record_readers");
  expect(createdRecordRead(plain, write!.id)).toBeUndefined();
  const draft = compileCustomConnectorDraft(source());
  expect(draft.draft_sha256).not.toBe(plain.draft_sha256);
  expect(draft.operations[0]?.record_readback).toEqual(mapping);
  expect(createdRecordRead(draft, write!.id)).toEqual({
    id: get!.id,
    parameter: "ticketId",
    numeric: false,
    mapping
  });
  expect(createdRecordRead(draft, get!.id)).toBeUndefined();
  const pkg = exportCustomConnectorPackage(draft);
  expect(JSON.parse(pkg.document)).toMatchObject({
    paths: { "/v1/tickets": { post: { "x-kosmora-readback": mapping } } }
  });
  const imported = previewCustomConnectorPackage(JSON.stringify(pkg));
  expect(imported.execution_enabled).toBe(false);
  expect(imported.draft.operations).toEqual(draft.operations);
  expect(
    previewCustomConnectorDraft(source({ ...mapping, read_id: "output.uuid" })).draft_sha256
  ).not.toBe(draft.draft_sha256);
});

it.each([
  "data.result.order.id",
  "id",
  "data.order_id",
  "data.item-uuid",
  "data.identifier",
  "payload.UUID",
  "itemID"
])("permits a bounded ID path %s", (path) => {
  expect(recordIdPath(path)).toBe(true);
});

it.each([
  "a.b.c.d.id",
  "data..id",
  "data[0].id",
  "data.link",
  "data.__proto__.id",
  "constructor.id",
  "authToken.id",
  "data.secretId",
  "api_key.id",
  "$.result.id",
  "https://wrong.example/id",
  "dataset." + "a".repeat(90) + "Id"
])("refuses an unsafe mapping %s without echoing the field", (path) => {
  const candidate = { ...mapping, created_id: path };
  expect(recordMapping(candidate)).toBeUndefined();
  const report = previewCustomConnectorDraft(source(candidate));
  expect(report.compatibility.can_save).toBe(false);
  expect(report.skipped).toEqual([{ operation_index: 1, reason: "CUSTOM_RECORD_MAPPING_INVALID" }]);
  expect(report.record_readers).toBeUndefined();
  expect(JSON.stringify(report)).not.toContain(path);
});

it("does not accept URLs, malformed structures, extra options or a binding on GET", () => {
  for (const candidate of [
    null,
    [],
    [mapping],
    { ...mapping, url: "https://wrong.example" },
    { ...mapping, parameter: "session" },
    { ...mapping, parameter: "../ticket" },
    { ...mapping, created_id: 1 },
    { parameter: "ticketId", read_id: "id" }
  ]) {
    expect(recordMapping(candidate)).toBeUndefined();
    expect(previewCustomConnectorDraft(source(candidate)).compatibility.can_save).toBe(false);
  }
  expect(
    previewCustomConnectorDraft(source(false, {}, { "x-kosmora-readback": mapping })).compatibility
      .can_save
  ).toBe(false);
});
it("fails closed on a renamed parameter, ambiguous route or unsupported credentials", () => {
  for (const candidate of [
    source({ ...mapping, parameter: "orderId" }),
    source(mapping, { "/v1/tickets/latest": { get: {} } }),
    source(mapping, {
      "/{version}/tickets/{ref}": {
        get: {
          parameters: ["version", "ref"].map((name) => ({
            name,
            in: "path",
            required: true,
            schema: { type: "string" }
          }))
        }
      }
    }),
    source(mapping, {}, { security: [{ absent: [] }] }),
    { ...source(), baseUrl: "https://api.github.com" },
    { ...source(), baseUrl: "https://gitlab.com" }
  ]) {
    const preview = previewCustomConnectorDraft(candidate);
    expect(preview.compatibility.can_save).toBe(false);
    expect(preview.record_readers).toBeUndefined();
    expect(preview.skipped).toContainEqual({
      operation_index: 1,
      reason: "CUSTOM_RECORD_READER_MISSING"
    });
    expect(preview.operations.some((op) => op.method === "POST")).toBe(false);
  }
});

it.each([0, 24, "00024", "ORD-24"])(
  "checks typed ID %j and compares the selected record only",
  (id) => {
    const data = { id, name: "chosen" };
    const result = { ticketId: id, name: "chosen" };
    const created = { name: "unrelated", data };
    const read = { result, name: "unrelated" };
    expect(createdRecordId(201, created, false, "{}", mapping)).toBe(id);
    expect(createdRecordId(201, created, true, "{}", mapping)).toBe(
      typeof id === "number" ? id : undefined
    );
    expect(createdRecordId(201, created, false, JSON.stringify({ data: { id } }), mapping)).toBe(
      id
    );
    expect(recordFields(created, id, mapping, "created")).toBe(data);
    expect(recordFields(read, id, mapping)).toBe(result);
    expect(sameRecord(200, read, id, mapping)).toBe(true);
    expect(sameRecord(201, read, id, mapping)).toBe(false);
    expect(sameRecord(200, { ...read, id: "different" }, id, mapping)).toBe(false);
    expect(
      sameRecord(
        200,
        { result: { ticketId: typeof id === "number" ? String(id) : Number(id) } },
        id,
        mapping
      )
    ).toBe(false);
    expect(sameRecord(200, { data: { id: "different" }, ...read }, id, mapping)).toBe(false);
    expect(
      createdRecordId(201, { ...created, result: { ticketId: "different" } }, false, "{}", mapping)
    ).toBeUndefined();
  }
);
it("does not offer a pair that a single grant cannot authorize", () => {
  for (const setting of [false, mapping]) {
    const input = source(setting, {}, { security: [{ privateRead: [] }] });
    input.document = JSON.stringify({
      ...JSON.parse(input.document),
      components: { securitySchemes: { privateRead: { type: "http", scheme: "bearer" } } }
    });
    const preview = previewCustomConnectorDraft(input);
    expect(preview.record_readers).toBeUndefined();
    expect(preview.compatibility.can_save).toBe(!setting);
    if (setting) expect(preview.skipped[0]?.reason).toBe("CUSTOM_RECORD_READER_MISSING");
  }
});

it("allows a path parameter to name an envelope without treating the object itself as an ID", () => {
  const shape = { parameter: "ticket", created_id: "ticket.id", read_id: "ticket.id" };
  const body = { ticket: { id: 42, name: "agent" } };
  expect(createdRecordId(201, body, true, JSON.stringify(body), shape)).toBe(42);
  expect(sameRecord(200, body, 42, shape)).toBe(true);
  expect(createdRecordId(201, body, true, '{"ticket":{"id":43}}', shape)).toBeUndefined();
});

it("never falls back to another ID or request on missing or conflicting fields", () => {
  const data = { id: 1 };
  for (const body of [
    { id: 1 },
    { data: [data] },
    { data: null },
    Object.create({ data }),
    { data: { id: "../other" } },
    { id: "1", data },
    { data: { id: 1, ticketId: 2 } },
    { data: { id: 1.2 } },
    { data: { id: null } }
  ]) {
    expect(createdRecordId(201, body, false, "{}", mapping)).toBeUndefined();
  }
  for (const sent of [
    { id: 2 },
    { ticketId: "1" },
    { data: { id: 2 } },
    { result: { ticketId: null } },
    [data]
  ]) {
    expect(createdRecordId(201, { data }, false, JSON.stringify(sent), mapping)).toBeUndefined();
  }
  expect(createdRecordId(200, { data }, false, "{}", mapping)).toBeUndefined();
  expect(createdRecordId(201, { data }, false, "{}")).toBeUndefined();
});
