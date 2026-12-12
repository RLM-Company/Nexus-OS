import { expect, it } from "vitest";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import {
  exportCustomConnectorPackage,
  previewCustomConnectorPackage
} from "../src/integrations/custom-connector-package.js";

const source = {
  connectorId: "crm",
  baseUrl: "https://api.example.com",
  document: JSON.stringify({
    openapi: "3.0.3",
    info: { description: "private-fixture-original-description" },
    components: { securitySchemes: { key: { type: "apiKey", in: "header", name: "X-API-Key" } } },
    security: [{ key: [] }],
    paths: {
      "/contacts/{id}": {
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        get: { security: [] },
        patch: {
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
};

it("exports losslessly normalized operations and requires new review on import", () => {
  const draft = compileCustomConnectorDraft(source);
  const pkg = exportCustomConnectorPackage(draft);
  expect(pkg).toEqual(exportCustomConnectorPackage(draft));
  expect(JSON.stringify(pkg)).not.toContain("private-fixture-original-description");
  const imported = previewCustomConnectorPackage(JSON.stringify(pkg));
  expect(imported.draft.operations).toEqual(draft.operations);
  expect(imported.draft.execution_enabled).toBe(false);
  expect(imported.publisher_verified).toBe(false);
  expect(imported.review_required).toBe(true);
  expect(exportCustomConnectorPackage(imported.draft)).toEqual(pkg);
  expect(() =>
    previewCustomConnectorPackage(JSON.stringify({ ...pkg, base_url: "https://other.example.com" }))
  ).toThrow("CUSTOM_PACKAGE_DIGEST_MISMATCH");
  for (const extra of [{ executable: true }, { credentials: "fixture" }, { owner_id: "owner-b" }])
    expect(() => previewCustomConnectorPackage(JSON.stringify({ ...pkg, ...extra }))).toThrow(
      "CUSTOM_PACKAGE_INVALID"
    );
});

it("refuses exports with unsupported authentication or skipped operations", () => {
  const spec = JSON.parse(source.document) as {
    security: unknown[];
    paths: Record<string, unknown>;
  };
  spec.security.push({});
  const ambiguous = compileCustomConnectorDraft({ ...source, document: JSON.stringify(spec) });
  expect(() => exportCustomConnectorPackage(ambiguous)).toThrow("CUSTOM_PACKAGE_SOURCE_REQUIRED");
  spec.security = [];
  spec.paths["/unknown"] = { options: {} };
  const skipped = compileCustomConnectorDraft({ ...source, document: JSON.stringify(spec) });
  expect(() => exportCustomConnectorPackage(skipped)).toThrow("CUSTOM_PACKAGE_SOURCE_REQUIRED");
});
