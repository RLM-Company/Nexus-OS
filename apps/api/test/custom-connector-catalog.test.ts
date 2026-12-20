import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import { exportCustomConnectorPackage } from "../src/integrations/custom-connector-package.js";
import {
  CustomConnectorCatalog,
  configuredCustomConnectorCatalog
} from "../src/integrations/custom-connector-catalog.js";

it("publishes an independently pinned read-only snapshot and refuses changed versions or packages", () => {
  const pkg = exportCustomConnectorPackage(
    compileCustomConnectorDraft({
      connectorId: "fixture",
      baseUrl: "https://api.example.com",
      document: JSON.stringify({ openapi: "3.0.3", paths: { "/contacts": { get: {} } } })
    })
  );
  const entry = {
    id: "crm",
    version: 1,
    title: "Fixture CRM",
    summary: "Synthetic catalog entry",
    package_json: JSON.stringify(pkg)
  };
  const raw = JSON.stringify({ format: "kosmora.custom-catalog.v1", entries: [entry] });
  const digest = createHash("sha256").update(raw).digest("hex");
  const catalog = new CustomConnectorCatalog(raw, digest);
  const list = catalog.list();
  expect(list.items).toHaveLength(1);
  expect(list.items[0]).not.toHaveProperty("package_json");
  expect(list.publisher_verified).toBe(false);
  expect(list.execution_enabled).toBe(false);
  expect(catalog.preview("crm", 1, digest, pkg.package_sha256)).toMatchObject({
    review_required: true,
    execution_enabled: false
  });
  expect(() => catalog.preview("crm", 2, digest, pkg.package_sha256)).toThrow(
    "CUSTOM_CATALOG_CHANGED"
  );
  expect(() => catalog.preview("crm", 1, digest, "a".repeat(64))).toThrow("CUSTOM_CATALOG_CHANGED");
  expect(() => new CustomConnectorCatalog(raw + " ", digest)).toThrow(
    "CUSTOM_CATALOG_DIGEST_MISMATCH"
  );
  expect(
    configuredCustomConnectorCatalog({
      KOSMORA_CUSTOM_CATALOG_JSON: raw,
      KOSMORA_CUSTOM_CATALOG_SHA256: digest
    })
  ).toBeUndefined();
  expect(
    configuredCustomConnectorCatalog({
      KOSMORA_CUSTOM_CATALOG_ENABLED: "true",
      KOSMORA_CUSTOM_CATALOG_JSON: raw,
      KOSMORA_CUSTOM_CATALOG_SHA256: digest
    })?.list()
  ).toEqual(list);
});
