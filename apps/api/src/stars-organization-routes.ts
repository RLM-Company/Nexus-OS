import { starsWatch } from "./stars-watch.js";
import type { StarsWatchCadence } from "@cosmora/contracts";
import {
  StarsProactiveInputSchema,
  StarsProactiveActionSchema,
  OrganizationInitiativeReviewRequestSchema,
  OrganizationInitiativeActionApplySchema,
  type OrganizationInitiativeReviewRequest,
  type OrganizationInitiativeActionApply,
  type StarsProactiveInput,
  type StarsProactiveAction
} from "@cosmora/contracts";
import {
  canAutoEvaluateOrganizationInitiative,
  canProposeOrganizationInitiative,
  nextDispatchAt
} from "@cosmora/core";
import {
  OrganizationMemoryCreateSchema,
  OrganizationMemoryUpdateSchema,
  OrganizationMemoryDeleteSchema,
  type OrganizationMemoryCreate,
  type OrganizationMemoryUpdate,
  type OrganizationMemoryDelete
} from "@cosmora/contracts";
import { OrganizationMemberInviteSchema, type OrganizationMemberInvite } from "@cosmora/contracts";
import {
  OrganizationMeetingInputSchema,
  OrganizationMeetingEventSchema,
  OrganizationMeetingTurnRequestSchema,
  OrganizationMeetingTurnApplySchema,
  OrganizationMeetingRoundRequestSchema,
  OrganizationMeetingRoundStopSchema,
  OrganizationMeetingResolutionRequestSchema,
  OrganizationMeetingResolutionApplySchema,
  type OrganizationMeetingInput,
  type OrganizationMeetingEvent,
  type OrganizationMeetingTurnRequest,
  type OrganizationMeetingTurnApply,
  type OrganizationMeetingRoundRequest,
  type OrganizationMeetingRoundStop,
  type OrganizationMeetingResolutionRequest,
  type OrganizationMeetingResolutionApply
} from "@cosmora/contracts";
import {
  createOrganizationMeeting,
  applyOrganizationMeetingEvent,
  validateOrganizationMeetingRound
} from "@cosmora/core";
import {
  OrganizationHandoverSchema,
  type OrganizationHandover,
  OrganizationTaskPlanInputSchema,
  OrganizationTaskUpdateSchema,
  OrganizationTaskTransferSchema,
  OrganizationTaskRebaseSchema,
  type OrganizationTaskPlanInput,
  type OrganizationTaskUpdate,
  type OrganizationTaskTransfer,
  type OrganizationTaskRebase
} from "@cosmora/contracts";
import {
  organizationTaskPlanView,
  validateOrganizationTaskPlan,
  validateOrganizationTaskUpdate,
  validateOrganizationTaskTransfer,
  validateOrganizationTaskRebase
} from "@cosmora/core";
import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import {
  ManagementProposalInputSchema,
  OrganizationMessageInputSchema,
  type OrganizationMessageInput,
  type ManagementProposalInput,
  StarsOrganizationInputSchema,
  STARS_ORGANIZATION_PREFIX,
  type IdentityContext,
  type StarsOrganization,
  type StarsOrganizationInput
} from "@cosmora/contracts";
import {
  organizationAssignments,
  proposeOrganizationManagement,
  resolveOrganizationRecipients,
  StarsOrganizationValidationError,
  validateOrganizationRevision
} from "@cosmora/core";
import {
  ManagerWorkConflict,
  StarsOrganizationStoreError,
  WorkDagConflict,
  type StarsOrgStore
} from "@cosmora/db";
import type { WorkDagCoordinator } from "./work-dag-coordinator.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { OrganizationCanvasUpdateSchema, type OrganizationCanvasUpdate } from "@cosmora/contracts";

const base = "/api/v1/stars/organizations";
const Scope = Type.String({ pattern: "^org-draft-v1:[0-9a-f]{64}$" });
const Version = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER - 1 });
const params = Type.Object({ teamScope: Scope });
const create = Type.Object(
  {
    client_request_id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,80}$" }),
    configuration: StarsOrganizationInputSchema
  },
  { additionalProperties: false }
);
const update = Type.Object(
  {
    expected_version: Version,
    configuration: StarsOrganizationInputSchema,
    handover: Type.Optional(OrganizationHandoverSchema)
  },
  { additionalProperties: false }
);
const managementRequest = {
  expected_version: Version,
  input: ManagementProposalInputSchema
};
const previewManagement = Type.Object(managementRequest, { additionalProperties: false });
const applyManagement = Type.Object(
  {
    ...managementRequest,
    proposal_id: Type.String({ pattern: "^[0-9a-f]{64}$" }),
    confirm: Type.Literal(true)
  },
  { additionalProperties: false }
);
type ManagementRequest = { expected_version: number; input: ManagementProposalInput };
const view = (record: StarsOrganization) => ({
  ...record,
  assignments: organizationAssignments(record.team_scope, record.configuration),
  execution_enabled: false as const
});

