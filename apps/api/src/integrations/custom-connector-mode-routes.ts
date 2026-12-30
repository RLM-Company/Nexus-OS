import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import type { McpRouteDependencies } from "../mcp-routes.js";
import type { CustomConnectorModeStore, CustomMode } from "./custom-connector-mode-store.js";
import type { CustomScope } from "./custom-connector-store.js";
import type { CustomConnectorHandoff, ProposalVariant } from "./custom-connector-handoff.js";

const projectId = Type.String({ minLength: 1, maxLength: 128 });
const uuid = Type.String({ pattern: "^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$" });
const projectParams = Type.Object({ projectId });
const path = "/api/v1/projects/:projectId/integrations/custom-mode";
type Params = { projectId: string };

export function registerCustomConnectorModeRoutes(
  app: FastifyInstance,
  deps: Pick<
    McpRouteDependencies,
    "origin" | "projects" | "identityFor" | "ownerActive" | "stop"
  > & {
    assertSessionCurrent?: (request: FastifyRequest) => void;
  },
  store: CustomConnectorModeStore,
  handoff?: CustomConnectorHandoff,
  subjects?: (
    scope: CustomScope
  ) => { mode: CustomMode; subject_id: string; status: string; label?: string }[]
) {
  const origin = new URL(deps.origin).origin;
  const scope = (req: FastifyRequest, reply: FastifyReply, project: string, write: boolean) => {
    reply.header("Cache-Control", "private, no-store");
    if (write && req.headers.origin !== origin) {
      reply.code(403).send({ error: { code: "CUSTOM_ORIGIN_DENIED" } });
      return null;
    }
    const identity = deps.identityFor(req);
    if (
      identity.actor_kind !== "owner" ||
      identity.actor_id !== identity.owner_id ||
      !deps.ownerActive(identity.owner_id) ||
      !deps.projects?.getProject(project, identity.owner_id)
    ) {
      reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND" } });
      return null;
    }
    if (
      write &&
      (identity.assurance !== "multi_factor" ||
        req.headers["x-kosmora-integration-consent"] !== "explicit")
    ) {
      reply.code(403).send({ error: { code: "CUSTOM_MFA_AND_CONSENT_REQUIRED" } });
      return null;
    }
    return { ownerId: identity.owner_id, projectId: project };
  };
  const error = (reply: FastifyReply, value: unknown) => {
    const code =
      value instanceof Error && /^CUSTOM_[A-Z0-9_]+$/u.test(value.message)
        ? value.message
        : "CUSTOM_MODE_REQUEST_FAILED";
    return reply
      .code(code === "CUSTOM_MODE_PROPOSAL_NOT_FOUND" ? 404 : 409)
      .send({ error: { code } });
  };
  app.get<{ Params: Params }>(path, { schema: { params: projectParams } }, (req, reply) => {
    const owned = scope(req, reply, req.params.projectId, false);
    if (!owned) return;
    try {
      return {
        grants: store.list(owned),
        proposals: store.proposals(owned),
        execution_enabled: false
      };
    } catch (value) {
      return error(reply, value);
    }
  });
  app.get<{ Params: Params }>(
    path + "/subjects",
    { schema: { params: projectParams } },
    (req, reply) => {
      const owned = scope(req, reply, req.params.projectId, false);
      if (!owned) return;
      try {
        return { items: subjects?.(owned) ?? [], execution_enabled: false };
      } catch (value) {
        return error(reply, value);
      }
    }
  );
  app.put<{
    Params: Params;
    Body: {
      connector_id: string;
      mode: CustomMode;
      subject_id?: string;
      revision: number;
      draft_sha256: string;
      operations: string[];
      expected_generation: string | null;
      lifetime_seconds: number;
    };
  }>(
    path + "/grants",
    {
      bodyLimit: 4096,
      schema: {
        params: projectParams,
        body: Type.Object(
          {
            connector_id: Type.String({ pattern: "^[A-Za-z][A-Za-z0-9_-]{0,63}$" }),
            mode: Type.Union([
              Type.Literal("chat"),
              Type.Literal("project_chat"),
              Type.Literal("work"),
              Type.Literal("koscode"),
              Type.Literal("stars"),
              Type.Literal("automation")
            ]),
            subject_id: Type.Optional(
              Type.String({ maxLength: 256, pattern: "^[A-Za-z0-9_:.-]*$" })
            ),
            revision: Type.Integer({ minimum: 1, maximum: 16 }),
            draft_sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }),
            operations: Type.Array(Type.String({ pattern: "^op_[a-f0-9]{24}$" }), {
              minItems: 1,
              maxItems: 8,
              uniqueItems: true
            }),
            expected_generation: Type.Union([Type.Null(), uuid]),
            lifetime_seconds: Type.Integer({ minimum: 60, maximum: 86400 })
          },
          { additionalProperties: false }
        )
      }
    },
    (req, reply) => {
      const owned = scope(req, reply, req.params.projectId, true);
      if (!owned) return;
      if (!deps.stop || deps.stop.getBlockingStop(owned.projectId, owned.ownerId))
        return reply.code(409).send({ error: { code: "CUSTOM_EXECUTION_STOPPED" } });
      try {
        return store.configure(owned, req.body.connector_id, req.body);
      } catch (value) {
        return error(reply, value);
      }
    }
  );
  app.delete<{ Params: Params & { generation: string } }>(
    path + "/grants/:generation",
    {
      schema: { params: Type.Object({ projectId, generation: uuid }) }
    },
    (req, reply) => {
      const owned = scope(req, reply, req.params.projectId, true);
      if (!owned) return;
      try {
        return store.revoke(owned, req.params.generation);
      } catch (value) {
        return error(reply, value);
      }
    }
  );
  app.get<{ Params: Params & { generation: string; proposalId: string } }>(
    path + "/proposals/:generation/:proposalId",
    {
      schema: { params: Type.Object({ projectId, generation: uuid, proposalId: uuid }) }
    },
    (req, reply) => {
      const owned = scope(req, reply, req.params.projectId, false);
      if (!owned) return;
      try {
        const plan = (handoff ?? store).review(owned, req.params.generation, req.params.proposalId);
        if (!handoff && plan.mode === "stars") throw Error("CUSTOM_STARS_PROPOSAL_UNAVAILABLE");
        // Display metadata stays outside the immutable proposal and Stars review digest.
        const project = deps.projects?.getProject(owned.projectId, owned.ownerId);
        if (!project) throw Error("CUSTOM_MODE_PROPOSAL_NOT_FOUND");
        return {
          ...plan,
          project_id: owned.projectId,
          project_title: project.title,
          generation: req.params.generation
        };
      } catch (value) {
        return error(reply, value);
      }
    }
  );
  type ProposalParams = Params & { generation: string; proposalId: string };
  const proposalParams = Type.Object({ projectId, generation: uuid, proposalId: uuid });
  const sha = Type.String({ pattern: "^[a-f0-9]{64}$" });
  for (const stage of ["snapshot", "readback", "conflict"] as const) {
    app.post<{ Params: ProposalParams; Body: { grant_generation: string } }>(
      path + "/proposals/:generation/:proposalId/" + stage + "-preview",
      {
        bodyLimit: 1024,
        schema: {
          params: proposalParams,
          body: Type.Object({ grant_generation: uuid }, { additionalProperties: false })
        }
      },
      (req, reply) => {
        const owned = scope(req, reply, req.params.projectId, true);
        if (!owned) return;
        if (!handoff) return reply.code(503).send({ error: { code: "CUSTOM_EXECUTION_DISABLED" } });
        try {
          const args = [
            owned,
            req.params.generation,
            req.params.proposalId,
            req.body.grant_generation
          ] as const;
          return stage === "snapshot"
            ? handoff.previewSnapshot(...args)
            : handoff.previewReadback(...args, stage);
        } catch (value) {
          return error(reply, value);
        }
      }
    );
    app.post<{
      Params: ProposalParams;
      Body: { grant_generation: string; reviewed_plan_sha256: string };
    }>(
      path + "/proposals/:generation/:proposalId/" + stage,
      {
        bodyLimit: 1024,
        schema: {
          params: proposalParams,
          body: Type.Object(
            { grant_generation: uuid, reviewed_plan_sha256: sha },
            { additionalProperties: false }
          )
        }
      },
      async (req, reply) => {
        const owned = scope(req, reply, req.params.projectId, true);
        if (!owned) return;
        if (!handoff) return reply.code(503).send({ error: { code: "CUSTOM_EXECUTION_DISABLED" } });
        try {
          const args = [
            owned,
            req.params.generation,
            req.params.proposalId,
            req.body.grant_generation,
            req.body.reviewed_plan_sha256,
            () => deps.assertSessionCurrent?.(req)
          ] as const;
          return await (stage === "snapshot"
            ? handoff.snapshot(...args)
            : handoff.verify(...args, stage));
        } catch (value) {
          return error(reply, value);
        }
      }
    );
  }
  const variant = Type.Optional(Type.Union([Type.Literal("primary"), Type.Literal("alternative")]));
  type Selection = { grant_generation: string; variant?: ProposalVariant };
  app.post<{ Params: ProposalParams; Body: Selection }>(
    path + "/proposals/:generation/:proposalId/execution-preview",
    {
      bodyLimit: 1024,
      schema: {
        params: proposalParams,
        body: Type.Object({ grant_generation: uuid, variant }, { additionalProperties: false })
      }
    },
    (req, reply) => {
      const owned = scope(req, reply, req.params.projectId, true);
      if (!owned) return;
      if (!handoff) return reply.code(503).send({ error: { code: "CUSTOM_EXECUTION_DISABLED" } });
      try {
        return handoff.preview(
          owned,
          req.params.generation,
          req.params.proposalId,
          req.body.grant_generation,
          req.body.variant
        );
      } catch (value) {
        return error(reply, value);
      }
    }
  );
  app.post<{
    Params: ProposalParams;
    Body: Selection & { reviewed_plan_sha256: string };
  }>(
    path + "/proposals/:generation/:proposalId/execute",
    {
      bodyLimit: 1024,
      schema: {
        params: proposalParams,
        body: Type.Object(
          { grant_generation: uuid, reviewed_plan_sha256: sha, variant },
          { additionalProperties: false }
        )
      }
    },
    async (req, reply) => {
      const owned = scope(req, reply, req.params.projectId, true);
      if (!owned) return;
      if (!handoff) return reply.code(503).send({ error: { code: "CUSTOM_EXECUTION_DISABLED" } });
      try {
        return await handoff.invoke(
          owned,
          req.params.generation,
          req.params.proposalId,
          req.body.grant_generation,
          req.body.reviewed_plan_sha256,
          () => deps.assertSessionCurrent?.(req),
          req.body.variant
        );
      } catch (value) {
        return error(reply, value);
      }
    }
  );
}
