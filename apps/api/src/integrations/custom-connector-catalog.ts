import { createHash } from "node:crypto";
import { previewCustomConnectorPackage } from "./custom-connector-package.js";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const idPattern = /^[a-z][a-z0-9_-]{0,47}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
type Entry = {
  id: string;
  version: number;
  title: string;
  summary: string;
  package_json: string;
};
const exact = (value: unknown, keys: string[]) => {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key))
  )
    throw Error("CUSTOM_CATALOG_INVALID");
  return value as Record<string, unknown>;
};

/** Operator-published, shared, read-only snapshot. An independent deployment
 * pin is required. No account data, URLs fetched, installation or authority
 * transfer. The pin is not a signature from a third-party publisher. */
export class CustomConnectorCatalog {
  private readonly entries = new Map<
    string,
    Entry & {
      package_sha256: string;
      connector_id: string;
      base_url: string;
      operation_count: number;
    }
  >();
  constructor(
    raw: string,
    readonly digest: string
  ) {
    if (!digestPattern.test(digest) || Buffer.byteLength(raw) > 120_000 || sha(raw) !== digest)
      throw Error("CUSTOM_CATALOG_DIGEST_MISMATCH");
    const manifest = exact(JSON.parse(raw) as unknown, ["format", "entries"]);
    if (
      manifest.format !== "kosmora.custom-catalog.v1" ||
      !Array.isArray(manifest.entries) ||
      manifest.entries.length > 64
    )
      throw Error("CUSTOM_CATALOG_INVALID");
    for (const entry of manifest.entries as unknown[]) {
      const row = exact(entry, ["id", "version", "title", "summary", "package_json"]);
      if (
        typeof row.id !== "string" ||
        !idPattern.test(row.id) ||
        this.entries.has(row.id) ||
        typeof row.version !== "number" ||
        !Number.isSafeInteger(row.version) ||
        row.version < 1 ||
        typeof row.title !== "string" ||
        !row.title.trim() ||
        row.title.length > 100 ||
        typeof row.summary !== "string" ||
        row.summary.length > 500 ||
        Array.from(row.title + row.summary).some(
          (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127
        ) ||
        typeof row.package_json !== "string"
      )
        throw Error("CUSTOM_CATALOG_INVALID");
      const preview = previewCustomConnectorPackage(row.package_json);
      this.entries.set(row.id, {
        id: row.id,
        version: row.version,
        title: row.title,
        summary: row.summary,
        package_json: row.package_json,
        package_sha256: preview.package_sha256,
        connector_id: preview.draft.connector_id,
        base_url: preview.draft.base_url,
        operation_count: preview.draft.operations.length
      });
    }
  }
  list() {
    return {
      available: true,
      catalog_sha256: this.digest,
      publication: "operator_reviewed_snapshot",
      publisher_verified: false,
      execution_enabled: false,
      items: [...this.entries.values()].map((entry) => ({
        id: entry.id,
        version: entry.version,
        title: entry.title,
        summary: entry.summary,
        package_sha256: entry.package_sha256,
        connector_id: entry.connector_id,
        base_url: entry.base_url,
        operation_count: entry.operation_count
      }))
    };
  }
  preview(id: string, version: number, digest: string, packageDigest: string) {
    const row = this.entries.get(id);
    if (
      !row ||
      row.version !== version ||
      digest !== this.digest ||
      packageDigest !== row.package_sha256
    )
      throw Error("CUSTOM_CATALOG_CHANGED");
    return {
      ...previewCustomConnectorPackage(row.package_json),
      catalog_sha256: this.digest,
      catalog_id: row.id,
      catalog_version: row.version
    };
  }
}
export function configuredCustomConnectorCatalog(env: NodeJS.ProcessEnv) {
  try {
    if (
      env.KOSMORA_CUSTOM_CATALOG_ENABLED !== "true" ||
      !env.KOSMORA_CUSTOM_CATALOG_JSON ||
      !env.KOSMORA_CUSTOM_CATALOG_SHA256
    )
      return undefined;
    return new CustomConnectorCatalog(
      env.KOSMORA_CUSTOM_CATALOG_JSON,
      env.KOSMORA_CUSTOM_CATALOG_SHA256
    );
  } catch {
    return undefined;
  }
}
