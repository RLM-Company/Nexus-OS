import type { FastifyInstance, FastifyRequest } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import { Type } from "typebox";
import { TableGenerationError, type TableGenerationService } from "./table-generation-service.js";
import type { TableGenerationInput } from "@cosmora/contracts/data-table-generation";

export function registerTableGenerationRoutes(
  app: FastifyInstance,
  service: TableGenerationService,
  identityFor: (req: FastifyRequest) => IdentityContext
) {
  const base = "/api/v1/projects/:projectId/tables-v2/generation";
  const params = Type.Object({ projectId: Type.String({ minLength: 1, maxLength: 120 }) });
  const scope = (req: FastifyRequest<{ Params: { projectId: string } }>) => ({
    project_id: req.params.projectId,
    owner_id: identityFor(req).owner_id
  });
  app.get<{ Params: { projectId: string } }>(base, { schema: { params } }, (req, reply) =>
    reply
      .header("Cache-Control", "private, no-store")
      .send({ available: service.available(scope(req)) })
  );
  app.post<{ Params: { projectId: string }; Body: TableGenerationInput & { consent: boolean } }>(
    base,
    {
      bodyLimit: 10000,
      schema: {
        params,
        body: Type.Object(
          {
            brief: Type.String({ minLength: 5, maxLength: 2000 }),
            maxSheets: Type.Integer({ minimum: 1, maximum: 3 }),
            maxRows: Type.Integer({ minimum: 1, maximum: 40 }),
            maxColumns: Type.Integer({ minimum: 1, maximum: 12 }),
            allowExamples: Type.Boolean(),
            consent: Type.Boolean()
          },
          { additionalProperties: false }
        )
      }
    },
    async (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const controller = new AbortController();
      const abort = () => {
        if (!reply.raw.writableEnded) controller.abort();
      };
      reply.raw.once("close", abort);
      req.raw.once("aborted", abort);
      try {
        const { consent, ...input } = req.body;
        const proposal = await service.generate(scope(req), input, consent, controller.signal);
        if (controller.signal.aborted) return;
        return reply.send(proposal);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (!(error instanceof TableGenerationError)) throw error;
        return reply
          .code(
            error.code === "TABLE_GENERATION_DENIED"
              ? 403
              : error.code === "TABLE_GENERATION_BUSY"
                ? 409
                : error.code === "TABLE_GENERATION_INVALID"
                  ? 400
                  : error.code === "TABLE_GENERATION_CANCELLED"
                    ? 408
                    : 502
          )
          .send({ error: { code: error.code } });
      } finally {
        reply.raw.off("close", abort);
        req.raw.off("aborted", abort);
      }
    }
  );
}
