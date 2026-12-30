import { createHash } from "node:crypto";
import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import {
  CreateStarsMissionSchema,
  EntityIdSchema,
  isStarsOrganizationScope,
  StarsMissionEventSchema,
  type CreateStarsMission,
  type IdentityContext,
  type StarsMissionEvent,
  type StarsWorkFiles,
  type StarsConflictDecision
} from "@cosmora/contracts";
import {
  applyStarsMissionEvent,
  starsReportingChain,
  changeStarsOrg,
  createStarsMission,
  createStarsOrg,
  delegateMission,
  StarsMissionConflict,
  StarsOrgConflict
} from "@cosmora/core";
import {
  AgentInstanceValidationError,
  AgentTeamRunNotFoundError,
  AgentTeamRunValidationError,
  StarsMissionConflict as StarsMissionStoreConflict,
  StarsOrgStoreConflict,
  WorkDagConflict,
  ManagerWorkConflict,
  type ProjectMembershipStore,
  type ProjectStore,
  type AgentTeamRunStore,
  type StarsMissionStore,
  type StoredStarsMission,
  type StarsOrgStore
} from "@cosmora/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { bindStarsTeam, starsTeamStatus } from "./stars-team-adapter.js";
import { registerStarsOrganizationRoutes } from "./stars-organization-routes.js";
import { starsManagerMayEdit } from "./stars-authority.js";
import { starsRuntimeStatus } from "./stars-runtime-status.js";
import { checkDelegatedStarsEvidence } from "./stars-runtime-evidence.js";
import { starsEvidence, type WorkDagCoordinator } from "./work-dag-coordinator.js";
import { projectAccess } from "./project-access.js";
import {
  starsNodeMessages,
  starsProjectAccess,
  starsSharing,
  type StarsNodeMessage
} from "./stars-project-access.js";
import type { StarsCollaborationStore } from "@cosmora/db";
import { CollaborationError } from "@cosmora/db";
import { StarsConflictDecisionSchema } from "@cosmora/contracts";

type OrderWorkers = { pricing: string; stock: string };
type AcceptedResult = {
  accepted_by: string;
  graph_id: string;
  graph_version: number;
  sha256: string;
};

type MissionRun = {
  project_id: string;
  composition_id: string;
  graph_id: string;
  manager_node_id: string;
};

