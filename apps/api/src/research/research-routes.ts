import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { evaluatePolicy } from "@cosmora/policy-engine";
import {
  RESEARCH_LIMITS,
  RESEARCH_PROFILES,
  normalizeResearchScope,
  researchRunProfile,
  type ResearchScope,
  researchHtml,
  researchMarkdown,
  type ResearchRun,
  type ResearchSearchMode,
  type ResearchSourceOrigin
} from "@cosmora/core";
import type { IdentityContext } from "@cosmora/contracts";
import type { ProjectStore, PolicyStore, EmergencyStopStore } from "@cosmora/db";
import type { WebSearch } from "../web-search.js";
import type { ResearchStore } from "./research-store.js";
import { compareDocuments, type ResearchDocuments } from "./research-documents.js";
import { ResearchCoordinator } from "./research-coordinator.js";
import { validateResearchPlan } from "./search-planner.js";
import { ResearchPageReader } from "./page-reader.js";
import { ResearchSynthesis, type ResearchOwnerBudget } from "./research-synthesis.js";
import type { ModelGateway } from "@cosmora/model-gateway";
import type { ManagerService } from "@cosmora/core";

function researchRequestId(ownerId: string, actorId: string, projectId: string, requestId: string) {
  const digest = createHash("sha256")
    .update(JSON.stringify(["research.v1", ownerId, actorId, projectId, requestId]))
    .digest("hex");
  // The existing research routes use UUIDs for persisted run identifiers.
  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    "8" + digest.slice(13, 16),
    "8" + digest.slice(17, 20),
    digest.slice(20, 32)
  ].join("-");
}

