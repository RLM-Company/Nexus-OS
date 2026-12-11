import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import { Type } from "typebox";

export type LegalDocument = {
  kind: "terms" | "privacy_notice";
  version: string;
  text: string;
  sha256: string;
};
const hash = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

export function parseSecurityAdmins(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  const values: unknown = JSON.parse(raw);
  if (
    !Array.isArray(values) ||
    !values.length ||
    values.length > 8 ||
    values.some(
      (value: unknown) => typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/u.test(value)
    ) ||
    new Set(values).size !== values.length
  )
    throw Error("INVALID_SECURITY_ADMINS");
  return values as string[];
}

/** Operator-approved text only. Repository drafts are never published implicitly. */
export function parseLegalDocuments(raw: string | undefined): LegalDocument[] {
  if (raw === undefined) return [];
  if (!raw || raw.length > 128000) throw Error("INVALID_LEGAL_DOCUMENTS");
  const values: unknown = JSON.parse(raw);
  if (!Array.isArray(values) || values.length !== 2) throw Error("INVALID_LEGAL_DOCUMENTS");
  const result = values.map((value: unknown): LegalDocument => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw Error("INVALID_LEGAL_DOCUMENT");
    const doc = value as Record<string, unknown>;
    if (
      Object.keys(doc).length !== 3 ||
      (doc.kind !== "terms" && doc.kind !== "privacy_notice") ||
      typeof doc.version !== "string" ||
      !/^[a-zA-Z0-9._-]{1,64}$/u.test(doc.version) ||
      typeof doc.text !== "string" ||
      !doc.text.trim() ||
      doc.text.length > 64000
    )
      throw Error("INVALID_LEGAL_DOCUMENT");
    return { kind: doc.kind, version: doc.version, text: doc.text, sha256: hash(doc.text) };
  });
  if (new Set(result.map((doc) => doc.kind)).size !== 2) throw Error("INVALID_LEGAL_DOCUMENTS");
  return result;
}

type Dependencies = {
  sqlite: DatabaseSync;
  admins: readonly string[];
  documents: readonly LegalDocument[];
  identityFor: (request: FastifyRequest) => IdentityContext;
  origin: string;
};
export function registerSecurityAndLegalRoutes(app: FastifyInstance, options: Dependencies) {
  const { sqlite, admins, documents, identityFor } = options;
  const origin = new URL(options.origin).origin;
  const owner = (identity: IdentityContext) =>
    identity.actor_kind === "owner" &&
    identity.actor_id === identity.owner_id &&
    identity.assurance !== "local" &&
    !sqlite
      .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
      .get(identity.owner_id);
  const count = (sql: string, ...args: string[]) =>
    Number(sqlite.prepare(sql).get(...args)?.n ?? 0);
  app.get("/api/v1/security-admin/summary", (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const identity = identityFor(request);
    if (
      !owner(identity) ||
      identity.assurance !== "multi_factor" ||
      !admins.includes(identity.owner_id)
    )
      return reply.code(403).send({ error: "SECURITY_ADMIN_MFA_REQUIRED" });
    const at = new Date().toISOString();
    const day = new Date(Date.now() - 86400000).toISOString();
    sqlite.exec("SAVEPOINT security_report");
    try {
      const result = {
        generated_at: at,
        active_owners: count(
          "SELECT COUNT(*) n FROM identity_actors WHERE kind='owner' AND status='active'"
        ),
        mfa_enrolled: count("SELECT COUNT(*) n FROM auth_mfa_factors"),
        active_sessions: count(
          "SELECT COUNT(*) n FROM identity_sessions WHERE status='active' AND expires_at>?",
          at
        ),
        mfa_sessions: count(
          "SELECT COUNT(*) n FROM identity_sessions WHERE status='active' AND assurance='multi_factor' AND expires_at>?",
          at
        ),
        auth_audit_events_24h: count(
          "SELECT COUNT(*) n FROM identity_audit_events WHERE created_at>=?",
          day
        ),
        privacy_errors: count(
          "SELECT COUNT(*) n FROM kosmora_owner_data_lifecycle WHERE state='error'"
        ),
        privacy_operations: count(
          "SELECT COUNT(*) n FROM kosmora_owner_data_lifecycle WHERE state IN ('quiescing','deleting')"
        ),
        process_stop:
          count("SELECT COUNT(*) n FROM emergency_stops WHERE scope_key='process' AND active=1") >
          0,
        legal_documents_configured: documents.length === 2,
        backup_verified: null,
        external_alert_delivery_verified: false,
        mutation_enabled: false
      };
      sqlite.exec("RELEASE security_report");
      return result;
    } catch (error) {
      sqlite.exec("ROLLBACK TO security_report; RELEASE security_report");
      throw error;
    }
  });
  app.get("/api/v1/legal/current", (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const identity = identityFor(request);
    if (!owner(identity)) return reply.code(403).send({ error: "OWNER_REQUIRED" });
    return {
      configured: documents.length === 2,
      enforcement_enabled: false,
      documents: documents.map((doc) => ({
        ...doc,
        acknowledged: Boolean(
          sqlite
            .prepare(
              "SELECT 1 FROM kosmora_legal_acknowledgments WHERE owner_id=? AND kind=? AND version=? AND content_sha256=?"
            )
            .get(identity.owner_id, doc.kind, doc.version, doc.sha256)
        )
      }))
    };
  });
  app.post<{
    Body: { kind: LegalDocument["kind"]; version: string; sha256: string; acknowledged: true };
  }>(
    "/api/v1/legal/acknowledge",
    {
      bodyLimit: 1024,
      schema: {
        body: Type.Object(
          {
            kind: Type.Union([Type.Literal("terms"), Type.Literal("privacy_notice")]),
            version: Type.String({ minLength: 1, maxLength: 64 }),
            sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }),
            acknowledged: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const identity = identityFor(request);
      if (!owner(identity) || request.headers.origin !== origin)
        return reply.code(403).send({ error: "OWNER_AND_ORIGIN_REQUIRED" });
      const { kind, version, sha256, acknowledged } = request.body;
      const doc = documents.find(
        (item) => item.kind === kind && item.version === version && item.sha256 === sha256
      );
      if (!doc || acknowledged !== true)
        return reply.code(409).send({ error: "LEGAL_VERSION_CHANGED" });
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        if (!owner(identity)) {
          sqlite.exec("ROLLBACK");
          return reply.code(409).send({ error: "OWNER_DATA_FENCED" });
        }
        sqlite
          .prepare(
            "INSERT OR IGNORE INTO kosmora_legal_acknowledgments(owner_id,kind,version,content_sha256,acknowledged_at) VALUES(?,?,?,?,?)"
          )
          .run(identity.owner_id, kind, version, sha256, new Date().toISOString());
        const receipt = sqlite
          .prepare(
            "SELECT kind,version,content_sha256,acknowledged_at FROM kosmora_legal_acknowledgments WHERE owner_id=? AND kind=? AND version=? AND content_sha256=?"
          )
          .get(identity.owner_id, kind, version, sha256);
        sqlite.exec("COMMIT");
        return { receipt, enforcement_enabled: false };
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    }
  );
}
