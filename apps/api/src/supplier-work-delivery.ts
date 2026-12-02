import type { IdentityContext, SupplierWorkEvidence } from "@cosmora/contracts";
import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import {
  ManagerWorkConflict,
  type ManagerWorkStore,
  type DocumentLibraryStore,
  type ProjectMembershipStore
} from "@cosmora/db";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { projectAccess } from "./project-access.js";

const sharedFiles = ["supplier-comparison.csv", "supplier-comparison.md", "supplier-evidence.json"];
const evidenceName = "supplier-evidence.json";
type Params = { projectId: string; id: string; name?: string };

export function registerSupplierWorkDelivery({
  app,
  store,
  membership,
  library,
  excludedDocuments,
  identityFor
}: {
  app: FastifyInstance;
  store: ManagerWorkStore;
  membership?: ProjectMembershipStore;
  library?: DocumentLibraryStore;
  excludedDocuments?: (projectId: string, ownerId: string) => readonly string[];
  identityFor: (request: FastifyRequest) => IdentityContext;
}): void {
  const base = "/api/v1/projects/:projectId/work/:id/supplier-delivery";
  const keys = { projectId: Type.String({ minLength: 1 }), id: Type.String({ minLength: 1 }) };
  const params = Type.Object(keys);
  const deliveryScope = (request: FastifyRequest<{ Params: Params }>, canAccept = false) => {
    const { projectId, id } = request.params;
    const access = projectAccess(
      membership,
      projectId,
      identityFor(request).owner_id,
      canAccept ? "editor" : "any"
    );
    if (!access) return null;
    const work = store.get(id, access.ownerId);
    if (
      work?.project_id !== projectId ||
      work.request.output_contract?.kind !== "supplier_comparison" ||
      work.status !== "completed" ||
      work.stage !== "done"
    )
      return null;
    return { work, access };
  };
  const run = (reply: FastifyReply, handler: () => unknown): unknown => {
    reply.header("Cache-Control", "private, no-store");
    try {
      return handler() ?? reply.code(404).send({ error: "WORK_NOT_FOUND" });
    } catch (error) {
      if (error instanceof ManagerWorkConflict)
        return reply.code(409).send({ error: error.message });
      throw error;
    }
  };

  app.get<{ Params: Params }>(base, { schema: { params } }, (request, reply) =>
    run(reply, () => {
      const scope = deliveryScope(request);
      if (!scope) return;
      const { work, access } = scope;
      const evidence = store.file(work.id, access.ownerId, evidenceName);
      if (evidence === null) return;
      const files = store.runtime
        .artifacts(work.project_id, access.ownerId, work.id)
        .filter((file) => file.published && sharedFiles.includes(file.name));
      if (
        files.length !== sharedFiles.length ||
        files.some((file) => store.file(work.id, access.ownerId, file.name) === null)
      )
        throw new ManagerWorkConflict("ARTIFACT_INTEGRITY_MISMATCH");
      const proof = JSON.parse(evidence) as SupplierWorkEvidence;
      const excluded = new Set(excludedDocuments?.(work.project_id, access.ownerId));
      const sourceChanges = proof.documents?.analysis
        ? proof.documents.sources.flatMap((source) => {
            if (!source.coverage) return [];
            const file = library?.get(work.project_id, access.ownerId, source.id);
            const reason =
              excluded.has(source.id) || file?.status !== "ready"
                ? "unavailable"
                : file.updated_at !== source.version
                  ? "changed"
                  : null;
            return reason
              ? [
                  {
                    source_id: source.id,
                    name: source.name,
                    saved_version: source.version,
                    reason,
                    fields: [
                      ...new Set(
                        proof.documents?.fields
                          .filter((field) => field.source_id === source.id)
                          .map((field) => field.field)
                      )
                    ].sort()
                  }
                ]
              : [];
          })
        : [];
      return {
        version: work.version,
        materials_version:
          work.supplier_handoff?.materials_version ?? work.materials?.version ?? null,
        can_accept: access.role !== "viewer",
        accepted_at: work.result_accepted_at ?? null,
        evidence: proof,
        ...(proof.documents?.analysis
          ? {
              source_recheck: sourceChanges.length ? "unavailable" : "available",
              source_changes: sourceChanges
            }
          : {}),
        files: files.map(({ name, version, sha256 }) => ({ name, version, sha256 }))
      };
    })
  );

  app.get<{ Params: Params }>(
    base + "/files/:name",
    {
      schema: {
        params: Type.Object({ ...keys, name: Type.String({ minLength: 1, maxLength: 100 }) })
      }
    },
    (request, reply) =>
      run(reply, () => {
        const scope = deliveryScope(request);
        const name = request.params.name ?? "";
        if (!scope || !sharedFiles.includes(name)) return;
        if (store.file(scope.work.id, scope.access.ownerId, evidenceName) === null) return;
        const content = store.file(scope.work.id, scope.access.ownerId, name);
        if (content === null) return;
        return reply
          .header("Content-Disposition", `attachment; filename="${name}"`)
          .header("X-Content-Type-Options", "nosniff")
          .type("text/plain; charset=utf-8")
          .send(content);
      })
  );

  app.post<{ Params: Params; Body: { expected_version: number } }>(
    base + "/accept",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          { expected_version: Type.Integer({ minimum: 1, maximum: 1_000_000 }) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      run(reply, () => {
        const scope = deliveryScope(request, true);
        if (!scope || store.file(scope.work.id, scope.access.ownerId, evidenceName) === null)
          return;
        const accepted = store.acceptResult(
          scope.work.id,
          scope.access.ownerId,
          identityFor(request).actor_id,
          request.body.expected_version,
          scope.access.role === "owner" ? "owner" : "editor"
        );
        return { version: accepted.version, accepted_at: accepted.result_accepted_at };
      })
  );
}
