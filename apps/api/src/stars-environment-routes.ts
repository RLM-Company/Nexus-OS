/** Stars environment availability, observation and PC↔cloud handoff routes.
 * Leaf route module; executor 01 owns the shared app/server registration point.
 * All handlers are owner-scoped and never trust client-supplied owner/role. */
import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import type { IdentityContext } from "@cosmora/contracts";
import type { StarsEnvironmentHandoff } from "@cosmora/core";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import {
  describeIsolatedEnvironment,
  environmentWorkspace,
  observeIsolated
} from "./stars-isolated-environment.js";
import { createHandoffStore } from "./stars-environment-handoff-store.js";

const base = "/api/v1/stars/environments";

export function registerStarsEnvironmentRoutes(options: {
  app: FastifyInstance;
  identityFor: (request: unknown) => IdentityContext;
  localRoot: string;
  handoffRoot: string;
}): void {
  const { app, identityFor, localRoot, handoffRoot } = options;
  const store = createHandoffStore(handoffRoot);
  const caps = describeIsolatedEnvironment(localRoot);
  app.get(base, () => ({
    environments: [
      caps,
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
    ]
  }));
  app.get<{ Params: { taskId: string } }>(
    base + "/observation/:taskId",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          taskId: Type.String({ pattern: "^[a-zA-Z0-9_-]{1,120}$" })
        })
      }
    },
    (request, reply) => {
      identityFor(request);
      const taskId = request.params.taskId;
      const workspace = environmentWorkspace(localRoot, "local", taskId);
      const observation = observeIsolated(localRoot, {
        task_id: taskId,
        holder: "owner",
        goal: "observation",
        steps: []
      });
      return observation ?? { task_id: taskId, workspace, status: "idle" as const };
    }
  );
  app.post(
    base + "/handoff",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        body: Type.Object(
          {
            task_id: Type.String({ pattern: "^[a-zA-Z0-9_-]{1,120}$" }),
            handoff: Type.Unknown()
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      const identity = identityFor(request);
      const { task_id: taskId, handoff } = request.body as {
        task_id: string;
        handoff: StarsEnvironmentHandoff;
      };
      if (
        !handoff ||
        handoff.format !== "kosmora.stars-environment-handoff.v1" ||
        handoff.task_id !== taskId ||
        handoff.permission_check !== "granted"
      )
        return reply.code(400).send({ error: "INVALID_HANDOFF" });
      if (handoff.external_effects.some((effect) => effect.status === "unknown"))
        return reply.code(409).send({ error: "UNKNOWN_EXTERNAL_EFFECT" });
      const now = new Date().toISOString();
      try {
        const prepared = store.prepare(handoff, now);
        // The source lease is not cancelled implicitly: the verified transfer
        // state machine in @cosmora/core decides that transition. Here we only
        // persist the durable intent and let the runner activate the target.
        return reply.code(202).send({ state: prepared.state, task_id: taskId });
      } catch {
        return reply.code(409).send({ error: "HANDOFF_CONFLICT" });
      }
    }
  );
  app.get<{ Params: { taskId: string } }>(
    base + "/handoff/:taskId",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({
          taskId: Type.String({ pattern: "^[a-zA-Z0-9_-]{1,120}$" })
        })
      }
    },
    (request) => {
      identityFor(request);
      return store.recover(request.params.taskId) ?? { state: "missing" as const };
    }
  );
}
