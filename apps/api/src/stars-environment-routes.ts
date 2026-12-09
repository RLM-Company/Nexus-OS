/** Owner-scoped observations only until a trusted runner adapter is wired.
 * A caller-supplied handoff is never proof of permission or source cancellation. */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import type { IdentityContext } from "@cosmora/contracts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { describeIsolatedEnvironment, observeIsolated } from "./stars-isolated-environment.js";
import { createHandoffStore } from "./stars-environment-handoff-store.js";

const base = "/api/v1/stars/environments";
const params = Type.Object({ taskId: Type.String({ pattern: "^[a-zA-Z0-9_-]{1,120}$" }) });
export const ownerEnvironmentRoot = (root: string, owner: string): string =>
  join(root, createHash("sha256").update(owner).digest("hex"));

export function registerStarsEnvironmentRoutes(options: {
  app: FastifyInstance;
  identityFor: (request: unknown) => IdentityContext;
  localRoot: string;
  handoffRoot: string;
}): void {
  const { app, identityFor, localRoot, handoffRoot } = options;
  const ownerOnly = (
    request: FastifyRequest,
    reply: FastifyReply,
    action: (owner: string) => unknown
  ) => {
    reply.header("cache-control", "private, no-store");
    const identity = identityFor(request);
    if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
      return reply.code(403).send({ error: "STARS_OWNER_REQUIRED" });
    return action(identity.owner_id);
  };
  app.get(base, (request, reply) =>
    ownerOnly(request, reply, (owner) => ({
      environments: [
        describeIsolatedEnvironment(ownerEnvironmentRoot(localRoot, owner)),
        {
          kind: "remote" as const,
          available: false,
          reason: "REMOTE_NODE_NOT_CONFIGURED",
          max_steps: 0,
          max_goal_chars: 0,
          max_artifact_bytes: 0,
          supports: {
            workspace: false,
            checkpoint: false,
            observation: false,
            cleanup: false,
            desktop: false,
            browser: false
          }
        }
      ],
      handoff_enabled: false
    }))
  );
  app.get<{ Params: { taskId: string } }>(
    base + "/observation/:taskId",
    { validatorCompiler: TypeBoxValidatorCompiler, schema: { params } },
    (request, reply) =>
      ownerOnly(request, reply, (owner) => {
        const taskId = request.params.taskId;
        const observation = observeIsolated(ownerEnvironmentRoot(localRoot, owner), {
          task_id: taskId,
          holder: owner,
          goal: "observation",
          steps: []
        });
        return observation ?? { task_id: taskId, status: "idle" as const };
      })
  );
  app.post(
    base + "/handoff",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        body: Type.Object(
          { task_id: params.properties.taskId, handoff: Type.Unknown() },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      ownerOnly(request, reply, () =>
        reply.code(503).send({ error: "TRUSTED_HANDOFF_ADAPTER_UNAVAILABLE" })
      )
  );
  app.get<{ Params: { taskId: string } }>(
    base + "/handoff/:taskId",
    { validatorCompiler: TypeBoxValidatorCompiler, schema: { params } },
    (request, reply) =>
      ownerOnly(request, reply, (owner) => {
        const root = ownerEnvironmentRoot(handoffRoot, owner);
        if (!existsSync(root)) return { state: "missing" as const };
        try {
          const stored = createHandoffStore(root).recover(request.params.taskId);
          return stored
            ? { task_id: request.params.taskId, state: stored.state, updated_at: stored.updated_at }
            : { state: "missing" as const };
        } catch {
          return reply.code(409).send({ error: "HANDOFF_RECONCILIATION_REQUIRED" });
        }
      })
  );
}
