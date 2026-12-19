import { createHash } from "node:crypto";
import { compileCustomConnectorDraft } from "./custom-connector-draft.js";
import type { CustomConnectorDraft } from "./custom-connector-store.js";
import { canonicalIntegrationArguments } from "../integration-request-key.js";

const digest = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(canonicalIntegrationArguments(value)))
    .digest("hex");
const format = "kosmora.custom-connector-package.v1" as const;
type PackageBody = {
  format: typeof format;
  connector_id: string;
  base_url: string;
  document: string;
  executable: false;
};

/** Reconstruct only the lossless, unambiguous supported subset. Never package
 * credentials, policy state, owner/project identifiers, or a runnable grant. */
export function exportCustomConnectorPackage(draft: CustomConnectorDraft) {
  if (!draft.operations.length || draft.skipped.length)
    throw Error("CUSTOM_PACKAGE_SOURCE_REQUIRED");
  const paths: Record<string, Record<string, unknown>> = Object.create(null) as Record<
    string,
    Record<string, unknown>
  >;
  const securitySchemes: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const op of draft.operations) {
    if (!op.exact_auth) throw Error("CUSTOM_PACKAGE_SOURCE_REQUIRED");
    let security: Array<Record<string, string[]>> = [];
    if (op.exact_auth.kind !== "none") {
      const scheme =
        op.exact_auth.kind === "bearer"
          ? { type: "http", scheme: "bearer" }
          : op.exact_auth.kind === "oauth2"
            ? {
                type: "oauth2",
                flows: {
                  authorizationCode: {
                    authorizationUrl: op.exact_auth.authorization_url,
                    tokenUrl: op.exact_auth.token_url,
                    scopes: Object.fromEntries(
                      op.exact_auth.scopes.map((scope) => [scope, "Requires owner review"])
                    )
                  }
                }
              }
            : { type: "apiKey", in: "header", name: op.exact_auth.name };
      const key = "auth_" + digest(scheme).slice(0, 24);
      securitySchemes[key] = scheme;
      security = [{ [key]: op.exact_auth.kind === "oauth2" ? op.exact_auth.scopes : [] }];
    }
    const item =
      paths[op.path] ?? (paths[op.path] = Object.create(null) as Record<string, unknown>);
    item[op.method.toLowerCase()] = {
      security,
      parameters: op.parameters.map((param) => ({
        name: param.name,
        in: param.location,
        required: param.required,
        schema: { type: param.type }
      })),
      ...(op.body
        ? {
            requestBody: {
              required: op.body.required,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    additionalProperties: false,
                    required: op.body.fields
                      .filter((field) => field.required)
                      .map((field) => field.name),
                    properties: Object.fromEntries(
                      op.body.fields.map((field) => [field.name, { type: field.type }])
                    )
                  }
                }
              }
            }
          }
        : {}),
      responses: { "200": { description: "Response requires review against source API" } }
    };
  }
  const document = JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Kosmora portable connector", version: "1.0.0" },
    paths,
    components: { securitySchemes }
  });
  const body: PackageBody = {
    format,
    connector_id: draft.connector_id,
    base_url: draft.base_url,
    document,
    executable: false
  };
  const recompiled = compileCustomConnectorDraft({
    connectorId: body.connector_id,
    baseUrl: body.base_url,
    document
  });
  if (recompiled.skipped.length || digest(recompiled.operations) !== digest(draft.operations))
    throw Error("CUSTOM_PACKAGE_SOURCE_REQUIRED");
  return { ...body, package_sha256: digest(body) };
}

/** Package digests detect accidental corruption only, not a trusted publisher.
 * Always recompile, and require a new explicit review before storing. */
export function previewCustomConnectorPackage(raw: string) {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > 512_000)
    throw Error("CUSTOM_PACKAGE_INVALID");
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw Error("CUSTOM_PACKAGE_INVALID");
  const value = parsed as Record<string, unknown>;
  const keys = ["format", "connector_id", "base_url", "document", "executable", "package_sha256"];
  if (
    Object.keys(value).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key)) ||
    value.format !== format ||
    value.executable !== false ||
    typeof value.connector_id !== "string" ||
    typeof value.base_url !== "string" ||
    typeof value.document !== "string" ||
    typeof value.package_sha256 !== "string"
  )
    throw Error("CUSTOM_PACKAGE_INVALID");
  const body: PackageBody = {
    format,
    connector_id: value.connector_id,
    base_url: value.base_url,
    document: value.document,
    executable: false
  };
  if (digest(body) !== value.package_sha256) throw Error("CUSTOM_PACKAGE_DIGEST_MISMATCH");
  const draft = compileCustomConnectorDraft({
    connectorId: body.connector_id,
    baseUrl: body.base_url,
    document: body.document
  });
  // Only accept the exact deterministic package representation that our
  // exporter can reproduce. No arbitrary description, executable extension,
  // remote references, credentials or unsupported auth can be imported here.
  const canonical = exportCustomConnectorPackage(draft);
  if (canonical.package_sha256 !== value.package_sha256) throw Error("CUSTOM_PACKAGE_INVALID");
  return {
    draft,
    document: body.document,
    package_sha256: value.package_sha256,
    publisher_verified: false,
    review_required: true,
    execution_enabled: false
  };
}