export function registerResearchRoutes(options: {
  app: FastifyInstance;
  store: ResearchStore;
  search: Pick<WebSearch, "search" | "configured">;
  projects: ProjectStore;
  policy: PolicyStore;
  emergency?: EmergencyStopStore;
  identityFor: (request: FastifyRequest) => IdentityContext;
  reader?: ResearchPageReader;
  gateway?: ModelGateway;
  manager?: ManagerService;
  ownerBudget?: ResearchOwnerBudget;
  documents?: ResearchDocuments;
  excludedSourceIds?: ConstructorParameters<typeof ResearchCoordinator>[7];
}): ResearchCoordinator {
  const { app, store, search, projects, policy, identityFor } = options;
  const unavailable = {
    error: {
      code: "RESEARCH_SOURCE_UNAVAILABLE",
      message:
        "Источник исключён, изменён или удалён. Проверьте выбор документов и запустите новое исследование."
    }
  };
  const documentsFor = (run: ResearchRun) =>
    run.project_documents?.length ? (options.documents?.read(run) ?? null) : [];
  store.setExportGuard((run) => {
    if (!projects.getProject(run.project_id, run.owner_id)) return false;
    const excluded = options.excludedSourceIds?.(run);
    return !excluded?.size || !store.hasExcludedPage(run, excluded);
  });
  const authorized = (run: ResearchRun): boolean => {
    if (!projects.getProject(run.project_id, run.owner_id) || documentsFor(run) === null)
      return false;
    const profile = policy.ensureProfile(run.project_id);
    if (!profile) return false;
    const evaluatedAt = new Date().toISOString();
    const intent = {
      operation_id: run.id,
      project_id: run.project_id,
      actor_id: run.actor_id,
      capability_ids: ["context.web.read" as const],
      object_ids: [run.project_id],
      purpose: "research.v1",
      idempotency_key: run.id
    };
    const verdict = evaluatePolicy(
      {
        intent,
        profile,
        permissionContracts: policy.listActivePermissions(
          run.project_id,
          run.actor_id,
          evaluatedAt,
          run.id
        )
      },
      { evaluatedAt }
    );
    return verdict.verdict === "ALLOW" || verdict.verdict === "ALLOW_WITH_LIMITS";
  };
  const synthesis =
    options.gateway && options.manager && options.ownerBudget
      ? new ResearchSynthesis(options.gateway, options.manager, options.ownerBudget)
      : undefined;
  const coordinator = new ResearchCoordinator(
    store,
    search,
    options.reader ?? new ResearchPageReader(),
    options.emergency,
    Date.now,
    authorized,
    synthesis,
    options.excludedSourceIds
  );
  const idParams = Type.Object(
    { id: Type.String({ format: "uuid" }) },
    { additionalProperties: false }
  );
  type Params = { id: string };
  const owned = (request: FastifyRequest<{ Params: Params }>) =>
    store.get(request.params.id, identityFor(request).owner_id);
  const notFound = { error: { code: "RESEARCH_NOT_FOUND", message: "Исследование не найдено" } };

  app.get<{ Params: { projectId: string } }>(
    "/api/v1/research/projects/:projectId/documents",
    {
      schema: { params: Type.Object({ projectId: Type.String({ minLength: 1, maxLength: 120 }) }) }
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const { owner_id } = identityFor(request);
      if (!projects.getProject(request.params.projectId, owner_id))
        return reply.code(404).send(notFound);
      return { items: options.documents?.available(request.params.projectId, owner_id) ?? [] };
    }
  );
  app.get<{ Params: Params }>(
    "/api/v1/research/:id/project-evidence",
    { schema: { params: idParams } },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const run = owned(request);
      if (!run?.project_documents?.length) return reply.code(404).send(notFound);
      if (!store.canExport(run)) return reply.code(409).send(unavailable);
      const documents = documentsFor(run);
      if (!documents) return reply.code(409).send(unavailable);
      return compareDocuments(run, documents);
    }
  );
  app.get("/api/v1/research/status", () => ({
    available: search.configured,
    limits: RESEARCH_LIMITS,
    profiles: RESEARCH_PROFILES,
    model_usage: synthesis ? "accounted_gateway" : "unavailable"
  }));
  app.get("/api/v1/research", (request) => ({ items: store.list(identityFor(request).owner_id) }));
  app.post<{
    Body: {
      project_id: string;
      question: string;
      synthesize: boolean;
      search_mode?: ResearchSearchMode;
      planned_queries?: string[];
      project_document_ids?: string[];
      scope?: ResearchScope;
      client_request_id?: string;
      parent_run_id?: string;
      reuse_parent_evidence?: boolean;
    };
  }>(
    "/api/v1/research",
    {
      schema: {
        body: Type.Object(
          {
            project_id: Type.String({ minLength: 1, maxLength: 128 }),
            question: Type.String({ minLength: 8, maxLength: 2000 }),
            search_mode: Type.Optional(
              Type.Union([
                Type.Literal("search"),
                Type.Literal("deep_search"),
                Type.Literal("deep_research")
              ])
            ),
            project_document_ids: Type.Optional(
              Type.Array(Type.String({ minLength: 1, maxLength: 120 }), {
                minItems: 1,
                maxItems: 2,
                uniqueItems: true
              })
            ),
            planned_queries: Type.Optional(
              Type.Array(Type.String({ minLength: 3, maxLength: 240 }), {
                minItems: 1,
                maxItems: 10
              })
            ),
            scope: Type.Optional(
              Type.Object(
                {
                  max_queries: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
                  max_sources: Type.Optional(Type.Integer({ minimum: 1, maximum: 12 })),
                  language: Type.Optional(Type.String({ maxLength: 5 })),
                  time_range: Type.Optional(
                    Type.Union([Type.Literal("day"), Type.Literal("month"), Type.Literal("year")])
                  ),
                  allow_domains: Type.Optional(
                    Type.Array(Type.String({ maxLength: 253 }), { maxItems: 8 })
                  ),
                  exclude_domains: Type.Optional(
                    Type.Array(Type.String({ maxLength: 253 }), { maxItems: 8 })
                  ),
                  prefer_domains: Type.Optional(
                    Type.Array(Type.String({ maxLength: 253 }), { maxItems: 8 })
                  )
                },
                { additionalProperties: false }
              )
            ),
            synthesize: Type.Boolean(),
            parent_run_id: Type.Optional(Type.String({ format: "uuid" })),
            reuse_parent_evidence: Type.Optional(Type.Boolean()),
            client_request_id: Type.Optional(
              Type.String({ minLength: 1, maxLength: 128, pattern: "^[a-z0-9-]+$" })
            )
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      const { owner_id, actor_id } = identityFor(request);
      const {
        project_id,
        synthesize,
        search_mode,
        client_request_id,
        parent_run_id,
        reuse_parent_evidence = false
      } = request.body;
      if (reuse_parent_evidence && !parent_run_id)
        return reply.code(400).send({ error: { code: "RESEARCH_REFINEMENT_INVALID" } });
      if (!projects.getProject(project_id, owner_id))
        return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND" } });
      let plannedQueries: string[] | undefined;
      try {
        plannedQueries = validateResearchPlan(request.body.planned_queries, search_mode);
      } catch {
        return reply.code(400).send({ error: { code: "RESEARCH_PLAN_INVALID" } });
      }
      let scope: ResearchScope | undefined;
      try {
        scope = normalizeResearchScope(request.body.scope, search_mode);
        if (
          plannedQueries &&
          plannedQueries.length >
            researchRunProfile({
              ...(search_mode ? { search_mode } : {}),
              ...(scope ? { scope } : {})
            }).maxQueries
        )
          throw Error("RESEARCH_SCOPE_INVALID");
      } catch {
        return reply.code(400).send({ error: { code: "RESEARCH_SCOPE_INVALID" } });
      }
      const question = request.body.question.trim();
      if (
        question.length < 8 ||
        ((!search_mode || search_mode === "search") && question.length > 240)
      )
        return reply.code(400).send({ error: { code: "VALIDATION_ERROR" } });
      const fileIds = request.body.project_document_ids;
      if (fileIds && (search_mode !== "deep_research" || new Set(fileIds).size !== fileIds.length))
        return reply.code(400).send({ error: { code: "RESEARCH_DOCUMENT_SELECTION_INVALID" } });
      const id = client_request_id
        ? researchRequestId(owner_id, actor_id, project_id, client_request_id)
        : randomUUID();
      const replay = (previous: ResearchRun) => {
        if (!store.canExport(previous) || !documentsFor(previous))
          return reply.code(409).send(unavailable);
        const previousIds = previous.project_documents?.map((item) => item.file_id) ?? [];
        const sameRequest =
          JSON.stringify(previousIds) === JSON.stringify(fileIds ?? []) &&
          previous.question === question &&
          JSON.stringify(previous.scope ?? null) === JSON.stringify(scope ?? null) &&
          JSON.stringify(previous.planned_queries ?? null) ===
            JSON.stringify(plannedQueries ?? null) &&
          previous.initial_model_requested === synthesize &&
          (previous.search_mode ?? "search") === (search_mode ?? "search") &&
          previous.parent_run_id === parent_run_id &&
          Boolean(previous.reuse_parent_evidence) === reuse_parent_evidence;
        return sameRequest
          ? reply.code(200).send(previous)
          : reply.code(409).send({
              error: {
                code: "RESEARCH_REQUEST_CONFLICT",
                message: "Этот запрос уже использован для другого исследования."
              }
            });
      };
      if (client_request_id) {
        const previous = store.get(id, owner_id);
        if (previous) return replay(previous);
      }
      if (parent_run_id) {
        const parent = store.get(parent_run_id, owner_id);
        if (parent?.project_id !== project_id) return reply.code(404).send(notFound);
        if (parent.status !== "completed" || parent.question === question)
          return reply.code(409).send({
            error: {
              code: "RESEARCH_REFINEMENT_INVALID",
              message: "Измените вопрос завершённого исследования."
            }
          });
      }
      if (!search.configured)
        return reply.code(503).send({ error: { code: "SEARCH_UNAVAILABLE" } });
      if (request.body.synthesize && !synthesis)
        return reply.code(503).send({
          error: {
            code: "MODEL_UNAVAILABLE",
            message: "Синтез недоступен без gateway и общего учёта расходов"
          }
        });
      if (
        options.emergency?.getProcessStop() ||
        options.emergency?.getProjectStop(request.body.project_id, owner_id)
      )
        return reply.code(423).send({ error: { code: "EMERGENCY_STOP" } });
      // Policy check before creating durable state or making any external read.
      const candidate: ResearchRun = {
        id,
        owner_id,
        actor_id,
        project_id: request.body.project_id,
        question,
        ...(search_mode ? { search_mode } : {}),
        status: "queued",
        stage: "",
        candidates: [],
        next_index: 0,
        sources: [],
        attempts: 0,
        error_code: null,
        model_requested: request.body.synthesize,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };
      if (!authorized(candidate))
        return reply.code(403).send({
          error: {
            code: "WEB_READ_DENIED",
            message: "Для исследования требуется разрешённый веб-доступ проекта (A1+)"
          }
        });
      const pins = fileIds ? options.documents?.pin(candidate, fileIds) : undefined;
      if (fileIds && !pins) return reply.code(409).send(unavailable);
      let run: ResearchRun;
      try {
        run = store.create(
          owner_id,
          actor_id,
          project_id,
          question,
          id,
          synthesize,
          parent_run_id,
          reuse_parent_evidence,
          search_mode,
          plannedQueries,
          scope,
          pins ?? undefined
        );
      } catch {
        if (client_request_id) {
          const previous = store.get(id, owner_id);
          if (previous) return replay(previous);
        }
        return reply.code(429).send({ error: { code: "RESEARCH_LIMIT" } });
      }
      if (!coordinator.launch(run)) {
        store.update(run.id, owner_id, ["queued"], (value) => {
          value.status = "paused";
          value.stage = "Очередь занята — запустите продолжение позже";
        });
      }
      return reply.code(201).send(store.get(run.id, owner_id));
    }
  );
  app.get<{ Params: Params }>(
    "/api/v1/research/:id",
    { schema: { params: idParams } },
    (request, reply) => owned(request) ?? reply.code(404).send(notFound)
  );
  app.delete<{ Params: Params }>(
    "/api/v1/research/:id",
    { schema: { params: idParams } },
    (request, reply) => {
      const run = owned(request);
      if (!run) return reply.code(404).send(notFound);
      if (!store.delete(run.id, run.owner_id))
        return reply.code(409).send({ error: { code: "INVALID_STATE" } });
      return { deleted: true };
    }
  );
  app.post<{ Params: Params }>(
    "/api/v1/research/:id/pause",
    { schema: { params: idParams } },
    (request, reply) => {
      const run = owned(request);
      if (!run) return reply.code(404).send(notFound);
      return (
        coordinator.pause(run.id, run.owner_id) ??
        reply.code(409).send({ error: { code: "INVALID_STATE" } })
      );
    }
  );
  app.post<{ Params: Params }>(
    "/api/v1/research/:id/cancel",
    { schema: { params: idParams } },
    (request, reply) => {
      const run = owned(request);
      if (!run) return reply.code(404).send(notFound);
      return (
        coordinator.cancel(run.id, run.owner_id) ??
        reply.code(409).send({ error: { code: "INVALID_STATE" } })
      );
    }
  );
  app.post<{ Params: Params }>(
    "/api/v1/research/:id/resume",
    { schema: { params: idParams } },
    (request, reply) => {
      const run = owned(request);
      if (!run) return reply.code(404).send(notFound);
      if (
        run.status !== "paused" ||
        ["uncertain", "dispatching"].includes(run.model?.phase ?? "pending")
      )
        return reply.code(409).send({ error: { code: "MODEL_USAGE_UNCERTAIN_OR_INVALID_STATE" } });
      if (!authorized(run)) return reply.code(403).send({ error: { code: "WEB_READ_DENIED" } });
      if (!coordinator.launch(run))
        return reply.code(429).send({ error: { code: "RESEARCH_BUSY_OR_STOPPED" } });
      return store.get(run.id, run.owner_id);
    }
  );
  app.post<{ Params: Params; Body: { source_index: number } }>(
    "/api/v1/research/:id/recheck-source",
    {
      schema: {
        params: idParams,
        body: Type.Object(
          {
            source_index: Type.Integer({
              minimum: 0,
              maximum: RESEARCH_PROFILES.deep_research.maxCandidates - 1
            })
          },
          { additionalProperties: false }
        )
      }
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const run = owned(request);
      const source = run?.sources[request.body.source_index];
      if (!run || !source) return reply.code(404).send(notFound);
      if (run.status !== "completed")
        return reply.code(409).send({ error: { code: "INVALID_STATE" } });
      const result = await coordinator.recheckSource(
        { ...run, actor_id: identityFor(request).actor_id },
        source
      );
      if (result.status === "blocked")
        return reply.code(403).send({
          error: { code: "WEB_READ_DENIED", message: "Веб-доступ к источнику недоступен." }
        });
      if (result.status === "busy")
        return reply.code(429).send({ error: { code: "RESEARCH_BUSY_OR_STOPPED" } });
      return result;
    }
  );
  app.put<{
    Params: Params;
    Body: { source_index: number; role: ResearchSourceOrigin | null; note: string };
  }>(
    "/api/v1/research/:id/source-origin",
    {
      schema: {
        params: idParams,
        body: Type.Object(
          {
            source_index: Type.Integer({
              minimum: 0,
              maximum: RESEARCH_PROFILES.deep_research.maxCandidates - 1
            }),
            role: Type.Union([Type.Literal("primary"), Type.Literal("independent"), Type.Null()]),
            note: Type.String({ maxLength: 500 })
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      const run = owned(request);
      const { source_index, role } = request.body;
      const source = run?.sources[source_index];
      if (!run || !source || !projects.getProject(run.project_id, run.owner_id))
        return reply.code(404).send(notFound);
      if (run.status !== "completed" || source.status !== "read" || store.isFenced(run.owner_id))
        return reply.code(409).send({ error: { code: "INVALID_STATE" } });
      const note = request.body.note.trim();
      if (role && !note)
        return reply.code(400).send({
          error: { code: "RESEARCH_ORIGIN_REASON_REQUIRED", message: "Укажите основание отметки." }
        });
      return store.update(run.id, run.owner_id, ["completed"], (value) => {
        const entry = value.sources[source_index]!;
        if (role) entry.origin = { role, note };
        else delete entry.origin;
      });
    }
  );
  // Separate explicit paid action: no synthesis without owner interaction and shared budget.
  app.post<{ Params: Params }>(
    "/api/v1/research/:id/synthesize",
    { schema: { params: idParams } },
    (request, reply) => {
      const run = owned(request);
      if (!run) return reply.code(404).send(notFound);
      if (!synthesis) return reply.code(503).send({ error: { code: "MODEL_UNAVAILABLE" } });
      if (
        run.status !== "completed" ||
        run.answer ||
        !run.sources.some((source) => source.status === "read") ||
        ["uncertain", "dispatching"].includes(run.model?.phase ?? "pending")
      )
        return reply.code(409).send({ error: { code: "INVALID_STATE" } });
      if (!authorized(run)) return reply.code(403).send({ error: { code: "POLICY_DENIED" } });
      store.update(run.id, run.owner_id, ["completed"], (value) => {
        value.model_requested = true;
        value.status = "paused";
        value.stage = "Синтез запрошен владельцем";
      });
      if (!coordinator.launch(store.get(run.id, run.owner_id)!))
        return reply.code(429).send({ error: { code: "RESEARCH_BUSY" } });
      return store.get(run.id, run.owner_id);
    }
  );
  app.post<{ Params: Params }>(
    "/api/v1/research/:id/retry",
    { schema: { params: idParams } },
    (request, reply) => {
      const run = owned(request);
      if (!run) return reply.code(404).send(notFound);
      if (
        !synthesis ||
        run.status !== "failed" ||
        !run.model_requested ||
        run.model?.phase !== "failed" ||
        run.model?.usage_state === "uncertain" ||
        !run.sources.some((source) => source.status === "read")
      )
        return reply.code(409).send({ error: { code: "RETRY_DENIED_UNCERTAIN_USAGE" } });
      if (!authorized(run)) return reply.code(403).send({ error: { code: "POLICY_DENIED" } });
      store.update(run.id, run.owner_id, ["failed"], (value) => {
        value.status = "paused";
        value.error_code = null;
        value.stage = "Явный повтор синтеза";
      });
      if (!coordinator.launch(store.get(run.id, run.owner_id)!))
        return reply.code(429).send({ error: { code: "RESEARCH_BUSY" } });
      return store.get(run.id, run.owner_id);
    }
  );
  app.get<{ Params: Params }>(
    "/api/v1/research/:id/artifacts",
    { schema: { params: idParams } },
    (request, reply) => {
      const run = owned(request);
      if (!run) return reply.code(404).send(notFound);
      if (!store.canExport(run) || documentsFor(run) === null)
        return reply.code(409).send(unavailable);
      return {
        items: (["md", "html"] as const).map((format) => ({
          artifact_id: `research:${run.id}:${format}`,
          kind: "research_report",
          source_run_id: run.id,
          version: run.updated_at,
          media_type: format === "md" ? "text/markdown" : "text/html",
          download_url: `/api/v1/research/${run.id}/export/${format}`,
          sources: run.sources.map((source, index) => ({
            source_id: `S${index + 1}`,
            url: source.url,
            status: source.status,
            excerpts: source.passages.length
          }))
        }))
      };
    }
  );
  app.get<{ Params: Params & { format: "md" | "html" }; Querystring: { version?: string } }>(
    "/api/v1/research/:id/export/:format",
    {
      schema: {
        params: Type.Object(
          {
            id: Type.String({ format: "uuid" }),
            format: Type.Union([Type.Literal("md"), Type.Literal("html")])
          },
          { additionalProperties: false }
        ),
        querystring: Type.Object(
          { version: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      const run = store.get(request.params.id, identityFor(request).owner_id);
      if (!run) return reply.code(404).send(notFound);
      reply.header("Cache-Control", "private, no-store");
      if (!store.canExport(run)) return reply.code(409).send(unavailable);
      const documents = documentsFor(run);
      if (!documents) return reply.code(409).send(unavailable);
      const evidence = documents.length ? compareDocuments(run, documents) : undefined;
      const isHtml = request.params.format === "html";
      const body = isHtml ? researchHtml(run, evidence) : researchMarkdown(run, evidence);
      const revision = `"${createHash("sha256").update(body).digest("hex")}"`;
      if (
        (request.query.version !== undefined && request.query.version !== run.updated_at) ||
        (request.headers["x-research-updated-at"] !== undefined &&
          request.headers["x-research-updated-at"] !== run.updated_at) ||
        (request.headers["if-match"] !== undefined && request.headers["if-match"] !== revision)
      )
        return reply.code(412).send({
          error: {
            code: "RESEARCH_CHANGED",
            message: "Исследование изменилось. Обновите отчёт перед созданием копии."
          }
        });
      return reply
        .header("ETag", revision)
        .header(
          "Content-Type",
          isHtml ? "text/html; charset=utf-8" : "text/markdown; charset=utf-8"
        )
        .header(
          "Content-Disposition",
          `attachment; filename="kosmora-research-${run.id}.${isHtml ? "html" : "md"}"`
        )
        .header(
          "Content-Security-Policy",
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
        )
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "private, no-store")
        .send(body);
    }
  );
  return coordinator;
}