export function registerStarsOrganizationRoutes(
  app: FastifyInstance,
  store: StarsOrgStore,
  identityFor: (request: FastifyRequest) => IdentityContext,
  dag?: WorkDagCoordinator
): void {
  // A roster entry or claimed job title never grants account membership.
  const ownerOnly = (
    request: FastifyRequest,
    reply: FastifyReply,
    action: (identity: IdentityContext) => unknown
  ) => {
    reply.header("cache-control", "private, no-store");
    const identity = identityFor(request);
    if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
      return reply.code(403).send({ error: "STARS_OWNER_REQUIRED" });
    try {
      return action(identity);
    } catch (error) {
      if (error instanceof StarsOrganizationValidationError)
        return reply.code(422).send({ error: error.message });
      if (error instanceof WorkDagConflict || error instanceof ManagerWorkConflict)
        return reply
          .code(["PROJECT_NOT_FOUND", "DAG_NOT_FOUND"].includes(error.message) ? 404 : 409)
          .send({
            error: error.message
          });
      if (error instanceof StarsOrganizationStoreError) {
        const status =
          error.code === "NOT_FOUND" ? 404 : error.code === "OWNER_DATA_FENCED" ? 423 : 409;
        return reply.code(status).send({
          error: error.code,
          ...(error.tasks ? { tasks: error.tasks } : {})
        });
      }
      throw error;
    }
  };

  const watchPath = base + "/:teamScope/watch";
  const watchVersions = {
    expected_version: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 }),
    expected_organization_version: Version
  };
  type WatchVersions = { expected_version: number; expected_organization_version: number };
  app.get<{ Params: { teamScope: string } }>(
    watchPath,
    { validatorCompiler: TypeBoxValidatorCompiler, schema: { params } },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        starsWatch(store, identity.owner_id, request.params.teamScope)
      )
  );
  app.put<{ Params: { teamScope: string }; Body: WatchVersions & { cadence: StarsWatchCadence } }>(
    watchPath,
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          {
            ...watchVersions,
            cadence: Type.Union([
              Type.Literal("off"),
              Type.Literal("quiet"),
              Type.Literal("normal")
            ])
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        starsWatch(store, identity.owner_id, request.params.teamScope, request.body)
      )
  );
  app.post<{
    Params: { teamScope: string; id: string };
    Body: WatchVersions & { action: "dismiss" | "snooze" };
  }>(
    watchPath + "/:id",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({ teamScope: Scope, id: Type.String({ pattern: "^[a-f0-9]{64}$" }) }),
        body: Type.Object(
          {
            ...watchVersions,
            action: Type.Union([Type.Literal("dismiss"), Type.Literal("snooze")])
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        starsWatch(store, identity.owner_id, request.params.teamScope, {
          ...request.body,
          id: request.params.id
        })
      )
  );

  app.get<{ Params: { teamScope: string } }>(
    base + "/:teamScope/canvas",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.organizationCanvas(request.params.teamScope, identity.owner_id)
      )
  );
  app.put<{ Params: { teamScope: string }; Body: OrganizationCanvasUpdate }>(
    base + "/:teamScope/canvas",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params, body: OrganizationCanvasUpdateSchema }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.saveOrganizationCanvas(request.params.teamScope, identity.owner_id, request.body)
      )
  );

  app.get<{ Querystring: { after?: string } }>(
    base,
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { querystring: Type.Object({ after: Type.Optional(Scope) }) }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.listOrganizations(identity.owner_id, request.query.after)
      )
  );
  app.post<{ Body: { client_request_id: string; configuration: StarsOrganizationInput } }>(
    base,
    { validatorCompiler: TypeBoxValidatorCompiler, schema: { body: create } },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        organizationAssignments(
          STARS_ORGANIZATION_PREFIX + "validation",
          request.body.configuration
        );
        return reply
          .code(201)
          .send(
            view(
              store.createOrganization(
                identity.owner_id,
                identity.actor_id,
                request.body.client_request_id,
                request.body.configuration
              )
            )
          );
      })
  );
  app.get<{ Params: { teamScope: string }; Querystring: { version?: string } }>(
    base + "/:teamScope",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        querystring: Type.Object({
          version: Type.Optional(Type.String({ pattern: "^[1-9][0-9]{0,14}$" }))
        })
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        const record = store.organization(
          request.params.teamScope,
          identity.owner_id,
          request.query.version === undefined ? undefined : Number(request.query.version)
        );
        return record ? view(record) : reply.code(404).send({ error: "NOT_FOUND" });
      })
  );
  app.get<{
    Params: { teamScope: string; participantId: string };
    Querystring: { before?: string };
  }>(
    base + "/:teamScope/agents/:participantId/history",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          participantId: Type.String({ pattern: "^[A-Za-z0-9_-]{1,80}$" })
        }),
        querystring: Type.Object(
          { before: Type.Optional(Type.String({ pattern: "^[1-9][0-9]{0,14}$" })) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.organizationAgentHistory(
          request.params.teamScope,
          identity.owner_id,
          request.params.participantId,
          request.query.before === undefined ? undefined : Number(request.query.before)
        )
      )
  );
  app.get<{ Params: { teamScope: string } }>(
    base + "/:teamScope/resources",
    { validatorCompiler: TypeBoxValidatorCompiler, schema: { params } },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const org = store.organization(request.params.teamScope, identity.owner_id);
        if (!org) return reply.code(404).send({ error: "NOT_FOUND" });
        return dag.organizationResources(identity.owner_id, org);
      })
  );
  app.put<{
    Params: { teamScope: string };
    Body: {
      expected_version: number;
      configuration: StarsOrganizationInput;
      handover?: OrganizationHandover;
    };
  }>(
    base + "/:teamScope",
    { validatorCompiler: TypeBoxValidatorCompiler, schema: { params, body: update } },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        organizationAssignments(request.params.teamScope, request.body.configuration);
        const previous = store.organization(request.params.teamScope, identity.owner_id);
        if (!previous) return reply.code(404).send({ error: "NOT_FOUND" });
        if (previous.version !== request.body.expected_version)
          return reply.code(409).send({ error: "STALE_VERSION" });
        validateOrganizationRevision(previous.configuration, request.body.configuration);
        return view(
          store.replaceOrganization(
            request.params.teamScope,
            identity.owner_id,
            identity.actor_id,
            request.body.expected_version,
            request.body.configuration,
            undefined,
            request.body.handover
              ? {
                  input: request.body.handover,
                  transfer: validateOrganizationTaskTransfer,
                  rebase: validateOrganizationTaskRebase
                }
              : undefined
          )
        );
      })
  );

  app.post<{ Params: { teamScope: string }; Body: ManagementRequest }>(
    base + "/:teamScope/management/preview",
    { validatorCompiler: TypeBoxValidatorCompiler, schema: { params, body: previewManagement } },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        const previous = store.organization(request.params.teamScope, identity.owner_id);
        if (!previous) return reply.code(404).send({ error: "NOT_FOUND" });
        if (previous.version !== request.body.expected_version)
          return reply.code(409).send({ error: "STALE_VERSION" });
        return proposeOrganizationManagement(previous, request.body.input);
      })
  );
  app.post<{
    Params: { teamScope: string };
    Body: ManagementRequest & { proposal_id: string; confirm: true };
  }>(
    base + "/:teamScope/management/apply",
    { validatorCompiler: TypeBoxValidatorCompiler, schema: { params, body: applyManagement } },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        const previous = store.organization(request.params.teamScope, identity.owner_id);
        if (!previous) return reply.code(404).send({ error: "NOT_FOUND" });
        if (previous.version !== request.body.expected_version)
          return reply.code(409).send({ error: "STALE_VERSION" });
        const proposal = proposeOrganizationManagement(previous, request.body.input);
        if (proposal.proposal_id !== request.body.proposal_id)
          return reply.code(409).send({ error: "PROPOSAL_MISMATCH" });
        return view(
          store.replaceOrganization(
            previous.team_scope,
            identity.owner_id,
            identity.actor_id,
            previous.version,
            proposal.configuration,
            {
              proposal_id: proposal.proposal_id,
              base_version: previous.version,
              source: proposal.source
            }
          )
        );
      })
  );

  app.get<{ Params: { teamScope: string }; Querystring: { before?: string } }>(
    base + "/:teamScope/messages",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        querystring: Type.Object(
          { before: Type.Optional(Type.String({ pattern: "^[1-9][0-9]{0,14}$" })) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.organizationMessages(
          request.params.teamScope,
          identity.owner_id,
          request.query.before === undefined ? undefined : Number(request.query.before)
        )
      )
  );
  app.post<{ Params: { teamScope: string }; Body: OrganizationMessageInput }>(
    base + "/:teamScope/messages",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params, body: OrganizationMessageInputSchema }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.recordOrganizationMessage(
          request.params.teamScope,
          identity.owner_id,
          identity.actor_id,
          request.body,
          resolveOrganizationRecipients
        )
      )
  );

  app.get<{ Params: { teamScope: string }; Querystring: { after?: string } }>(
    base + "/:teamScope/task-plans",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        querystring: Type.Object(
          { after: Type.Optional(Type.String({ pattern: "^[a-f0-9-]{36}$" })) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        const current = store.organization(request.params.teamScope, identity.owner_id);
        if (!current) return reply.code(404).send({ error: "NOT_FOUND" });
        const page = store.organizationTaskPlans(
          current.team_scope,
          identity.owner_id,
          request.query.after
        );
        return {
          items: page.items.map((plan) => organizationTaskPlanView(plan, current)),
          next_cursor: page.next_cursor
        };
      })
  );
  app.post<{ Params: { teamScope: string }; Body: OrganizationTaskPlanInput }>(
    base + "/:teamScope/task-plans",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params, body: OrganizationTaskPlanInputSchema }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        const plan = store.createOrganizationTaskPlan(
          request.params.teamScope,
          identity.owner_id,
          identity.actor_id,
          request.body,
          validateOrganizationTaskPlan
        );
        const current = store.organization(request.params.teamScope, identity.owner_id)!;
        return organizationTaskPlanView(plan, current);
      })
  );
  app.post<{
    Params: { teamScope: string; planId: string };
    Body: {
      project_id: string;
      expected_plan_version: number;
      expected_organization_version: number;
      confirm: true;
    };
  }>(
    base + "/:teamScope/task-plans/:planId/stage",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: Type.Object(
          {
            project_id: Type.String({ minLength: 1, maxLength: 160 }),
            expected_plan_version: Version,
            expected_organization_version: Version,
            confirm: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        return store.withOrganizationTaskPlan(
          request.params.teamScope,
          identity.owner_id,
          request.params.planId,
          request.body.expected_organization_version,
          request.body.expected_plan_version,
          (plan, org) => {
            const graph = dag.stageOrganizationPlan(
              request.body.project_id,
              identity.owner_id,
              identity.actor_id,
              plan,
              org
            );
            return {
              graph_id: graph.id,
              project_id: graph.project_id,
              status: "staged_not_executable",
              execution_enabled: false
            };
          }
        );
      })
  );
  app.post<{
    Params: { teamScope: string; planId: string };
    Body: {
      project_id: string;
      graph_id: string;
      expected_graph_version: number;
      expected_plan_version: number;
      expected_organization_version: number;
      node_id: string;
      acknowledge_cost: true;
      confirm: true;
      communication?: {
        experience?: "personal" | "network";
        recipient_assignment_ids: string[];
        inbox_sequences: number[];
      };
      management?: { target_node_ids: string[] };
      creation?: { assignment_ids: string[] };
    };
  }>(
    base + "/:teamScope/task-plans/:planId/dispatch",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: Type.Object(
          {
            project_id: Type.String({ minLength: 1, maxLength: 160 }),
            graph_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            expected_graph_version: Version,
            expected_plan_version: Version,
            expected_organization_version: Version,
            node_id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,60}$" }),
            acknowledge_cost: Type.Literal(true),
            confirm: Type.Literal(true),
            creation: Type.Optional(
              Type.Object(
                {
                  assignment_ids: Type.Array(Type.String({ pattern: "^[A-Za-z0-9_-]{1,80}$" }), {
                    minItems: 1,
                    maxItems: 8,
                    uniqueItems: true
                  })
                },
                { additionalProperties: false }
              )
            ),
            management: Type.Optional(
              Type.Object(
                {
                  target_node_ids: Type.Array(Type.String({ pattern: "^[A-Za-z0-9_-]{1,60}$" }), {
                    minItems: 1,
                    maxItems: 4,
                    uniqueItems: true
                  })
                },
                { additionalProperties: false }
              )
            ),
            communication: Type.Optional(
              Type.Object(
                {
                  experience: Type.Optional(
                    Type.Union([Type.Literal("personal"), Type.Literal("network")])
                  ),
                  recipient_assignment_ids: Type.Array(
                    Type.String({ pattern: "^[A-Za-z0-9_-]{1,80}$" }),
                    {
                      maxItems: 4,
                      uniqueItems: true
                    }
                  ),
                  inbox_sequences: Type.Array(
                    Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
                    {
                      maxItems: 8,
                      uniqueItems: true
                    }
                  )
                },
                { additionalProperties: false }
              )
            )
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        return store.withOrganizationTaskPlan(
          request.params.teamScope,
          identity.owner_id,
          request.params.planId,
          request.body.expected_organization_version,
          request.body.expected_plan_version,
          (plan, org) => {
            const work = dag.dispatchOrganizationNode(
              request.body.project_id,
              identity.owner_id,
              identity.actor_id,
              request.body.graph_id,
              request.body.expected_graph_version,
              request.body.node_id,
              plan,
              org,
              request.body.communication,
              undefined,
              request.body.management,
              undefined,
              undefined,
              undefined,
              undefined,
              request.body.creation
            );
            return { work_id: work.id, status: work.status, graph_id: request.body.graph_id };
          }
        );
      })
  );
  app.post<{
    Params: { teamScope: string; planId: string };
    Body: {
      project_id: string;
      graph_id: string;
      expected_graph_version: number;
      expected_plan_version: number;
      expected_organization_version: number;
      manager_work_id: string;
      artifact_sha256: string;
      confirm: true;
      acknowledge_cost: true;
    };
  }>(
    base + "/:teamScope/task-plans/:planId/apply-delegation",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: Type.Object(
          {
            project_id: Type.String({ minLength: 1, maxLength: 160 }),
            graph_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            expected_graph_version: Version,
            expected_plan_version: Version,
            expected_organization_version: Version,
            manager_work_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            artifact_sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }),
            confirm: Type.Literal(true),
            acknowledge_cost: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const body = request.body;
        return store.withOrganizationTaskPlan(
          request.params.teamScope,
          identity.owner_id,
          request.params.planId,
          body.expected_organization_version,
          body.expected_plan_version,
          (plan, org) =>
            dag.applyOrganizationDelegation(
              body.project_id,
              identity.owner_id,
              body.graph_id,
              body.expected_graph_version,
              body.manager_work_id,
              body.artifact_sha256,
              plan,
              org
            )
        );
      })
  );
  app.post<{
    Params: { teamScope: string; planId: string };
    Body: {
      project_id: string;
      graph_id: string;
      expected_graph_version: number;
      expected_plan_version: number;
      expected_organization_version: number;
      manager_work_id: string;
      wait_minutes: number;
      confirm: true;
      acknowledge_cost: true;
    };
  }>(
    base + "/:teamScope/task-plans/:planId/arm-coordination",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: Type.Object(
          {
            project_id: Type.String({ minLength: 1, maxLength: 160 }),
            graph_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            expected_graph_version: Version,
            expected_plan_version: Version,
            expected_organization_version: Version,
            manager_work_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            wait_minutes: Type.Integer({ minimum: 1, maximum: 60 }),
            confirm: Type.Literal(true),
            acknowledge_cost: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const body = request.body;
        return store.withOrganizationTaskPlan(
          request.params.teamScope,
          identity.owner_id,
          request.params.planId,
          body.expected_organization_version,
          body.expected_plan_version,
          (plan, org) => {
            const graph = dag.armOrganizationCoordination(
              body.project_id,
              identity.owner_id,
              body.graph_id,
              body.expected_graph_version,
              body.manager_work_id,
              body.wait_minutes,
              plan,
              org
            );
            return {
              graph_id: graph.id,
              graph_version: graph.version,
              coordination: graph.organization_coordination
            };
          }
        );
      })
  );
  app.post<{
    Params: { teamScope: string; planId: string };
    Body: { graph_id: string; expected_graph_version: number };
  }>(
    base + "/:teamScope/task-plans/:planId/cancel-coordination",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: Type.Object(
          {
            graph_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            expected_graph_version: Version
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const graph = dag.get(request.body.graph_id, identity.owner_id);
        if (
          !graph?.organization_stage ||
          graph.organization_stage.team_scope !== request.params.teamScope ||
          graph.organization_stage.plan_id !== request.params.planId
        )
          return reply.code(404).send({ error: "DAG_NOT_FOUND" });
        const saved = dag.cancelOrganizationCoordination(
          graph.id,
          identity.owner_id,
          request.body.expected_graph_version
        );
        return {
          graph_id: saved.id,
          graph_version: saved.version,
          coordination: saved.organization_coordination
        };
      })
  );
  app.post<{
    Params: { teamScope: string; planId: string };
    Body: {
      project_id: string;
      graph_id: string;
      expected_graph_version: number;
      expected_plan_version: number;
      expected_organization_version: number;
      node_id: string;
      request_sequence: number;
      wait_minutes: number;
      acknowledge_cost: true;
      confirm: true;
    };
  }>(
    base + "/:teamScope/task-plans/:planId/wait",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: Type.Object(
          {
            project_id: Type.String({ minLength: 1, maxLength: 160 }),
            graph_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            expected_graph_version: Version,
            expected_plan_version: Version,
            expected_organization_version: Version,
            node_id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,60}$" }),
            request_sequence: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
            wait_minutes: Type.Integer({ minimum: 1, maximum: 60 }),
            acknowledge_cost: Type.Literal(true),
            confirm: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const body = request.body;
        return store.withOrganizationTaskPlan(
          request.params.teamScope,
          identity.owner_id,
          request.params.planId,
          body.expected_organization_version,
          body.expected_plan_version,
          (plan, org) => {
            const graph = dag.armOrganizationReplyWait(
              body.project_id,
              identity.owner_id,
              body.graph_id,
              body.expected_graph_version,
              body.node_id,
              body.request_sequence,
              body.wait_minutes,
              plan,
              org
            );
            return {
              graph_id: graph.id,
              graph_version: graph.version,
              wait: graph.nodes.find((n) => n.id === body.node_id)?.organization_wait
            };
          }
        );
      })
  );
  app.post<{
    Params: { teamScope: string; planId: string };
    Body: { graph_id: string; expected_graph_version: number; node_id: string };
  }>(
    base + "/:teamScope/task-plans/:planId/cancel-wait",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: Type.Object(
          {
            graph_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            expected_graph_version: Version,
            node_id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,60}$" })
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const graph = dag.get(request.body.graph_id, identity.owner_id);
        if (
          !graph?.organization_stage ||
          graph.organization_stage.team_scope !== request.params.teamScope ||
          graph.organization_stage.plan_id !== request.params.planId
        )
          return reply.code(404).send({ error: "DAG_NOT_FOUND" });
        const saved = dag.controlOrganizationReplyWait(
          graph.id,
          identity.owner_id,
          request.body.expected_graph_version,
          request.body.node_id
        );
        return {
          graph_id: saved.id,
          graph_version: saved.version,
          wait: saved.nodes.find((n) => n.id === request.body.node_id)?.organization_wait
        };
      })
  );
  app.post<{
    Params: { teamScope: string; planId: string };
    Body: {
      project_id: string;
      graph_id: string;
      expected_graph_version: number;
      expected_plan_version: number;
      expected_organization_version: number;
      node_id: string;
      previous_work_id: string;
      replacement_assignment_id: string;
      reason: string;
      include_team_experience?: true;
      inbox_sequences?: number[];
      confirm: true;
      acknowledge_cost: true;
    };
  }>(
    base + "/:teamScope/task-plans/:planId/reassign",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: Type.Object(
          {
            project_id: Type.String({ minLength: 1, maxLength: 160 }),
            graph_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            expected_graph_version: Version,
            expected_plan_version: Version,
            expected_organization_version: Version,
            node_id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,60}$" }),
            previous_work_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            replacement_assignment_id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,80}$" }),
            reason: Type.String({ minLength: 1, maxLength: 2000, pattern: "\\S" }),
            include_team_experience: Type.Optional(Type.Literal(true)),
            inbox_sequences: Type.Optional(Type.Array(Version, { maxItems: 8, uniqueItems: true })),
            confirm: Type.Literal(true),
            acknowledge_cost: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const body = request.body;
        return store.withOrganizationTaskPlan(
          request.params.teamScope,
          identity.owner_id,
          request.params.planId,
          body.expected_organization_version,
          body.expected_plan_version,
          (plan, org) => {
            const work = dag.reassignOrganizationNode(
              body.project_id,
              identity.owner_id,
              body.graph_id,
              body.expected_graph_version,
              body.node_id,
              body.previous_work_id,
              body.replacement_assignment_id,
              body.reason,
              plan,
              org,
              body.include_team_experience,
              body.inbox_sequences
            );
            return { graph_id: body.graph_id, work_id: work.id, status: work.status };
          }
        );
      })
  );
  app.post<{
    Params: { teamScope: string; planId: string };
    Body: {
      project_id: string;
      graph_id: string;
      expected_graph_version: number;
      expected_plan_version: number;
      expected_organization_version: number;
      node_id: string;
      work_id: string;
      confirm: true;
      acknowledge_cost: true;
    };
  }>(
    base + "/:teamScope/task-plans/:planId/resume-replacement",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: Type.Object(
          {
            project_id: Type.String({ minLength: 1, maxLength: 160 }),
            graph_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            expected_graph_version: Version,
            expected_plan_version: Version,
            expected_organization_version: Version,
            node_id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,60}$" }),
            work_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            confirm: Type.Literal(true),
            acknowledge_cost: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const body = request.body;
        return store.withOrganizationTaskPlan(
          request.params.teamScope,
          identity.owner_id,
          request.params.planId,
          body.expected_organization_version,
          body.expected_plan_version,
          (plan, org) => {
            const work = dag.resumeOrganizationReplacement(
              body.project_id,
              identity.owner_id,
              body.graph_id,
              body.expected_graph_version,
              body.node_id,
              body.work_id,
              plan,
              org
            );
            return { graph_id: body.graph_id, work_id: work.id, status: work.status };
          }
        );
      })
  );
  app.get<{
    Params: { teamScope: string; planId: string };
    Querystring: {
      graph_id: string;
      node_id: string;
      expected_plan_version: number;
      expected_organization_version: number;
    };
  }>(
    base + "/:teamScope/task-plans/:planId/reassignment-candidates",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        querystring: Type.Object(
          {
            graph_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            node_id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,60}$" }),
            expected_plan_version: Version,
            expected_organization_version: Version
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const graph = dag.get(request.query.graph_id, identity.owner_id);
        if (
          !graph?.organization_stage ||
          graph.organization_stage.team_scope !== request.params.teamScope ||
          graph.organization_stage.plan_id !== request.params.planId
        )
          return reply.code(404).send({ error: "DAG_NOT_FOUND" });
        return store.withOrganizationTaskPlan(
          request.params.teamScope,
          identity.owner_id,
          request.params.planId,
          request.query.expected_organization_version,
          request.query.expected_plan_version,
          (plan, org) => ({
            graph_version: graph.version,
            candidates: dag.replacementCandidates(graph, plan, org, request.query.node_id),
            authorized: false
          })
        );
      })
  );
  app.post<{
    Params: { teamScope: string; planId: string };
    Body: {
      project_id: string;
      graph_id: string;
      expected_graph_version: number;
      expected_plan_version: number;
      expected_organization_version: number;
      node_ids: string[];
      max_parallel: number;
      wait_minutes: number;
      confirm: true;
      acknowledge_cost: true;
      acknowledge_dependency_sharing: true;
    };
  }>(
    base + "/:teamScope/task-plans/:planId/run-parallel",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: Type.Object(
          {
            project_id: Type.String({ minLength: 1, maxLength: 160 }),
            graph_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            expected_graph_version: Version,
            expected_plan_version: Version,
            expected_organization_version: Version,
            node_ids: Type.Array(Type.String({ pattern: "^[A-Za-z0-9_-]{1,60}$" }), {
              minItems: 1,
              maxItems: 16,
              uniqueItems: true
            }),
            max_parallel: Type.Integer({ minimum: 1, maximum: 4 }),
            wait_minutes: Type.Integer({ minimum: 1, maximum: 60 }),
            confirm: Type.Literal(true),
            acknowledge_cost: Type.Literal(true),
            acknowledge_dependency_sharing: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const body = request.body;
        return store.withOrganizationTaskPlan(
          request.params.teamScope,
          identity.owner_id,
          request.params.planId,
          body.expected_organization_version,
          body.expected_plan_version,
          (plan, org) => {
            const graph = dag.armOrganizationParallel(
              body.project_id,
              identity.owner_id,
              body.graph_id,
              body.expected_graph_version,
              body.node_ids,
              body.max_parallel,
              body.wait_minutes,
              plan,
              org
            );
            return {
              graph_id: graph.id,
              graph_version: graph.version,
              parallel: graph.organization_parallel
            };
          }
        );
      })
  );
  app.post<{
    Params: { teamScope: string; planId: string };
    Body: {
      project_id: string;
      graph_id: string;
      expected_graph_version: number;
      expected_plan_version: number;
      expected_organization_version: number;
      confirm: true;
      acknowledge_cost: true;
      acknowledge_dependency_sharing: true;
    };
  }>(
    base + "/:teamScope/task-plans/:planId/resume-parallel",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: Type.Object(
          {
            project_id: Type.String({ minLength: 1, maxLength: 160 }),
            graph_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            expected_graph_version: Version,
            expected_plan_version: Version,
            expected_organization_version: Version,
            confirm: Type.Literal(true),
            acknowledge_cost: Type.Literal(true),
            acknowledge_dependency_sharing: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const body = request.body;
        return store.withOrganizationTaskPlan(
          request.params.teamScope,
          identity.owner_id,
          request.params.planId,
          body.expected_organization_version,
          body.expected_plan_version,
          (plan, org) => {
            const graph = dag.resumeOrganizationParallel(
              body.project_id,
              identity.owner_id,
              body.graph_id,
              body.expected_graph_version,
              plan,
              org
            );
            return {
              graph_id: graph.id,
              graph_version: graph.version,
              parallel: graph.organization_parallel
            };
          }
        );
      })
  );
  for (const action of ["pause", "stop"] as const) {
    app.post<{
      Params: { teamScope: string; planId: string };
      Body: { graph_id: string; expected_graph_version: number };
    }>(
      base + "/:teamScope/task-plans/:planId/" + action + "-parallel",
      {
        validatorCompiler: TypeBoxValidatorCompiler,
        schema: {
          params: Type.Object({
            teamScope: Scope,
            planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
          }),
          body: Type.Object(
            {
              graph_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
              expected_graph_version: Version
            },
            { additionalProperties: false }
          )
        }
      },
      (request, reply) =>
        ownerOnly(request, reply, (identity) => {
          if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
          const graph = dag.get(request.body.graph_id, identity.owner_id);
          if (
            !graph?.organization_stage ||
            graph.organization_stage.team_scope !== request.params.teamScope ||
            graph.organization_stage.plan_id !== request.params.planId
          )
            return reply.code(404).send({ error: "DAG_NOT_FOUND" });
          const saved =
            action === "pause"
              ? dag.pauseOrganizationParallel(
                  graph.id,
                  identity.owner_id,
                  request.body.expected_graph_version
                )
              : dag.stopOrganizationParallel(
                  graph.id,
                  identity.owner_id,
                  request.body.expected_graph_version
                );
          return {
            graph_id: saved.id,
            graph_version: saved.version,
            parallel: saved.organization_parallel
          };
        })
    );
  }
  app.post<{
    Params: { teamScope: string; planId: string };
    Body: {
      project_id: string;
      graph_id: string;
      expected_graph_version: number;
      expected_plan_version: number;
      expected_organization_version: number;
      reviewer_node_id: string;
      source_node_id: string;
      source_work_id: string;
      artifact_refs: { id: string; sha256: string }[];
      criteria: string;
      confirm: true;
      acknowledge_cost: true;
      acknowledge_dependency_sharing: true;
    };
  }>(
    base + "/:teamScope/task-plans/:planId/review-result",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: Type.Object(
          {
            project_id: Type.String({ minLength: 1, maxLength: 160 }),
            graph_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            expected_graph_version: Version,
            expected_plan_version: Version,
            expected_organization_version: Version,
            reviewer_node_id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,60}$" }),
            source_node_id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,60}$" }),
            source_work_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            artifact_refs: Type.Array(
              Type.Object(
                {
                  id: Type.String({ minLength: 1, maxLength: 160 }),
                  sha256: Type.String({ pattern: "^[a-f0-9]{64}$" })
                },
                { additionalProperties: false }
              ),
              { minItems: 1, maxItems: 8 }
            ),
            criteria: Type.String({ minLength: 1, maxLength: 2000, pattern: "\\S" }),
            confirm: Type.Literal(true),
            acknowledge_cost: Type.Literal(true),
            acknowledge_dependency_sharing: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const body = request.body;
        return store.withOrganizationTaskPlan(
          request.params.teamScope,
          identity.owner_id,
          request.params.planId,
          body.expected_organization_version,
          body.expected_plan_version,
          (plan, org) => {
            const work = dag.reviewOrganizationResult(
              body.project_id,
              identity.owner_id,
              body.graph_id,
              body.expected_graph_version,
              body.reviewer_node_id,
              {
                source_node_id: body.source_node_id,
                source_work_id: body.source_work_id,
                artifact_refs: body.artifact_refs,
                criteria: body.criteria
              },
              plan,
              org
            );
            return { graph_id: body.graph_id, work_id: work.id, status: work.status };
          }
        );
      })
  );
  app.get<{
    Params: { teamScope: string; planId: string };
    Querystring: {
      graph_id: string;
      reviewer_node_id: string;
      expected_plan_version: number;
      expected_organization_version: number;
    };
  }>(
    base + "/:teamScope/task-plans/:planId/quality-result",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        querystring: Type.Object(
          {
            graph_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            reviewer_node_id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,60}$" }),
            expected_plan_version: Version,
            expected_organization_version: Version
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const graph = dag.get(request.query.graph_id, identity.owner_id);
        if (
          !graph?.organization_stage ||
          graph.organization_stage.team_scope !== request.params.teamScope ||
          graph.organization_stage.plan_id !== request.params.planId
        )
          return reply.code(404).send({ error: "DAG_NOT_FOUND" });
        return store.withOrganizationTaskPlan(
          request.params.teamScope,
          identity.owner_id,
          request.params.planId,
          request.query.expected_organization_version,
          request.query.expected_plan_version,
          (plan, org) => {
            if (
              graph.organization_stage?.plan_version !== plan.version ||
              graph.organization_stage.organization_version !== org.version
            )
              return reply.code(409).send({ error: "ORGANIZATION_DISPATCH_REVOKED" });
            return dag.organizationQualityResult(
              graph.id,
              identity.owner_id,
              request.query.reviewer_node_id
            );
          }
        );
      })
  );
  app.post<{
    Params: { teamScope: string; planId: string };
    Body: {
      project_id: string;
      graph_id: string;
      expected_graph_version: number;
      expected_plan_version: number;
      expected_organization_version: number;
      revision_node_id: string;
      review_node_id: string;
      review_work_id: string;
      report_artifact_id: string;
      report_sha256: string;
      confirm: true;
      acknowledge_cost: true;
      acknowledge_dependency_sharing: true;
    };
  }>(
    base + "/:teamScope/task-plans/:planId/revise-result",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: Type.Object(
          {
            project_id: Type.String({ minLength: 1, maxLength: 160 }),
            graph_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            expected_graph_version: Version,
            expected_plan_version: Version,
            expected_organization_version: Version,
            revision_node_id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,60}$" }),
            review_node_id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,60}$" }),
            review_work_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            report_artifact_id: Type.String({ minLength: 1, maxLength: 160 }),
            report_sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }),
            confirm: Type.Literal(true),
            acknowledge_cost: Type.Literal(true),
            acknowledge_dependency_sharing: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const body = request.body;
        return store.withOrganizationTaskPlan(
          request.params.teamScope,
          identity.owner_id,
          request.params.planId,
          body.expected_organization_version,
          body.expected_plan_version,
          (plan, org) => {
            const work = dag.reviseOrganizationResult(
              body.project_id,
              identity.owner_id,
              body.graph_id,
              body.expected_graph_version,
              body.revision_node_id,
              {
                review_node_id: body.review_node_id,
                review_work_id: body.review_work_id,
                report_artifact_id: body.report_artifact_id,
                report_sha256: body.report_sha256
              },
              plan,
              org
            );
            return { graph_id: body.graph_id, work_id: work.id, status: work.status };
          }
        );
      })
  );
  app.post<{
    Params: { teamScope: string; planId: string };
    Body: {
      project_id: string;
      graph_id: string;
      expected_graph_version: number;
      expected_plan_version: number;
      expected_organization_version: number;
      manager_work_id: string;
      artifact_sha256: string;
      confirm: true;
    };
  }>(
    base + "/:teamScope/task-plans/:planId/apply-task-creation",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: Type.Object(
          {
            project_id: Type.String({ minLength: 1, maxLength: 160 }),
            graph_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            expected_graph_version: Version,
            expected_plan_version: Version,
            expected_organization_version: Version,
            manager_work_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
            artifact_sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }),
            confirm: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const b = request.body;
        return store.withOrganizationTaskPlan(
          request.params.teamScope,
          identity.owner_id,
          request.params.planId,
          b.expected_organization_version,
          b.expected_plan_version,
          (plan, org) =>
            dag.applyOrganizationTaskCreation(
              b.project_id,
              identity.owner_id,
              b.graph_id,
              b.expected_graph_version,
              b.manager_work_id,
              b.artifact_sha256,
              plan,
              org,
              store
            )
        );
      })
  );
  app.post<{ Params: { teamScope: string; planId: string }; Body: OrganizationTaskRebase }>(
    base + "/:teamScope/task-plans/:planId/rebase",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: OrganizationTaskRebaseSchema
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        const plan = store.rebaseOrganizationTaskPlan(
          request.params.teamScope,
          identity.owner_id,
          identity.actor_id,
          request.params.planId,
          request.body,
          validateOrganizationTaskRebase
        );
        const current = store.organization(request.params.teamScope, identity.owner_id)!;
        return organizationTaskPlanView(plan, current);
      })
  );
  app.post<{ Params: { teamScope: string; planId: string }; Body: OrganizationTaskTransfer }>(
    base + "/:teamScope/task-plans/:planId/transfer",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: OrganizationTaskTransferSchema
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        const plan = store.transferOrganizationTask(
          request.params.teamScope,
          identity.owner_id,
          identity.actor_id,
          request.params.planId,
          request.body,
          validateOrganizationTaskTransfer
        );
        const current = store.organization(request.params.teamScope, identity.owner_id)!;
        return organizationTaskPlanView(plan, current);
      })
  );
  app.post<{ Params: { teamScope: string; planId: string }; Body: OrganizationTaskUpdate }>(
    base + "/:teamScope/task-plans/:planId/report",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          planId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: OrganizationTaskUpdateSchema
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        const plan = store.updateOrganizationTaskPlan(
          request.params.teamScope,
          identity.owner_id,
          identity.actor_id,
          request.params.planId,
          request.body,
          validateOrganizationTaskUpdate
        );
        const current = store.organization(request.params.teamScope, identity.owner_id)!;
        return organizationTaskPlanView(plan, current);
      })
  );

  app.get<{ Params: { teamScope: string }; Querystring: { after?: string } }>(
    base + "/:teamScope/meetings",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        querystring: Type.Object(
          { after: Type.Optional(Type.String({ pattern: "^[a-f0-9-]{36}$" })) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.organizationMeetings(request.params.teamScope, identity.owner_id, request.query.after)
      )
  );
  app.post<{ Params: { teamScope: string }; Body: OrganizationMeetingInput }>(
    base + "/:teamScope/meetings",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params, body: OrganizationMeetingInputSchema }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.createOrganizationMeeting(
          request.params.teamScope,
          identity.owner_id,
          identity.actor_id,
          request.body,
          createOrganizationMeeting
        )
      )
  );
  app.post<{ Params: { teamScope: string; meetingId: string }; Body: OrganizationMeetingEvent }>(
    base + "/:teamScope/meetings/:meetingId/events",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          meetingId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: OrganizationMeetingEventSchema
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.updateOrganizationMeeting(
          request.params.teamScope,
          identity.owner_id,
          identity.actor_id,
          request.params.meetingId,
          request.body,
          applyOrganizationMeetingEvent
        )
      )
  );

  const meetingTurnParams = Type.Object({
    teamScope: Scope,
    meetingId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
  });
  app.post<{
    Params: { teamScope: string; meetingId: string };
    Body: OrganizationMeetingTurnRequest;
  }>(
    base + "/:teamScope/meetings/:meetingId/turns",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params: meetingTurnParams, body: OrganizationMeetingTurnRequestSchema }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const b = request.body;
        return store.withOrganizationMeeting(
          request.params.teamScope,
          identity.owner_id,
          request.params.meetingId,
          b.expected_meeting_version,
          b.expected_organization_version,
          (meeting, org) =>
            dag.startOrganizationMeetingTurn(
              b.project_id,
              identity.owner_id,
              meeting,
              org,
              b.assignment_id,
              store
            )
        );
      })
  );
  app.post<{
    Params: { teamScope: string; meetingId: string };
    Body: OrganizationMeetingTurnApply;
  }>(
    base + "/:teamScope/meetings/:meetingId/turns/accept",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params: meetingTurnParams, body: OrganizationMeetingTurnApplySchema }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        return store.applyReviewedMeetingTurn(
          request.params.teamScope,
          identity.owner_id,
          request.params.meetingId,
          request.body,
          (meeting, org) =>
            dag.acceptOrganizationMeetingTurn(identity.owner_id, meeting, org, request.body)
        );
      })
  );

  app.post<{
    Params: { teamScope: string; meetingId: string };
    Body: OrganizationMeetingRoundRequest;
  }>(
    base + "/:teamScope/meetings/:meetingId/round",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params: meetingTurnParams, body: OrganizationMeetingRoundRequestSchema }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag || !dag.meetingRoundAuthorized(request.body, identity.owner_id))
          return reply.code(409).send({ error: "ORGANIZATION_MEETING_ROUND_AUTHORITY_REQUIRED" });
        return store.armOrganizationMeetingRound(
          request.params.teamScope,
          identity.owner_id,
          request.params.meetingId,
          request.body,
          validateOrganizationMeetingRound
        );
      })
  );
  app.post<{
    Params: { teamScope: string; meetingId: string };
    Body: OrganizationMeetingRoundStop;
  }>(
    base + "/:teamScope/meetings/:meetingId/round/stop",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params: meetingTurnParams, body: OrganizationMeetingRoundStopSchema }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.stopOrganizationMeetingRound(
          request.params.teamScope,
          identity.owner_id,
          request.params.meetingId,
          request.body
        )
      )
  );

  app.post<{
    Params: { teamScope: string; meetingId: string };
    Body: OrganizationMeetingResolutionRequest;
  }>(
    base + "/:teamScope/meetings/:meetingId/resolution",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params: meetingTurnParams, body: OrganizationMeetingResolutionRequestSchema }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const b = request.body;
        return store.withOrganizationMeeting(
          request.params.teamScope,
          identity.owner_id,
          request.params.meetingId,
          b.expected_meeting_version,
          b.expected_organization_version,
          (meeting, org) =>
            dag.startOrganizationMeetingResolution(
              b.project_id,
              identity.owner_id,
              meeting,
              org,
              store
            )
        );
      })
  );
  app.post<{
    Params: { teamScope: string; meetingId: string };
    Body: OrganizationMeetingResolutionApply;
  }>(
    base + "/:teamScope/meetings/:meetingId/resolution/accept",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params: meetingTurnParams, body: OrganizationMeetingResolutionApplySchema }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        return store.applyReviewedMeetingResolution(
          request.params.teamScope,
          identity.owner_id,
          request.params.meetingId,
          request.body,
          (meeting, org) =>
            dag.acceptOrganizationMeetingResolution(
              identity.owner_id,
              meeting,
              org,
              request.body,
              store
            )
        );
      })
  );

  const memberParams = Type.Object({
    teamScope: Scope,
    memberId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
  });
  const ownMemberParams = Type.Object({ memberId: memberParams.properties.memberId });
  const memberQuery = Type.Object(
    {
      after: Type.Optional(memberParams.properties.memberId)
    },
    { additionalProperties: false }
  );
  const available = (org: StarsOrganization, id: string) =>
    organizationAssignments(org.team_scope, org.configuration).some(
      (a) => a.assignment_id === id && a.available_for_future_execution
    );
  app.get<{ Params: { teamScope: string }; Querystring: { after?: string } }>(
    base + "/:teamScope/members",
    { validatorCompiler: TypeBoxValidatorCompiler, schema: { params, querystring: memberQuery } },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.listOrganizationMembers(
          request.params.teamScope,
          identity.owner_id,
          request.query.after
        )
      )
  );
  app.post<{ Params: { teamScope: string }; Body: OrganizationMemberInvite }>(
    base + "/:teamScope/members",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params, body: OrganizationMemberInviteSchema }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.inviteOrganizationMember(
          request.params.teamScope,
          identity.owner_id,
          request.body,
          available
        )
      )
  );
  app.delete<{ Params: { teamScope: string; memberId: string } }>(
    base + "/:teamScope/members/:memberId",
    { validatorCompiler: TypeBoxValidatorCompiler, schema: { params: memberParams } },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.revokeOrganizationMembership(
          request.params.memberId,
          identity.owner_id,
          request.params.teamScope
        )
      )
  );
  // A member is authenticated as their own account, never the organization owner.
  const mine = "/api/v1/stars/organization-memberships";
  app.get<{ Querystring: { after?: string } }>(
    mine,
    { validatorCompiler: TypeBoxValidatorCompiler, schema: { querystring: memberQuery } },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.myOrganizationMemberships(identity.owner_id, request.query.after)
      )
  );
  app.post<{ Params: { memberId: string }; Body: { confirm: true } }>(
    mine + "/:memberId/accept",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: ownMemberParams,
        body: Type.Object({ confirm: Type.Literal(true) }, { additionalProperties: false })
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.acceptOrganizationMembership(request.params.memberId, identity.owner_id, available)
      )
  );
  app.delete<{ Params: { memberId: string } }>(
    mine + "/:memberId",
    { validatorCompiler: TypeBoxValidatorCompiler, schema: { params: ownMemberParams } },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.revokeOrganizationMembership(request.params.memberId, identity.owner_id)
      )
  );
  app.get<{ Params: { memberId: string }; Querystring: { before?: string } }>(
    mine + "/:memberId/workspace",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: ownMemberParams,
        querystring: Type.Object(
          { before: Type.Optional(Type.String({ pattern: "^[1-9][0-9]{0,14}$" })) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.organizationMemberWorkspace(
          request.params.memberId,
          identity.owner_id,
          request.query.before === undefined ? undefined : Number(request.query.before),
          available
        )
      )
  );

  const memoryParams = Type.Object({
    teamScope: Scope,
    memoryId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
  });
  app.get<{ Params: { teamScope: string }; Querystring: { after?: string } }>(
    base + "/:teamScope/memory",
    { validatorCompiler: TypeBoxValidatorCompiler, schema: { params, querystring: memberQuery } },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.organizationMemory(request.params.teamScope, identity.owner_id, request.query.after)
      )
  );
  app.post<{ Params: { teamScope: string }; Body: OrganizationMemoryCreate }>(
    base + "/:teamScope/memory",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params, body: OrganizationMemoryCreateSchema }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.createOrganizationMemory(
          request.params.teamScope,
          identity.owner_id,
          identity.actor_id,
          request.body,
          available
        )
      )
  );
  app.put<{ Params: { teamScope: string; memoryId: string }; Body: OrganizationMemoryUpdate }>(
    base + "/:teamScope/memory/:memoryId",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params: memoryParams, body: OrganizationMemoryUpdateSchema }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.updateOrganizationMemory(
          request.params.teamScope,
          identity.owner_id,
          identity.actor_id,
          request.params.memoryId,
          request.body,
          available
        )
      )
  );
  app.delete<{ Params: { teamScope: string; memoryId: string }; Body: OrganizationMemoryDelete }>(
    base + "/:teamScope/memory/:memoryId",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params: memoryParams, body: OrganizationMemoryDeleteSchema }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        store.deleteOrganizationMemory(
          request.params.teamScope,
          identity.owner_id,
          request.params.memoryId,
          request.body
        );
        return { deleted: true };
      })
  );
  app.get<{ Params: { memberId: string }; Querystring: { after?: string } }>(
    mine + "/:memberId/memory",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params: ownMemberParams, querystring: memberQuery }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.sharedOrganizationMemory(
          request.params.memberId,
          identity.owner_id,
          request.query.after ?? "",
          available
        )
      )
  );

  app.get<{
    Params: { teamScope: string };
    Querystring: { after?: string; participant_id?: string };
  }>(
    base + "/:teamScope/initiatives",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        querystring: Type.Object(
          {
            after: Type.Optional(Type.String({ pattern: "^[a-f0-9-]{36}$" })),
            participant_id: Type.Optional(Type.String({ pattern: "^[A-Za-z0-9_-]{1,80}$" }))
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.listProactiveRules(
          request.params.teamScope,
          identity.owner_id,
          request.query.after,
          request.query.participant_id
        )
      )
  );
  app.post<{ Params: { teamScope: string }; Body: StarsProactiveInput }>(
    base + "/:teamScope/initiatives",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params, body: StarsProactiveInputSchema }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        const automatic = request.body.automatic_evaluation;
        if (
          automatic &&
          (!dag ||
            !dag.automaticInitiativeAuthorized(automatic, identity.owner_id) ||
            !dag.initiativeSourcesAuthorized(
              automatic,
              identity.owner_id,
              request.params.teamScope,
              request.body.expected_organization_version
            ))
        )
          return reply.code(409).send({ error: "ORGANIZATION_INITIATIVE_AUTHORITY_REQUIRED" });
        return store.createProactiveRule(
          request.params.teamScope,
          identity.owner_id,
          identity.actor_id,
          request.body,
          automatic
            ? (org, assignment) =>
                canAutoEvaluateOrganizationInitiative(org, assignment) &&
                Boolean(dag?.autonomousCycleEligible(request.body, org))
            : canProposeOrganizationInitiative
        );
      })
  );
  app.post<{
    Params: { teamScope: string; ruleId: string };
    Body: {
      project_id: string;
      expected_version: number;
      expected_organization_version: number;
      context: string;
      confirm: true;
      acknowledge_cost: true;
    };
  }>(
    base + "/:teamScope/initiatives/:ruleId/evaluate",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          ruleId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: Type.Object(
          {
            project_id: Type.String({ minLength: 1, maxLength: 160 }),
            expected_version: Version,
            expected_organization_version: Version,
            context: Type.String({ maxLength: 8000 }),
            confirm: Type.Literal(true),
            acknowledge_cost: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const b = request.body;
        return store.withProactiveOccurrence(
          request.params.teamScope,
          identity.owner_id,
          request.params.ruleId,
          b.expected_version,
          b.expected_organization_version,
          canProposeOrganizationInitiative,
          (rule, org) =>
            dag.evaluateOrganizationInitiative(
              b.project_id,
              identity.owner_id,
              rule,
              org,
              b.context,
              store
            )
        );
      })
  );
  const initiativeActionParams = Type.Object({
    teamScope: Scope,
    ruleId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
  });
  app.post<{
    Params: { teamScope: string; ruleId: string };
    Body: OrganizationInitiativeReviewRequest;
  }>(
    base + "/:teamScope/initiatives/:ruleId/manager-review",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params: initiativeActionParams, body: OrganizationInitiativeReviewRequestSchema }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        const b = request.body;
        return store.withInitiativeActionReview(
          request.params.teamScope,
          identity.owner_id,
          request.params.ruleId,
          b.expected_version,
          b.expected_organization_version,
          (rule, org) => dag.startInitiativeActionReview(identity.owner_id, rule, org, b, store)
        );
      })
  );
  app.post<{
    Params: { teamScope: string; ruleId: string };
    Body: OrganizationInitiativeActionApply;
  }>(
    base + "/:teamScope/initiatives/:ruleId/action/accept",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params: initiativeActionParams, body: OrganizationInitiativeActionApplySchema }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        if (!dag) return reply.code(503).send({ error: "WORK_RUNTIME_UNAVAILABLE" });
        return store.applyInitiativeAction(
          request.params.teamScope,
          identity.owner_id,
          request.params.ruleId,
          request.body,
          (rule, org) =>
            dag.applyInitiativeActionReview(identity.owner_id, rule, org, request.body, store),
          (due, now) => nextDispatchAt("daily", due, now)
        );
      })
  );

  app.post<{ Params: { teamScope: string; ruleId: string }; Body: StarsProactiveAction }>(
    base + "/:teamScope/initiatives/:ruleId/review",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          teamScope: Scope,
          ruleId: Type.String({ pattern: "^[a-f0-9-]{36}$" })
        }),
        body: StarsProactiveActionSchema
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, (identity) =>
        store.reviewProactiveRule(
          request.params.teamScope,
          identity.owner_id,
          request.params.ruleId,
          request.body,
          canProposeOrganizationInitiative,
          (due, now) => nextDispatchAt("daily", due, now)
        )
      )
  );

  // No runner registration, cloud entitlement or device heartbeat has been
  // integrated with organization task plans. Do not equate server uptime
  // with the owner's PC being online.
  app.get<{ Params: { teamScope: string } }>(
    base + "/:teamScope/runtime",
    { validatorCompiler: TypeBoxValidatorCompiler, schema: { params } },
    (request, reply) =>
      ownerOnly(request, reply, (identity) => {
        const org = store.organization(request.params.teamScope, identity.owner_id);
        if (!org) return reply.code(404).send({ error: "NOT_FOUND" });
        return {
          team_scope: org.team_scope,
          organization_version: org.version,
          local: { available: false, reason: "ORGANIZATION_RUNNER_NOT_CONNECTED" },
          cloud: { available: false, reason: "REMOTE_NODE_NOT_CONFIGURED" },
          handoff_enabled: false,
          execution_enabled: false,
          scheduler_location: "api_server"
        };
      })
  );
}
