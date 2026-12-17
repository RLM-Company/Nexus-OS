import { expect, it } from "vitest";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import { planCustomConnectorRequest } from "../src/integrations/custom-connector-request.js";
import {
  connectorCredentialHeaders,
  executeCustomHttpsRequest,
  selectPublicConnectorAddress
} from "../src/integrations/custom-connector-https.js";

const draft = compileCustomConnectorDraft({
  connectorId: "crm",
  baseUrl: "https://api.example.com/v1",
  document: JSON.stringify({
    openapi: "3.0.3",
    paths: {
      "/contacts/{id}": {
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        patch: {
          parameters: [{ name: "limit", in: "query", schema: { type: "integer" } }],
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
      }
    }
  })
});
const op = draft.operations[0]!;
const args = { path: { id: "contact-123" }, query: { limit: 3 }, body: { name: "Fixture" } };

it("plans only the reviewed operation with validated scalar arguments", () => {
  expect(planCustomConnectorRequest(draft, op.id, args)).toEqual({
    operation_id: op.id,
    method: "PATCH",
    url: "https://api.example.com/v1/contacts/contact-123?limit=3",
    body: '{"name":"Fixture"}',
    confirmation_required: true
  });
  expect(() => planCustomConnectorRequest(draft, op.id, { ...args, headers: {} })).toThrow(
    "CUSTOM_ARGUMENT_NOT_DECLARED"
  );
  expect(() =>
    planCustomConnectorRequest(draft, op.id, { ...args, query: { limit: "3" } })
  ).toThrow("CUSTOM_ARGUMENT_TYPE_INVALID");
  expect(() => planCustomConnectorRequest(draft, op.id, { ...args, body: {} })).toThrow(
    "CUSTOM_ARGUMENT_REQUIRED"
  );
  expect(() => planCustomConnectorRequest(draft, "unknown", args)).toThrow(
    "CUSTOM_OPERATION_NOT_FOUND"
  );
});

it("rejects path traversal, URL injection, encoded delimiters and query override", () => {
  for (const id of [
    "..",
    ".",
    "a/b",
    "a%2fb",
    "https://example.com",
    "//other.example",
    "a?b",
    "a#b",
    "é"
  ])
    expect(() => planCustomConnectorRequest(draft, op.id, { ...args, path: { id } })).toThrow(
      "CUSTOM_PATH_ARGUMENT_INVALID"
    );
  expect(() =>
    planCustomConnectorRequest(draft, op.id, { ...args, query: { _method: "DELETE" } })
  ).toThrow("CUSTOM_ARGUMENT_NOT_DECLARED");
});

it("rejects non-public and mixed DNS results without network traffic", () => {
  for (const address of [
    "0.0.0.0",
    "10.0.0.1",
    "127.1.1.1",
    "169.254.169.254",
    "168.63.129.16",
    "172.20.1.2",
    "192.168.1.1",
    "100.64.0.1",
    "198.18.0.1",
    "192.0.2.1",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "255.255.255.255"
  ])
    expect(() =>
      selectPublicConnectorAddress([
        { address: "8.8.8.8", family: 4 },
        { address, family: 4 }
      ])
    ).toThrow("CUSTOM_DESTINATION_NOT_PUBLIC");
  expect(() => selectPublicConnectorAddress([{ address: "::ffff:127.0.0.1", family: 6 }])).toThrow(
    "CUSTOM_DESTINATION_NOT_PUBLIC"
  );
  expect(selectPublicConnectorAddress([{ address: "8.8.8.8", family: 4 }])).toBe("8.8.8.8");
});

it("limits credential injection to explicit approved header kinds and rejects control characters", () => {
  expect(connectorCredentialHeaders({ kind: "none" })).toEqual({
    accept: "application/json",
    "user-agent": "Kosmora/1.0"
  });
  expect(connectorCredentialHeaders({ kind: "bearer", value: "fixture-value" })).toEqual({
    accept: "application/json",
    "user-agent": "Kosmora/1.0",
    authorization: "Bearer fixture-value"
  });
  expect(
    connectorCredentialHeaders({
      kind: "api_key",
      name: "X-Example-API-Key",
      value: "fixture-value"
    })
  ).toMatchObject({ "x-example-api-key": "fixture-value" });
  for (const name of [
    "Host",
    "User-Agent",
    "Authorization",
    "X-HTTP-Method-Override",
    "Cookie",
    "Content-Length"
  ])
    expect(() =>
      connectorCredentialHeaders({ kind: "api_key", name, value: "fixture-value" })
    ).toThrow("CUSTOM_CREDENTIAL_HEADER_UNSUPPORTED");
  expect(() => connectorCredentialHeaders({ kind: "bearer", value: "a\r\nb" })).toThrow(
    "CUSTOM_CREDENTIAL_INVALID"
  );
});

it("refuses a changed destination or revoked operation before DNS resolution", async () => {
  const plan = planCustomConnectorRequest(draft, op.id, args);
  const input = {
    plan,
    approvedBaseUrl: draft.base_url,
    credential: { kind: "none" as const },
    signal: new AbortController().signal,
    assertActive: () => {
      throw Error("CUSTOM_REVOKED");
    }
  };
  await expect(executeCustomHttpsRequest(input)).rejects.toThrow("CUSTOM_REVOKED");
  await expect(
    executeCustomHttpsRequest({
      ...input,
      plan: { ...plan, url: "https://other.example.com/v1/contacts/1" }
    })
  ).rejects.toThrow("CUSTOM_DESTINATION_NOT_APPROVED");
  await expect(
    executeCustomHttpsRequest({
      ...input,
      plan: { ...plan, url: "https://api.example.com/v10/contacts/1" }
    })
  ).rejects.toThrow("CUSTOM_DESTINATION_NOT_APPROVED");
});
