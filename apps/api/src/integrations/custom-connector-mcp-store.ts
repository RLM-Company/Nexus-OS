import { createHash, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import type { CustomConnectorStore, CustomScope } from "./custom-connector-store.js";
import type { CustomCredentialCipher } from "./custom-connector-credentials.js";
import { boundMcpCatalogDigest, validateBoundMcpCatalog } from "../mcp-bound-catalog.js";

export type McpVersion = { generation: string; revision: number };
type Row = {
  connector_id: string;
  endpoint: string;
  generation: string;
  revision: number;
  bearer_ciphertext: string | null;
  catalog_json: string | null;
  approved_json: string;
  expires_at: number;
  max_calls: number;
  calls_admitted: number;
};
export const mcpHash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const idPattern = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u;
const namePattern = /^[A-Za-z0-9_.-]{1,128}$/u;

export function customMcpEndpoint(raw: string) {
  const url = new URL(raw);
  if (
    raw.length > 512 ||
    /[\s\\%?#]/u.test(raw) ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !url.hostname.includes(".") ||
    isIP(url.hostname.replace(/^\[|\]$/gu, "")) ||
    /(?:^|\.)(?:localhost|local|internal|home|lan|test|onion)\.?$/iu.test(url.hostname) ||
    !/^\/(?:[A-Za-z0-9_.-]+\/?)*$/u.test(url.pathname) ||
    /(?:^|\/)\.{1,2}(?:\/|$)/u.test(raw.slice("https://".length))
  )
    throw Error("CUSTOM_MCP_ENDPOINT_INVALID");
  return url.href;
}

function names(raw: unknown, limit: number) {
  if (
    !Array.isArray(raw) ||
    raw.length > limit ||
    raw.some((item: unknown) => typeof item !== "string" || !namePattern.test(item)) ||
    new Set(raw).size !== raw.length
  )
    throw Error("CUSTOM_MCP_CATALOG_INVALID");
  return [...(raw as string[])].sort();
}

export class CustomMcpStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly drafts: CustomConnectorStore,
    private readonly cipher: CustomCredentialCipher,
    private readonly now = Date.now
  ) {}

  private tx<T>(scope: CustomScope, fn: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.drafts.assertScope(scope);
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private find(scope: CustomScope, id: string) {
    if (!idPattern.test(id)) throw Error("CUSTOM_MCP_ID_INVALID");
    return this.db
      .prepare(
        "SELECT * FROM kosmora_custom_mcp_connections WHERE owner_id=? AND project_id=? AND connector_id=?"
      )
      .get(scope.ownerId, scope.projectId, id) as Row | undefined;
  }

  private public(row: Row) {
    const raw: unknown = row.catalog_json === null ? null : JSON.parse(row.catalog_json);
    // Previous name-only catalogs cannot authorize schema-bound calls.
    const bound = raw === null || Array.isArray(raw) ? null : validateBoundMcpCatalog(raw);
    const catalog = bound ? bound.tools.map((tool) => tool.name) : null;
    return {
      connector_id: row.connector_id,
      endpoint: row.endpoint,
      generation: row.generation,
      revision: row.revision,
      catalog,
      catalog_schema: bound,
      catalog_bound_digest: bound ? boundMcpCatalogDigest(bound) : null,
      catalog_sha256: bound
        ? mcpHash([row.generation, row.revision, boundMcpCatalogDigest(bound)])
        : null,
      approved_tools: bound ? names(JSON.parse(row.approved_json), 32) : [],
      expires_at: row.expires_at,
      max_calls: row.max_calls,
      calls_admitted: row.calls_admitted,
      credential_configured: row.bearer_ciphertext !== null,
      available: row.expires_at > this.now() && row.calls_admitted < row.max_calls
    };
  }

  private secretScope(
    scope: CustomScope,
    row: Pick<Row, "connector_id" | "endpoint" | "generation">
  ) {
    return {
      ...scope,
      connectorId: "mcp:" + row.connector_id,
      revision: 1,
      draftSha256: mcpHash([row.endpoint, row.generation]),
      baseUrl: row.endpoint
    };
  }

  list(scope: CustomScope) {
    this.drafts.assertScope(scope);
    const rows = this.db
      .prepare(
        "SELECT * FROM kosmora_custom_mcp_connections WHERE owner_id=? AND project_id=? ORDER BY connector_id"
      )
      .all(scope.ownerId, scope.projectId) as Row[];
    return rows.map((row) => this.public(row));
  }

  read(scope: CustomScope, id: string) {
    this.drafts.assertScope(scope);
    const row = this.find(scope, id);
    if (!row) throw Error("CUSTOM_MCP_NOT_FOUND");
    return this.public(row);
  }

  save(
    scope: CustomScope,
    id: string,
    input: {
      endpoint: string;
      bearer: string | null;
      expected_generation: string | null;
      lifetime_seconds: number;
      max_calls: number;
    }
  ) {
    const endpoint = customMcpEndpoint(input.endpoint);
    if (
      !Number.isSafeInteger(input.lifetime_seconds) ||
      input.lifetime_seconds < 60 ||
      input.lifetime_seconds > 86400 ||
      !Number.isSafeInteger(input.max_calls) ||
      input.max_calls < 1 ||
      input.max_calls > 100
    )
      throw Error("CUSTOM_MCP_GRANT_INVALID");
    if (
      input.bearer !== null &&
      (typeof input.bearer !== "string" || !/^[\x21-\x7e]{1,4096}$/u.test(input.bearer))
    )
      throw Error("CUSTOM_MCP_CREDENTIAL_INVALID");
    return this.tx(scope, () => {
      const old = this.find(scope, id);
      if ((old?.generation ?? null) !== input.expected_generation)
        throw Error("CUSTOM_MCP_CHANGED");
      const total = this.db
        .prepare("SELECT COUNT(*) n FROM kosmora_custom_mcp_connections WHERE owner_id=?")
        .get(scope.ownerId) as { n: number };
      if (!old && total.n >= 16) throw Error("CUSTOM_MCP_LIMIT");
      const generation = randomUUID();
      const sealed =
        input.bearer === null
          ? null
          : this.cipher.seal(this.secretScope(scope, { connector_id: id, endpoint, generation }), {
              kind: "bearer",
              value: input.bearer
            });
      this.db
        .prepare(
          "INSERT INTO kosmora_custom_mcp_connections(owner_id,project_id,connector_id,endpoint,generation,revision,bearer_ciphertext,catalog_json,approved_json,expires_at,max_calls,calls_admitted) VALUES(?,?,?,?,?,1,?,NULL,'[]',?,?,0) ON CONFLICT(owner_id,project_id,connector_id) DO UPDATE SET endpoint=excluded.endpoint,generation=excluded.generation,revision=1,bearer_ciphertext=excluded.bearer_ciphertext,catalog_json=NULL,approved_json='[]',expires_at=excluded.expires_at,max_calls=excluded.max_calls,calls_admitted=0"
        )
        .run(
          scope.ownerId,
          scope.projectId,
          id,
          endpoint,
          generation,
          sealed,
          this.now() + input.lifetime_seconds * 1000,
          input.max_calls
        );
      return this.read(scope, id);
    });
  }

  active(scope: CustomScope, id: string, version: McpVersion) {
    const value = this.read(scope, id);
    if (
      value.generation !== version.generation ||
      value.revision !== version.revision ||
      value.expires_at <= this.now()
    )
      throw Error("CUSTOM_MCP_CHANGED");
    return value;
  }

  admit(scope: CustomScope, id: string, version: McpVersion) {
    return this.tx(scope, () => {
      const value = this.active(scope, id, version);
      const row = this.find(scope, id)!;
      if (value.calls_admitted >= value.max_calls) throw Error("CUSTOM_MCP_LIMIT");
      const credential =
        row.bearer_ciphertext === null
          ? null
          : this.cipher.open(this.secretScope(scope, row), row.bearer_ciphertext);
      if (credential !== null && credential.kind !== "bearer")
        throw Error("CUSTOM_MCP_CREDENTIAL_INVALID");
      const changed = this.db
        .prepare(
          "UPDATE kosmora_custom_mcp_connections SET calls_admitted=calls_admitted+1 WHERE owner_id=? AND project_id=? AND connector_id=? AND generation=? AND revision=? AND calls_admitted<max_calls"
        )
        .run(scope.ownerId, scope.projectId, id, version.generation, version.revision).changes;
      if (changed !== 1) throw Error("CUSTOM_MCP_LIMIT");
      return { value, bearer: credential?.value };
    });
  }

  observe(scope: CustomScope, id: string, version: McpVersion, raw: unknown) {
    const catalog = validateBoundMcpCatalog(raw);
    return this.tx(scope, () => {
      this.active(scope, id, version);
      this.db
        .prepare(
          "UPDATE kosmora_custom_mcp_connections SET catalog_json=?,approved_json='[]',revision=revision+1 WHERE owner_id=? AND project_id=? AND connector_id=? AND generation=? AND revision=?"
        )
        .run(
          JSON.stringify(catalog),
          scope.ownerId,
          scope.projectId,
          id,
          version.generation,
          version.revision
        );
      return this.read(scope, id);
    });
  }

  approve(scope: CustomScope, id: string, version: McpVersion, sha: string, raw: unknown) {
    const selected = names(raw, 32);
    return this.tx(scope, () => {
      const value = this.active(scope, id, version);
      if (
        !value.catalog ||
        value.catalog_sha256 !== sha ||
        selected.some((tool) => !value.catalog!.includes(tool))
      )
        throw Error("CUSTOM_MCP_CATALOG_CHANGED");
      this.db
        .prepare(
          "UPDATE kosmora_custom_mcp_connections SET approved_json=?,revision=revision+1 WHERE owner_id=? AND project_id=? AND connector_id=? AND generation=? AND revision=?"
        )
        .run(
          JSON.stringify(selected),
          scope.ownerId,
          scope.projectId,
          id,
          version.generation,
          version.revision
        );
      return this.read(scope, id);
    });
  }

  revoke(scope: CustomScope, id: string, generation: string) {
    return this.tx(scope, () => {
      const value = this.read(scope, id);
      if (value.generation !== generation) throw Error("CUSTOM_MCP_CHANGED");
      this.db
        .prepare(
          "DELETE FROM kosmora_custom_mcp_connections WHERE owner_id=? AND project_id=? AND connector_id=? AND generation=?"
        )
        .run(scope.ownerId, scope.projectId, id, generation);
      return { connected: false };
    });
  }
}