export function registerStarsMissionRoutes({
  app,
  store,
  teamRuns,
  projects,
  dag,
  orgStore,
  membership,
  collaboration,
  identityFor
}: {
  app: FastifyInstance;
  store: StarsMissionStore;
  teamRuns?: AgentTeamRunStore;
  projects?: ProjectStore;
  dag?: WorkDagCoordinator;
  orgStore?: StarsOrgStore;
  membership?: ProjectMembershipStore;
  collaboration?: StarsCollaborationStore;
  identityFor: (request: FastifyRequest) => IdentityContext;
}): void {
  const base = "/api/v1/stars/missions";
  const ownerAccount = (identity: IdentityContext) =>
    identity.actor_kind === "owner" && identity.actor_id === identity.owner_id;
  const params = Type.Object({ id: EntityIdSchema });
  const orgParams = Type.Object({ teamScope: Type.String({ minLength: 1, maxLength: 120 }) });

  // A manager can see its direct reports, never another branch or a superior's private profile.
  const rosterView = (
    identity: IdentityContext,
    current: NonNullable<ReturnType<StarsOrgStore["current"]>>
  ) => {
    if (ownerAccount(identity)) return current;
    if (identity.actor_kind !== "agent") return null;
    const self = starsReportingChain(current, identity.actor_id)?.[0];
    if (!self) return null;
    const manager = ["chief", "submanager"].includes(self.role);
    return {
      team_scope: current.team_scope,
      version: current.version,
      nodes: current.nodes.filter(
        (member) =>
          member.id === self.id ||
          (manager && member.manager_id === self.id && member.status !== "removed")
      )
    };
  };

  const orgNode = Type.Object(
    {
      id: EntityIdSchema,
      role: Type.Union([
        Type.Literal("owner"),
        Type.Literal("chief"),
        Type.Literal("submanager"),
        Type.Literal("executor"),
        Type.Literal("senior")
      ]),
      manager_id: Type.Union([EntityIdSchema, Type.Null()]),
      responsibility_zones: Type.Array(Type.String({ minLength: 1, maxLength: 100 }), {
        maxItems: 32,
        uniqueItems: true
      }),
      project_ids: Type.Array(EntityIdSchema, { maxItems: 32, uniqueItems: true }),
      status: Type.Optional(
        Type.Union([Type.Literal("active"), Type.Literal("paused"), Type.Literal("removed")])
      ),
      effective_from: Type.String({ format: "date-time" }),
      agent_config: Type.Optional(
        Type.Object(
          {
            name: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
            instructions: Type.Optional(Type.String({ maxLength: 8000 })),
            allowed_models: Type.Optional(
              Type.Array(Type.String({ pattern: "^[A-Za-z0-9._:-]{1,160}$" }), {
                maxItems: 32,
                uniqueItems: true
              })
            ),
            tools: Type.Optional(
              Type.Array(Type.String({ pattern: "^[A-Za-z0-9._:-]{1,160}$" }), {
                maxItems: 32,
                uniqueItems: true
              })
            ),
            skills: Type.Optional(
              Type.Array(Type.String({ pattern: "^[A-Za-z0-9._:-]{1,160}$" }), {
                maxItems: 32,
                uniqueItems: true
              })
            ),
            sources: Type.Optional(
              Type.Array(Type.String({ pattern: "^[A-Za-z0-9._:-]{1,160}$" }), {
                maxItems: 32,
                uniqueItems: true
              })
            )
          },
          { additionalProperties: false }
        )
      )
    },
    { additionalProperties: false }
  );
  if (orgStore) {
    registerStarsOrganizationRoutes(app, orgStore, identityFor, dag);
    app.get<{ Params: { teamScope: string } }>(
      "/api/v1/stars/org/:teamScope",
      { schema: { params: orgParams } },
      (request, reply) => {
        reply.header("cache-control", "private, no-store");
        const identity = identityFor(request);
        const current = orgStore.current(request.params.teamScope, identity.owner_id);
        return (
          (current && rosterView(identity, current)) ??
          reply.code(404).send({ error: { code: "ORG_NOT_FOUND" } })
        );
      }
    );
    app.post<{
      Params: { teamScope: string };
      Body: {
        nodes: Array<{
          id: string;
          role: "owner" | "chief" | "submanager" | "executor" | "senior";
          manager_id: string | null;
          responsibility_zones: string[];
          project_ids: string[];
          effective_from: string;
        }>;
      };
    }>(
      "/api/v1/stars/org/:teamScope",
      {
        schema: {
          params: orgParams,
          body: Type.Object(
            { nodes: Type.Array(orgNode, { minItems: 1, maxItems: 128 }) },
            { additionalProperties: false }
          )
        }
      },
      (request, reply) => {
        const identity = identityFor(request);
        const owner = identity.owner_id;
        if (identity.actor_kind !== "owner" || identity.actor_id !== owner)
          return reply.code(403).send({ error: { code: "STARS_OWNER_REQUIRED" } });
        if (
          projects &&
          request.body.nodes.some(({ project_ids }) =>
            project_ids.some((id) => !projects.getProject(id, owner))
          )
        )
          return reply.code(404).send({ error: { code: "STARS_PROJECT_NOT_FOUND" } });
        if (isStarsOrganizationScope(request.params.teamScope))
          return reply.code(409).send({ error: { code: "ORGANIZATION_DRAFT_ONLY" } });
        if (orgStore.current(request.params.teamScope, owner))
          return reply.code(409).send({ error: { code: "ORG_EXISTS" } });
        try {
          const created = createStarsOrg(
            request.params.teamScope,
            request.body.nodes.map((node) => ({ ...node, status: "active" as const }))
          );
          return reply.code(201).send(orgStore.save(created, owner, 0));
        } catch (cause) {
          if (cause instanceof StarsOrgConflict)
            return reply.code(422).send({ error: { code: cause.code } });
          throw cause;
        }
      }
    );
    app.post<{
      Params: { teamScope: string };
      Body: {
        expected_version: number;
        changes: Array<{
          op: "add" | "update" | "remove";
          node: {
            id: string;
            role: "owner" | "chief" | "submanager" | "executor" | "senior";
            manager_id: string | null;
            responsibility_zones: string[];
            project_ids: string[];
            status?: "active" | "paused" | "removed";
            effective_from: string;
          };
        }>;
      };
    }>(
      "/api/v1/stars/org/:teamScope/change",
      {
        schema: {
          params: orgParams,
          body: Type.Object(
            {
              expected_version: Type.Integer({ minimum: 0 }),
              changes: Type.Array(
                Type.Object(
                  {
                    op: Type.Union([
                      Type.Literal("add"),
                      Type.Literal("update"),
                      Type.Literal("remove")
                    ]),
                    node: orgNode
                  },
                  { additionalProperties: false }
                ),
                { minItems: 1, maxItems: 128 }
              )
            },
            { additionalProperties: false }
          )
        }
      },
      (request, reply) => {
        const identity = identityFor(request);
        const owner = identity.owner_id;
        const current = orgStore.current(request.params.teamScope, owner);
        if (!current) return reply.code(404).send({ error: { code: "ORG_NOT_FOUND" } });
        if (
          !ownerAccount(identity) &&
          (identity.actor_kind !== "agent" ||
            !starsManagerMayEdit(current, identity.actor_id, request.body.changes))
        )
          return reply.code(403).send({ error: { code: "STARS_ORG_CHANGE_DENIED" } });
        if (
          projects &&
          request.body.changes.some(
            ({ op, node }) =>
              op !== "remove" && node.project_ids.some((id) => !projects.getProject(id, owner))
          )
        )
          return reply.code(404).send({ error: { code: "STARS_PROJECT_NOT_FOUND" } });
        try {
          const next = changeStarsOrg(
            current as never,
            request.body.expected_version,
            request.body.changes.map((change) => ({
              ...change,
              node: { ...change.node, status: change.node.status ?? "active" }
            }))
          );
          return rosterView(identity, orgStore.save(next, owner, current.version));
        } catch (cause) {
          if (cause instanceof StarsOrgConflict || cause instanceof StarsOrgStoreConflict)
            return reply.code(409).send({ error: { code: cause.code } });
          throw cause;
        }
      }
    );
  }
  if (orgStore && dag) {
    app.post<{
      Params: { id: string };
      Body: { project_id: string; zones: Record<string, string> };
    }>(
      base + "/:id/delegation",
      {
        schema: {
          params,
          body: Type.Object(
            {
              project_id: Type.String({ minLength: 1, maxLength: 120 }),
              zones: Type.Record(Type.String(), Type.String(), { maxProperties: 32 })
            },
            { additionalProperties: false }
          )
        }
      },
      (request, reply) => {
        reply.header("cache-control", "private, no-store");
        const identity = identityFor(request);
        if (!ownerAccount(identity))
          return reply.code(403).send({ error: "STARS_OWNER_CONTROL_REQUIRED" });
        const owner = identity.owner_id;
        const mission = store.get(request.params.id, owner);
        if (!mission) return reply.code(404).send({ error: "STARS_MISSION_NOT_FOUND" });
        if (mission.execution) return reply.code(409).send({ error: "STARS_TEAM_ALREADY_BOUND" });
        const org = orgStore.current(mission.team_scope, owner);
        if (!org) return reply.code(404).send({ error: "STARS_ORG_NOT_FOUND" });
        if (!projects?.getProject(request.body.project_id, owner))
          return reply.code(404).send({ error: "STARS_PROJECT_NOT_FOUND" });
        const plan = delegateMission(
          mission as never,
          org as never,
          request.body.project_id,
          request.body.zones
        );
        if (!plan.nodes.length)
          return reply.code(422).send({ error: "NO_ASSIGNEES", skipped: plan.skipped });
        const planDigest = createHash("sha256")
          .update(
            JSON.stringify({
              project_id: request.body.project_id,
              composition_version: plan.composition_version,
              nodes: plan.nodes
            })
          )
          .digest("hex");
        const existing = mission.delegation as
          | {
              graph_id: string;
              project_id: string;
              plan_digest?: string;
              mission_version: number;
              composition_version: number;
            }
          | undefined;
        if (existing && existing.plan_digest === planDigest)
          return {
            delegation: existing,
            mission_version: mission.version,
            graph: dag.get(existing.graph_id, owner, request.body.project_id),
            plan
          };
        if (existing) return reply.code(409).send({ error: "STARS_TEAM_ALREADY_BOUND" });
        try {
          const graph = dag.create(request.body.project_id, owner, owner, {
            client_request_id: `stars-delegation:${mission.id}:${plan.mission_version}:${plan.composition_version}`,
            title:
              typeof mission.goal === "string" && mission.goal ? mission.goal : "Stars mission",
            nodes: plan.nodes
          });
          const delegation = {
            graph_id: graph.id,
            project_id: request.body.project_id,
            plan_digest: planDigest,
            mission_version: plan.mission_version,
            composition_version: plan.composition_version
          };
          const saved = store.save(
            { ...mission, version: mission.version + 1, delegation },
            owner,
            mission.version
          );
          return { delegation, mission_version: saved.version, graph, plan };
        } catch (cause) {
          if (cause instanceof StarsMissionStoreConflict || cause instanceof WorkDagConflict)
            return reply.code(409).send({ error: cause.message });
          throw cause;
        }
      }
    );
  }

  if (dag) {
    app.post<{
      Params: { id: string };
      Body: { expected_version: number; max_model_requests: number; auto_repair?: true };
    }>(
      base + "/:id/delegation/execute",
      {
        schema: {
          params,
          body: Type.Object(
            {
              expected_version: Type.Integer({ minimum: 1 }),
              max_model_requests: Type.Integer({ minimum: 3, maximum: 96 }),
              auto_repair: Type.Optional(Type.Literal(true))
            },
            { additionalProperties: false }
          )
        }
      },
      (request, reply) => {
        const identity = identityFor(request);
        const owner = identity.owner_id;
        if (identity.actor_kind !== "owner" || identity.actor_id !== owner)
          return reply.code(403).send({ error: "STARS_OWNER_CONTROL_REQUIRED" });
        const mission = store.get(request.params.id, owner);
        if (!mission) return reply.code(404).send({ error: "STARS_MISSION_NOT_FOUND" });
        const delegation = mission.delegation as
          { graph_id: string; project_id: string } | undefined;
        if (!delegation) return reply.code(409).send({ error: "STARS_NOT_DELEGATED" });
        if (mission.version !== request.body.expected_version)
          return reply.code(409).send({ error: "STALE_MISSION_VERSION" });
        try {
          const current = dag.get(delegation.graph_id, owner, delegation.project_id);
          if (!current) return reply.code(404).send({ error: "STARS_RUN_NOT_FOUND" });
          if (current.execution) {
            if (
              current.execution.max_model_requests !== request.body.max_model_requests ||
              current.execution.auto_repair !== request.body.auto_repair
            )
              return reply.code(409).send({ error: "STARS_PLAN_ALREADY_STARTED" });
            return { graph: current, armed_version: current.version };
          }
          const armed = dag.control(delegation.graph_id, owner, {
            version: current.version,
            action: "run_plan",
            acknowledge_cost: true,
            max_model_requests: request.body.max_model_requests,
            ...(request.body.auto_repair ? { auto_repair: true } : {})
          });
          dag.advance(delegation.graph_id);
          return {
            graph: dag.get(delegation.graph_id, owner, delegation.project_id),
            armed_version: armed.version
          };
        } catch (cause) {
          if (cause instanceof WorkDagConflict || cause instanceof StarsMissionStoreConflict)
            return reply.code(409).send({ error: cause.message });
          throw cause;
        }
      }
    );
  }

  app.post<{ Body: CreateStarsMission }>(
    base,
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { body: CreateStarsMissionSchema }
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const identity = identityFor(request);
      if (!ownerAccount(identity))
        return reply.code(403).send({ error: "STARS_OWNER_CONTROL_REQUIRED" });
      const owner = identity.owner_id;
      if (isStarsOrganizationScope(request.body.team_scope))
        return reply.code(409).send({ error: "ORGANIZATION_DRAFT_ONLY" });
      const id = "mission-" + request.body.client_request_id;
      const existing = store.get(id, owner);
      if (existing)
        return existing.team_scope === request.body.team_scope &&
          (existing.admission_goal ?? existing.goal) === (request.body.goal?.trim() ?? "")
          ? existing
          : reply.code(409).send({ error: "STARS_MISSION_REQUEST_CONFLICT" });
      const mission = createStarsMission({
        id,
        team_scope: request.body.team_scope,
        ...(request.body.goal !== undefined ? { goal: request.body.goal } : {})
      });
      return store.save(
        { ...mission, admission_goal: mission.goal, author_id: identity.actor_id },
        owner,
        0
      );
    }
  );

  const projectIdFor = (teamScope: string) => teamScope;

  const withTeamBinding = (
    mission: Record<string, unknown>,
    owner: string,
    actor: string
  ): Record<string, unknown> => {
    const stored = mission.team_binding as
      { composition_id?: string; project_id?: string } | undefined;
    if (!teamRuns || !stored?.composition_id || !stored.project_id) return mission;
    const live = teamRuns.parts(
      { owner_id: owner, actor_id: actor },
      stored.project_id,
      stored.composition_id
    );
    const merged = starsTeamStatus(live.parts, stored as Parameters<typeof starsTeamStatus>[1]);
    return { ...mission, team_binding: merged };
  };

  const withExecution = (mission: StoredStarsMission, owner: string) => {
    const run = mission.execution as MissionRun | undefined;
    if (!run) {
      const delegation = mission.delegation as
        { graph_id: string; project_id: string; composition_version: number } | undefined;
      if (!delegation) return mission;
      return {
        ...mission,
        execution_status: starsRuntimeStatus(
          delegation,
          dag?.get(delegation.graph_id, owner, delegation.project_id),
          orgStore?.version(mission.team_scope, owner, delegation.composition_version) ?? null
        )
      };
    }
    const graph = dag?.get(run.graph_id, owner, run.project_id);
    const parts =
      graph &&
      teamRuns?.parts(
        { owner_id: owner, actor_id: graph.actor_id },
        run.project_id,
        run.composition_id,
        run.graph_id
      ).parts;
    const complete =
      graph?.nodes.length && graph.nodes.every((node) => node.status === "completed");
    const cancelled =
      graph?.nodes.some((node) => node.status === "cancelled") &&
      graph.nodes.every((node) => ["completed", "failed", "cancelled"].includes(node.status));
    return {
      ...mission,
      execution_status: starsRuntimeStatus(run, graph, null, {
        manager_node_id: run.manager_node_id,
        parts: parts ?? []
      }),
      runtime: graph
        ? {
            mode: graph.mode,
            status: complete
              ? "completed"
              : cancelled
                ? "cancelled"
                : (graph.execution?.status ?? "awaiting_owner_run"),
            reason: graph.execution?.reason ?? null,
            version: graph.version,
            nodes: graph.nodes.map(({ id, title, status, depends_on, artifacts, attempts }) => ({
              id,
              title,
              status,
              depends_on,
              artifact_count: artifacts.length,
              instance_id: parts?.find((part) => part.node_id === id)?.instance_id ?? null,
              attempts: attempts.length
            }))
          }
        : null
    };
  };

  app.post<{
    Params: { id: string };
    Body: {
      expected_version: number;
      composition_id: string;
      manager_instance_id: string;
      work_files_sha256?: string;
      order_workers?: OrderWorkers;
    };
  }>(
    base + "/:id/execution",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          {
            expected_version: Type.Integer({ minimum: 1 }),
            composition_id: Type.String({ pattern: "^[a-f0-9]{64}$" }),
            manager_instance_id: EntityIdSchema,
            work_files_sha256: Type.Optional(Type.String({ pattern: "^[a-f0-9]{64}$" })),
            order_workers: Type.Optional(
              Type.Object(
                { pricing: EntityIdSchema, stock: EntityIdSchema },
                { additionalProperties: false }
              )
            )
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const identity = identityFor(request);
      if (!ownerAccount(identity))
        return reply.code(403).send({ error: "STARS_OWNER_CONTROL_REQUIRED" });
      const owner = identity.owner_id;
      const mission = store.get(request.params.id, owner);
      if (!mission || !projects?.getProject(mission.team_scope, owner))
        return reply.code(404).send({ error: "STARS_PROJECT_NOT_FOUND" });
      if (!dag || !teamRuns) return reply.code(503).send({ error: "STARS_EXECUTION_UNAVAILABLE" });
      if (mission.delegation) return reply.code(409).send({ error: "STARS_TEAM_ALREADY_BOUND" });
      const existing = mission.execution as
        | (MissionRun & {
            manager_instance_id: string;
            order_workers?: OrderWorkers;
            work_files_sha256?: string;
          })
        | undefined;
      const { expected_version, composition_id, manager_instance_id, order_workers } = request.body;
      if (existing) {
        return existing.composition_id === composition_id &&
          existing.manager_instance_id === manager_instance_id &&
          existing.work_files_sha256 === request.body.work_files_sha256 &&
          existing.order_workers?.pricing === order_workers?.pricing &&
          existing.order_workers?.stock === order_workers?.stock
          ? withExecution(mission, owner)
          : reply.code(409).send({ error: "STARS_TEAM_ALREADY_BOUND" });
      }
      if (
        mission.version !== expected_version ||
        mission.stage !== "working" ||
        typeof mission.goal !== "string"
      )
        return reply.code(409).send({ error: "STARS_MISSION_NOT_READY" });
      try {
        const source = mission.automation_source as
          { run_id: string; goal: string; files?: StarsWorkFiles } | undefined;
        const inputs = request.body.work_files_sha256 ? source?.files : undefined;
        if (request.body.work_files_sha256) {
          if (
            !inputs ||
            inputs.sha256 !== request.body.work_files_sha256 ||
            mission.goal !== source?.goal ||
            mission.id !== "mission-work-" + source?.run_id
          )
            return reply.code(409).send({ error: "STARS_WORK_FILES_CHANGED" });
          dag.starsWorkEvidence(owner, mission.team_scope, inputs);
        }
        const planned = mission as Parameters<typeof applyStarsMissionEvent>[0];
        const brief = planned.brief;
        if (!!mission.order_review_sha256 !== !!order_workers)
          return reply.code(409).send({ error: "STARS_ORDER_ROLES_REQUIRED" });
        let memberTasks: Map<string, string> | undefined;
        if (order_workers) {
          if (
            mission.goal !== mission.admission_goal ||
            createHash("sha256").update(mission.goal).digest("hex") !==
              mission.order_review_sha256 ||
            planned.agents.length !== 3
          )
            return reply.code(409).send({ error: "STARS_ORDER_PLAN_CHANGED" });
          memberTasks = new Map();
          for (const [role, id] of Object.entries({
            manager: manager_instance_id,
            ...order_workers
          })) {
            const agent = planned.agents.find(
              (item) => item.id === role && item.status !== "replaced"
            );
            if (
              !agent ||
              memberTasks.has(id) ||
              agent.role !== (role === "manager" ? "manager" : "executor")
            )
              return reply.code(409).send({ error: "STARS_ORDER_ROLES_INVALID" });
            memberTasks.set(id, agent.task);
          }
        }
        // Carry the immutable brief into every real Work part; do not silently
        // discard acceptance criteria when binding a mission to a team.
        const goal = [
          mission.goal,
          ...(brief?.input_versions.length
            ? ["Входные версии: " + brief.input_versions.join("; ")]
            : []),
          ...(brief?.criteria.length ? ["Критерии: " + brief.criteria.join("; ")] : []),
          ...(brief?.acceptance_rules.length
            ? ["Условия приёмки: " + brief.acceptance_rules.join("; ")]
            : [])
        ].join("\n\n");
        const active = teamRuns.activate(identity, mission.team_scope, composition_id, {
          runKey: "stars:" + createHash("sha256").update(mission.id).digest("hex"),
          goal,
          managerInstance: manager_instance_id,
          ...(memberTasks ? { memberTasks } : {})
        });
        const graph = dag.get(active.graph_id, owner, mission.team_scope);
        const managerNode = graph?.nodes.find((node) => node.id === active.manager_node_id);
        if (!graph || !managerNode || managerNode.depends_on.length !== graph.nodes.length - 1)
          return reply.code(409).send({ error: "STARS_TEAM_DOES_NOT_MATCH" });
        const execution = {
          project_id: mission.team_scope,
          composition_id,
          graph_id: active.graph_id,
          manager_node_id: managerNode.id,
          manager_instance_id,
          ...(inputs ? { work_files_sha256: inputs.sha256 } : {}),
          ...(order_workers ? { order_workers } : {})
        };
        return withExecution(
          store.bindExecution(
            { ...mission, version: mission.version + 1, execution },
            owner,
            mission.version,
            () => {
              if (inputs) dag.bindStarsWorkFiles(graph, mission.id, inputs);
            }
          ),
          owner
        );
      } catch (error) {
        if (error instanceof AgentTeamRunNotFoundError)
          return reply.code(404).send({ error: "STARS_TEAM_NOT_FOUND" });
        if (error instanceof AgentTeamRunValidationError)
          return reply.code(409).send({ error: "STARS_TEAM_INVALID", message: error.message });
        if (
          error instanceof StarsMissionStoreConflict ||
          error instanceof WorkDagConflict ||
          error instanceof ManagerWorkConflict
        )
          return reply.code(409).send({ error: error.message });
        throw error;
      }
    }
  );

  app.post<{ Params: { id: string }; Body: { node_id: string; expected_instance_id: string } }>(
    base + "/:id/execution/replace",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          { node_id: EntityIdSchema, expected_instance_id: EntityIdSchema },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const identity = identityFor(request);
      if (!ownerAccount(identity))
        return reply.code(403).send({ error: "STARS_OWNER_CONTROL_REQUIRED" });
      const mission = store.get(request.params.id, identity.owner_id);
      const run = mission?.execution as MissionRun | undefined;
      if (
        !mission ||
        !run ||
        !teamRuns ||
        !dag?.owns(run.graph_id, identity.owner_id, run.project_id)
      )
        return reply.code(404).send({ error: "STARS_RUN_NOT_FOUND" });
      if (request.body.node_id === run.manager_node_id)
        return reply.code(409).send({ error: "STARS_ONLY_WORKERS_CAN_BE_REPLACED" });
      try {
        let saved = mission;
        teamRuns.replaceFailedPart(
          identity,
          run.project_id,
          run.composition_id,
          run.graph_id,
          request.body.node_id,
          request.body.expected_instance_id,
          (workId, replacedAt) => {
            const graph = dag.get(run.graph_id, identity.owner_id, run.project_id);
            const node = graph?.nodes.find((item) => item.id === request.body.node_id);
            const attempt = node?.attempts.at(-1);
            if (
              graph?.mode !== "active" ||
              graph.archived_at ||
              node?.status !== "failed" ||
              !attempt ||
              attempt.work_id !== workId
            )
              throw new AgentTeamRunValidationError("Failed attempt is no longer current");
            const history = (mission.replacement_history ?? []) as Array<{
              node_id: string;
              attempt: number;
            }>;
            if (history.some((item) => item.node_id === node.id && item.attempt === attempt.number))
              throw new AgentTeamRunValidationError("This attempt already has a replacement");
            // Keep only an outcome summary. Never copy agent identities, inputs,
            // filenames, tool output, failure details or the critic's free text.
            const verdict = node.result?.review?.verdict;
            const result = {
              node_id: node.id,
              attempt: attempt.number,
              status: "failed",
              review: verdict === "PASS" || verdict === "FAIL" ? verdict : null,
              published_files: node.artifacts.filter((file) => file.published).length,
              replaced_at: replacedAt
            };
            saved = store.save(
              {
                ...mission,
                version: mission.version + 1,
                replacement_history: [...history, result]
              },
              identity.owner_id,
              mission.version
            );
          }
        );
        return withExecution(saved, identity.owner_id);
      } catch (error) {
        if (error instanceof StarsMissionStoreConflict || error instanceof WorkDagConflict)
          return reply.code(409).send({ error: error.message });
        if (error instanceof AgentTeamRunNotFoundError)
          return reply.code(404).send({ error: "STARS_PART_NOT_FOUND" });
        if (
          error instanceof AgentTeamRunValidationError ||
          error instanceof AgentInstanceValidationError
        )
          return reply
            .code(409)
            .send({ error: "STARS_REPLACEMENT_INVALID", message: error.message });
        throw error;
      }
    }
  );

  app.post<{ Params: { id: string }; Body: { expected_version: number } }>(
    base + "/:id/execution/cancel",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          { expected_version: Type.Integer({ minimum: 1 }) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const identity = identityFor(request);
      if (!ownerAccount(identity))
        return reply.code(403).send({ error: "STARS_OWNER_CONTROL_REQUIRED" });
      const owner = identity.owner_id;
      const mission = store.get(request.params.id, owner);
      const run = mission?.execution as MissionRun | undefined;
      if (!mission || !run || !dag?.owns(run.graph_id, owner, run.project_id))
        return reply.code(404).send({ error: "STARS_RUN_NOT_FOUND" });
      const graph = dag.get(run.graph_id, owner, run.project_id);
      if (!graph) return reply.code(404).send({ error: "STARS_RUN_NOT_FOUND" });
      // Preserve the legacy acknowledgement on replay, including after a lost response.
      if (!graph.nodes.some((node) => ["pending", "running", "blocked"].includes(node.status)))
        return withExecution(mission, owner);
      try {
        // Fence the entire mission before cancelling its children, as /execution/control does.
        dag.controlMissionMode(
          graph.id,
          owner,
          run.project_id,
          request.body.expected_version,
          "cancel"
        );
        return withExecution(mission, owner);
      } catch (error) {
        if (error instanceof WorkDagConflict || error instanceof ManagerWorkConflict)
          return reply.code(409).send({ error: error.message });
        throw error;
      }
    }
  );

  app.post<{
    Params: { id: string };
    Body: { expected_version: number; action: "pause" | "resume" | "cancel" };
  }>(
    base + "/:id/execution/control",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          {
            expected_version: Type.Integer({ minimum: 1 }),
            action: Type.Union([
              Type.Literal("pause"),
              Type.Literal("resume"),
              Type.Literal("cancel")
            ])
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const identity = identityFor(request);
      const owner = identity.owner_id;
      const mission = store.get(request.params.id, owner);
      const run = (mission?.execution ?? mission?.delegation) as
        { graph_id: string; project_id: string } | undefined;
      if (!mission || !run || !dag?.owns(run.graph_id, owner, run.project_id))
        return reply.code(404).send({ error: "STARS_RUN_NOT_FOUND" });
      if (identity.actor_kind !== "owner" || identity.actor_id !== owner)
        return reply.code(403).send({ error: "STARS_OWNER_CONTROL_REQUIRED" });
      try {
        dag.controlMissionMode(
          run.graph_id,
          owner,
          run.project_id,
          request.body.expected_version,
          request.body.action
        );
        if (request.body.action === "resume") dag.advance(run.graph_id);
        return withExecution(mission, owner);
      } catch (error) {
        if (error instanceof WorkDagConflict || error instanceof ManagerWorkConflict)
          return reply.code(409).send({ error: error.message });
        throw error;
      }
    }
  );

  app.post<{ Params: { id: string }; Body: { expected_version: number } }>(
    base + "/:id/execution/accept",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          { expected_version: Type.Integer({ minimum: 1 }) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const identity = identityFor(request);
      const owner = identity.owner_id;
      const mission = store.get(request.params.id, owner);
      const run = mission?.execution as MissionRun | undefined;
      if (!mission || !run || !dag) return reply.code(404).send({ error: "STARS_RUN_NOT_FOUND" });
      if (identity.actor_kind !== "owner" || identity.actor_id !== owner)
        return reply.code(403).send({ error: "STARS_OWNER_ACCEPTANCE_REQUIRED" });
      const accepted = mission.execution_acceptance as AcceptedResult | undefined;
      if (accepted) {
        if (accepted.accepted_by !== owner || accepted.graph_id !== run.graph_id)
          return reply.code(409).send({ error: "STARS_ACCEPTANCE_REQUIRED" });
        if (accepted.graph_version === request.body.expected_version)
          return withExecution(mission, owner);
        if (mission.work_continuation)
          return reply.code(409).send({ error: "STARS_RESULT_ALREADY_ACCEPTED" });
      }
      const graph = dag.get(run.graph_id, owner, run.project_id);
      if (!graph) return reply.code(404).send({ error: "STARS_RUN_NOT_FOUND" });
      if (graph.version !== request.body.expected_version)
        return reply.code(409).send({ error: "STALE_DAG" });
      const manager = graph.nodes.find((node) => node.id === run.manager_node_id);
      if (
        graph.archived_at ||
        graph.mode !== "active" ||
        !graph.nodes.every((node) => node.status === "completed" && node.artifacts.length > 0) ||
        manager?.result?.review?.verdict !== "PASS"
      )
        return reply.code(409).send({ error: "STARS_RESULT_NOT_VERIFIED" });
      try {
        if (graph.nodes.some((step) => !dag.starsInputsAllowed(graph, step)))
          return reply.code(409).send({ error: "STARS_MESSAGE_ACCESS_REVOKED" });
        const { files } = dag.results(graph.id, owner);
        const evidence = starsEvidence(files);
        // Metadata changes bump the plan version. A renewed receipt can only
        // bind the same verified files, never silently replace the accepted set.
        const sha256 = createHash("sha256").update(JSON.stringify(evidence)).digest("hex");
        if (accepted && accepted.sha256 !== sha256)
          return reply.code(409).send({ error: "STARS_WORK_FILES_CHANGED" });
        const acceptance = {
          graph_id: graph.id,
          graph_version: graph.version,
          accepted_at: new Date().toISOString(),
          accepted_by: identity.actor_id,
          evidence,
          sha256
        };
        return withExecution(
          store.save(
            {
              ...mission,
              version: mission.version + 1,
              execution_acceptance: acceptance
            },
            owner,
            mission.version
          ),
          owner
        );
      } catch (error) {
        if (error instanceof WorkDagConflict || error instanceof StarsMissionStoreConflict)
          return reply.code(409).send({ error: error.message });
        throw error;
      }
    }
  );

  app.post<{
    Params: { id: string };
    Body: {
      accepted_sha256: string;
      goal: string;
      steps?: string[];
      auto_repair?: boolean;
      max_model_requests?: number;
      acknowledge_cost: true;
    };
  }>(
    base + "/:id/execution/continue-work",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          {
            accepted_sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }),
            goal: Type.String({ minLength: 1, maxLength: 4000, pattern: "\\S" }),
            steps: Type.Optional(
              Type.Array(Type.String({ minLength: 1, maxLength: 4000, pattern: "\\S" }), {
                maxItems: 4
              })
            ),
            auto_repair: Type.Optional(Type.Boolean()),
            max_model_requests: Type.Optional(Type.Integer({ minimum: 3, maximum: 18 })),
            acknowledge_cost: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const identity = identityFor(request);
      if (!ownerAccount(identity))
        return reply.code(403).send({ error: "STARS_OWNER_CONTROL_REQUIRED" });
      const owner = identity.owner_id;
      const mission = store.get(request.params.id, owner);
      const run = mission?.execution as MissionRun | undefined;
      if (
        !mission ||
        !run ||
        !dag ||
        run.project_id !== mission.team_scope ||
        !projects?.getProject(run.project_id, owner)
      )
        return reply.code(404).send({ error: "STARS_RUN_NOT_FOUND" });
      const accepted = mission.execution_acceptance as AcceptedResult | undefined;
      if (
        !accepted ||
        accepted.accepted_by !== owner ||
        accepted.graph_id !== run.graph_id ||
        accepted.sha256 !== request.body.accepted_sha256
      )
        return reply.code(409).send({ error: "STARS_ACCEPTANCE_REQUIRED" });
      const previous = mission.work_continuation as
        { goal: string; steps?: string[]; auto_repair?: boolean; sha256: string } | undefined;
      const goal = request.body.goal.trim();
      const steps = (request.body.steps ?? []).map((s) => s.trim());
      const repair = request.body.auto_repair ?? false;
      const limit = 3 * (1 + steps.length + Number(repair));
      if ((request.body.max_model_requests ?? 3) !== limit)
        return reply.code(400).send({ error: "STARS_PLAN_LIMIT_MISMATCH" });
      if (previous)
        return previous.goal === goal &&
          previous.sha256 === accepted.sha256 &&
          (previous.auto_repair ?? false) === repair &&
          JSON.stringify(previous.steps ?? []) === JSON.stringify(steps)
          ? withExecution(mission, owner)
          : reply.code(409).send({ error: "STARS_ALREADY_CONTINUED" });
      try {
        const graph = dag.get(run.graph_id, owner, run.project_id);
        if (
          !graph ||
          graph.archived_at ||
          graph.mode !== "active" ||
          graph.version !== accepted.graph_version
        )
          return reply.code(409).send({ error: "STALE_DAG" });
        const saved = store.continueInWork(mission, owner, () =>
          dag.startAcceptedStarsWork(
            graph,
            run.manager_node_id,
            goal,
            accepted.sha256,
            steps,
            repair
          )
        );
        return withExecution(saved, owner);
      } catch (error) {
        if (
          error instanceof WorkDagConflict ||
          error instanceof StarsMissionStoreConflict ||
          error instanceof ManagerWorkConflict
        )
          return reply.code(409).send({ error: error.message });
        throw error;
      }
    }
  );

  const published = (identity: IdentityContext, id: string) => {
    const matches = starsProjectAccess(store, membership, identity).filter(
      (access) => access.mission.id === id
    );
    return matches.length === 1 ? matches[0] : undefined;
  };
  const sharedView = (access: NonNullable<ReturnType<typeof published>>) => {
    const { mission, ownerId, role } = access;
    const run = mission.execution as MissionRun | undefined;
    if (
      !run ||
      run.project_id !== access.projectId ||
      starsSharing(mission)?.graph_id !== run.graph_id
    )
      return null;
    const graph = dag?.get(run.graph_id, ownerId, run.project_id);
    if (!graph) return null;
    const parts =
      teamRuns?.parts(
        { owner_id: ownerId, actor_id: graph.actor_id },
        run.project_id,
        run.composition_id,
        run.graph_id
      ).parts ?? [];
    const projected = starsRuntimeStatus(run, graph, null, {
      manager_node_id: run.manager_node_id,
      parts
    });
    const restricted = new Set(
      graph.nodes.filter((step) => !dag?.starsInputsAllowed(graph, step)).map((step) => step.id)
    );
    return {
      id: mission.id,
      version: mission.version,
      goal: mission.goal,
      stage: mission.stage,
      team_scope: run.project_id,
      author_id: mission.author_id ?? ownerId,
      project_role: role,
      execution_status: {
        ...projected,
        nodes: projected.nodes.map((node) => ({
          id: node.id,
          title: node.title,
          status: node.status,
          depends_on: node.depends_on,
          assignee: node.assignee,
          // No free-text feedback, input IDs, files or diagnostics after revocation.
          ...(restricted.has(node.id)
            ? {
                reason: "STARS_MESSAGE_ACCESS_REVOKED",
                attempt: null,
                review: null,
                files: [],
                inputs_revoked: true
              }
            : {
                reason: node.reason,
                attempt: node.attempt ? { number: node.attempt.number } : null,
                review: node.review,
                ...(node.correction ? { correction: node.correction } : {}),
                goal: graph.nodes.find((step) => step.id === node.id)?.goal,
                files: node.files.map(({ id, name, version, sha256, bytes }) => ({
                  id,
                  name,
                  version,
                  sha256,
                  bytes
                }))
              })
        }))
      },
      // A receipt covers the complete manifest, including file names. A
      // filtered manifest would no longer match the original acceptance.
      ...(restricted.size ? {} : { execution_acceptance: mission.execution_acceptance }),
      node_messages: starsNodeMessages(mission).filter(
        (message) => !restricted.has(message.node_id)
      )
    };
  };

  app.post<{ Params: { id: string }; Body: { expected_version: number; enabled: boolean } }>(
    base + "/:id/project-sharing",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          { expected_version: Type.Integer({ minimum: 1 }), enabled: Type.Boolean() },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const identity = identityFor(request);
      const owner = identity.owner_id;
      const mission = ownerAccount(identity) ? store.get(request.params.id, owner) : null;
      const run = mission?.execution as MissionRun | undefined;
      if (!mission || !run || mission.team_scope !== run.project_id)
        return reply.code(404).send({ error: "STARS_MISSION_NOT_FOUND" });
      const graph = dag?.get(run.graph_id, owner, run.project_id);
      if (!graph) return reply.code(404).send({ error: "STARS_RUN_NOT_FOUND" });
      const sharing = starsSharing(mission);
      if (
        (!sharing && !request.body.enabled) ||
        (sharing?.enabled === request.body.enabled && sharing.graph_id === run.graph_id)
      )
        return withExecution(mission, owner);
      if (mission.version !== request.body.expected_version)
        return reply.code(409).send({ error: "STALE_MISSION_VERSION" });
      if (
        request.body.enabled &&
        sharing?.graph_id !== run.graph_id &&
        (graph.execution || graph.nodes.some(({ attempts }) => attempts.length > 0))
      )
        return reply.code(409).send({ error: "STARS_SHARE_BEFORE_RUN" });
      try {
        return withExecution(
          store.save(
            {
              ...mission,
              version: mission.version + 1,
              project_sharing: { enabled: request.body.enabled, graph_id: run.graph_id }
            },
            owner,
            mission.version
          ),
          owner
        );
      } catch (error) {
        if (error instanceof StarsMissionStoreConflict)
          return reply.code(409).send({ error: error.message });
        throw error;
      }
    }
  );

  app.get(base, (request, reply) => {
    reply.header("cache-control", "private, no-store");
    const identity = identityFor(request);
    const own = ownerAccount(identity) ? store.list(identity.owner_id) : [];
    const shared = starsProjectAccess(store, membership, identity);
    const counts = new Map<string, number>();
    for (const { id } of [...own, ...shared.map(({ mission }) => mission)])
      counts.set(id, (counts.get(id) ?? 0) + 1);
    return {
      items: [
        ...own.map((m) =>
          withTeamBinding(withExecution(m, identity.owner_id), identity.owner_id, identity.actor_id)
        ),
        ...shared
          .filter(({ mission }) => counts.get(mission.id) === 1)
          .map(sharedView)
          .filter((view) => view !== null)
      ]
    };
  });

  app.get<{ Params: { id: string } }>(base + "/:id", { schema: { params } }, (request, reply) => {
    reply.header("cache-control", "private, no-store");
    const identity = identityFor(request);
    const mission = ownerAccount(identity) ? store.get(request.params.id, identity.owner_id) : null;
    if (mission) return withExecution(mission, identity.owner_id);
    const access = published(identity, request.params.id);
    const view = access && sharedView(access);
    return view ?? reply.code(404).send({ error: "STARS_MISSION_NOT_FOUND" });
  });

  app.get<{ Params: { id: string }; Querystring: { node_id?: string } }>(
    base + "/:id/project-results.zip",
    {
      schema: {
        params,
        querystring: Type.Object(
          { node_id: Type.Optional(EntityIdSchema) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const identity = identityFor(request);
      const access = published(identity, request.params.id);
      const view = access && sharedView(access);
      if (!access || !view || !dag)
        return reply.code(404).send({ error: "STARS_MISSION_NOT_FOUND" });
      const { node_id } = request.query;
      if (node_id && !view.execution_status.nodes.some((node) => node.id === node_id))
        return reply.code(404).send({ error: "STARS_STEP_NOT_FOUND" });
      if (
        view.execution_status.nodes.some(
          (step) => (!node_id || step.id === node_id) && "inputs_revoked" in step
        )
      )
        return reply.code(409).send({ error: "STARS_MESSAGE_ACCESS_REVOKED" });
      try {
        const archive = dag.resultsArchive(
          view.execution_status.graph_id,
          access.ownerId,
          node_id ? [node_id] : undefined
        );
        return reply
          .header("content-disposition", 'attachment; filename="stars-results.zip"')
          .header("x-content-type-options", "nosniff")
          .type("application/zip")
          .send(archive);
      } catch (error) {
        if (error instanceof WorkDagConflict || error instanceof ManagerWorkConflict)
          return reply.code(409).send({ error: error.message });
        throw error;
      }
    }
  );

  /** Responsible-verified arbitration. The actor is taken from the session and
   * compared to the mission's brief.responsible; body owner/from/role are never
   * evidence. Works even when a WorkDAG is bound (unlike generic events). */
  app.post<{ Params: { id: string }; Body: StarsConflictDecision }>(
    base + "/:id/conflicts/resolve",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params, body: StarsConflictDecisionSchema }
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const identity = identityFor(request);
      if (!ownerAccount(identity) || !collaboration)
        return reply.code(404).send({ error: "COLLABORATION_UNAVAILABLE" });
      const missionOwnerId = collaboration.missionOwner(request.params.id);
      if (!missionOwnerId) return reply.code(404).send({ error: "STARS_MISSION_NOT_FOUND" });
      const mission = store.get(request.params.id, missionOwnerId);
      if (!mission) return reply.code(404).send({ error: "STARS_MISSION_NOT_FOUND" });
      const projectId = (mission as { team_scope?: string }).team_scope;
      if (!projectId) return reply.code(409).send({ error: "MISSION_PROJECT_MISSING" });
      if (
        identity.owner_id !== missionOwnerId &&
        membership?.access(projectId, identity.owner_id, "editor")?.ownerId !== missionOwnerId
      )
        return reply.code(404).send({ error: "STARS_MISSION_NOT_FOUND" });
      const brief = (mission as { brief?: { responsible?: string } }).brief;
      const conflicts = (mission as { conflicts?: unknown[] }).conflicts ?? [];
      if (request.body.conflict_index >= conflicts.length)
        return reply.code(409).send({ error: "CONFLICT_NOT_FOUND" });
      if (!brief?.responsible || identity.actor_id !== brief.responsible)
        return reply.code(403).send({ error: "RESPONSIBLE_ACTOR_REQUIRED" });
      try {
        return collaboration.recordDecision({
          ...request.body,
          missionId: request.params.id,
          owner: missionOwnerId,
          projectId,
          resolvedBy: identity.actor_id
        });
      } catch (error) {
        if (error instanceof CollaborationError)
          return reply.code(409).send({ error: { code: error.code } });
        throw error;
      }
    }
  );

  app.post<{
    Params: { id: string };
    Body: { node_id: string; graph_version: number; client_request_id: string; text: string };
  }>(
    base + "/:id/node-messages",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          {
            node_id: EntityIdSchema,
            graph_version: Type.Integer({ minimum: 1 }),
            client_request_id: Type.String({ format: "uuid" }),
            text: Type.String({ minLength: 1, maxLength: 4000, pattern: "\\S" })
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const identity = identityFor(request);
      const own = ownerAccount(identity) ? store.get(request.params.id, identity.owner_id) : null;
      const access = own ? undefined : published(identity, request.params.id);
      const mission = own ?? access?.mission;
      const owner = own ? identity.owner_id : access?.ownerId;
      const run = mission?.execution as MissionRun | undefined;
      if (!mission || !owner || !run)
        return reply.code(404).send({ error: "STARS_MISSION_NOT_FOUND" });
      if (access?.role === "viewer")
        return reply.code(403).send({ error: "STARS_EDITOR_REQUIRED" });
      const graph = dag?.get(run.graph_id, owner, run.project_id);
      if (!graph || (access && !sharedView(access)))
        return reply.code(404).send({ error: "STARS_RUN_NOT_FOUND" });
      const { client_request_id, node_id, graph_version } = request.body;
      const text = request.body.text.trim();
      const messages = starsNodeMessages(mission);
      const previous = messages.find(
        ({ id, author_id }) => id === client_request_id && author_id === identity.actor_id
      );
      if (previous)
        return previous.node_id === node_id &&
          previous.graph_version === graph_version &&
          previous.text === text
          ? previous
          : reply.code(409).send({ error: "STARS_MESSAGE_REQUEST_CONFLICT" });
      const node = graph.nodes.find(({ id }) => id === node_id);
      if (!node) return reply.code(404).send({ error: "STARS_STEP_NOT_FOUND" });
      if (graph.version !== graph_version) return reply.code(409).send({ error: "STALE_DAG" });
      if (["completed", "cancelled", "failed"].includes(node.status))
        return reply.code(409).send({ error: "STARS_STEP_CLOSED" });
      if (messages.length >= 100) return reply.code(409).send({ error: "STARS_MESSAGE_LIMIT" });
      const message: StarsNodeMessage = {
        id: client_request_id,
        node_id,
        graph_version,
        text,
        author_id: identity.actor_id,
        created_at: new Date().toISOString()
      };
      try {
        store.save(
          { ...mission, version: mission.version + 1, node_messages: [...messages, message] },
          owner,
          mission.version,
          access?.accountId
        );
        return reply.code(201).send(message);
      } catch (error) {
        if (error instanceof StarsMissionStoreConflict)
          return reply.code(409).send({ error: error.message });
        throw error;
      }
    }
  );

  app.post<{
    Params: { id: string };
    Body: { expected_version: number; message_id: string; author_id: string };
  }>(
    base + "/:id/execution/apply-message",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          {
            expected_version: Type.Integer({ minimum: 1 }),
            message_id: Type.String({ format: "uuid" }),
            author_id: EntityIdSchema
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const identity = identityFor(request);
      const owner = identity.owner_id;
      const mission = ownerAccount(identity) ? store.get(request.params.id, owner) : null;
      const run = mission?.execution as MissionRun | undefined;
      if (!mission || !run || !dag)
        return reply.code(404).send({ error: "STARS_MISSION_NOT_FOUND" });
      const { author_id, message_id, expected_version } = request.body;
      const message = starsNodeMessages(mission).find(
        ({ author_id: author, id }) => author === author_id && id === message_id
      );
      const graph = dag.get(run.graph_id, owner, run.project_id);
      const target = graph?.nodes.find(({ id }) => id === message?.node_id);
      if (!message || !graph || !target)
        return reply.code(404).send({ error: "STARS_MESSAGE_NOT_FOUND" });
      // Integration from executor 09: a supplied author_id is data, not
      // authority. Only the message author or the mission owner may apply it.
      // A delegated editor applying another author's message is cross-delivery.
      if (
        identity.actor_id !== message.author_id &&
        !(ownerAccount(identity) && identity.owner_id === owner)
      )
        return reply.code(403).send({ error: "STARS_CROSS_DELIVERY" });
      const marker = `[Stars ${message.author_id}/${message.id}]`;
      if (target.goal.includes(marker)) return withExecution(mission, owner);
      const member =
        message.author_id !== owner &&
        starsSharing(mission)?.enabled &&
        projectAccess(membership, run.project_id, message.author_id, "editor")?.ownerId === owner
          ? membership
              ?.members(run.project_id, owner)
              .members.find(({ account_id }) => account_id === message.author_id)
          : undefined;
      if (message.author_id !== owner && !member?.accepted_at)
        return reply.code(409).send({ error: "STARS_MESSAGE_ACCESS_REVOKED" });
      if (target.attempts.length || !["pending", "blocked"].includes(target.status))
        return reply.code(409).send({ error: "STEP_ALREADY_STARTED" });
      // Applying a message does not make the owner the author of an editor's words.
      const sender = member ? "редактор проекта" : "владелец проекта";
      const goal = `${target.goal}\n\n${marker} Уточнение, подтверждённое владельцем. Автор — пользователь (${sender}).\n${JSON.stringify(message.text)}`;
      if (goal.length > 4000) return reply.code(409).send({ error: "STARS_STEP_BRIEF_LIMIT" });
      try {
        dag.edit(
          graph.id,
          owner,
          expected_version,
          graph.nodes.map(
            ({ id, title, depends_on, requires_critic, priority, deadline, goal: oldGoal }) => ({
              id,
              title,
              depends_on,
              ...(requires_critic !== undefined ? { requires_critic } : {}),
              ...(priority !== undefined ? { priority } : {}),
              ...(deadline !== undefined ? { deadline } : {}),
              goal: id === target.id ? goal : oldGoal
            })
          ),
          member?.accepted_at
            ? {
                nodeId: target.id,
                grant: {
                  mission_id: mission.id,
                  author_id: message.author_id,
                  message_id: message.id,
                  accepted_at: member.accepted_at
                }
              }
            : undefined
        );
        return withExecution(mission, owner);
      } catch (error) {
        if (error instanceof WorkDagConflict || error instanceof ManagerWorkConflict)
          return reply.code(409).send({ error: error.message });
        throw error;
      }
    }
  );

  app.post<{ Params: { id: string }; Body: StarsMissionEvent }>(
    base + "/:id/events",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params, body: StarsMissionEventSchema }
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const identity = identityFor(request);
      if (!ownerAccount(identity))
        return reply.code(403).send({ error: "STARS_OWNER_CONTROL_REQUIRED" });
      const owner = identity.owner_id;
      const current = store.get(request.params.id, owner);
      if (!current) return reply.code(404).send({ error: "STARS_MISSION_NOT_FOUND" });
      if (current.execution) return reply.code(409).send({ error: "STARS_USE_WORK_PLAN" });
      if (request.body.expected_version !== current.version)
        return reply.code(409).send({ error: "STALE_MISSION_VERSION" });
      const { expected_version: _checked, ...event } = request.body;
      void _checked;
      let next;
      try {
        const mission = current as Parameters<typeof applyStarsMissionEvent>[0];
        if (current.delegation) {
          checkDelegatedStarsEvidence(
            dag,
            current.delegation as { graph_id: string; project_id: string },
            owner,
            mission,
            event
          );
        }
        next = applyStarsMissionEvent(mission, event);
      } catch (error) {
        if (error instanceof StarsMissionConflict || error instanceof WorkDagConflict)
          return reply.code(409).send({ error: error.message });
        throw error;
      }
      const savedState = next as unknown as StoredStarsMission & Record<string, unknown>;
      if (event.type === "plan" && Array.isArray(savedState.agents)) {
        const missionId = typeof savedState.id === "string" ? savedState.id : "";
        const teamScope = typeof savedState.team_scope === "string" ? savedState.team_scope : "";
        const binding = bindStarsTeam(
          {
            id: missionId,
            team_scope: teamScope,
            agents: (savedState.agents as Array<{ id: string }>).map((a) => ({ id: a.id }))
          },
          projectIdFor(teamScope)
        );
        savedState.team_binding = binding;
      }
      try {
        return store.save(savedState, owner, current.version);
      } catch (error) {
        if (error instanceof StarsMissionStoreConflict)
          return reply.code(409).send({ error: error.message });
        throw error;
      }
    }
  );
}
