import type { FastifyInstance, FastifyRequest } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import { Type } from "typebox";
import type { ServiceAccounts } from "./oauth-runtime.js";
import { ServiceWriteOperations, type WriteArguments } from "./service-write-operations.js";

export function registerServiceWriteRoutes(
  app: FastifyInstance,
  accounts: ServiceAccounts,
  owner: (request: FastifyRequest, project: string) => IdentityContext
) {
  const operations = new ServiceWriteOperations(accounts);
  const path = "/api/v1/projects/:projectId/integrations/accounts/:serviceId/writes";
  const uuid = Type.String({ pattern: "^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$" });
  const params = Type.Object({
    projectId: Type.String({ minLength: 1, maxLength: 128 }),
    serviceId: Type.Union([Type.Literal("gmail"), Type.Literal("google-calendar")])
  });
  const byId = Type.Object({ ...params.properties, operationId: uuid });
  type Params = { projectId: string; serviceId: "gmail" | "google-calendar" };
  type OperationParams = Params & { operationId: string };
  const scope = (request: FastifyRequest<{ Params: Params }>) => ({
    ownerId: owner(request, request.params.projectId).owner_id,
    projectId: request.params.projectId,
    service: request.params.serviceId
  });
  app.get<{ Params: Params; Querystring: { work_id?: string } }>(
    path,
    { schema: { params, querystring: Type.Object({ work_id: Type.Optional(uuid) }) } },
    (request) => ({ operations: operations.list(scope(request), request.query.work_id) })
  );
  app.get<{ Params: OperationParams }>(
    path + "/:operationId",
    { schema: { params: byId } },
    (request) => operations.receipt(scope(request), request.params.operationId)
  );
  const versionedRef = Type.Optional(
    Type.Object(
      { id: uuid, version: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }) },
      { additionalProperties: false }
    )
  );
  app.post<{ Params: Params; Body: { request_id: string; arguments: WriteArguments } }>(
    path + "/preview",
    {
      bodyLimit: 2048,
      schema: {
        params,
        body: Type.Object(
          {
            request_id: uuid,
            arguments: Type.Object(
              {
                target_id: Type.String({ pattern: "^[a-zA-Z0-9_-]{1,256}$" }),
                value: Type.Boolean(),
                workflow: versionedRef,
                work_result: versionedRef
              },
              { additionalProperties: false }
            )
          },
          { additionalProperties: false }
        )
      }
    },
    (request) => operations.preview(scope(request), request.body.request_id, request.body.arguments)
  );
  for (const action of ["confirm", "cancel", "reconcile"] as const)
    app.post<{ Params: OperationParams; Body: { argument_version: number } }>(
      path + "/:operationId/" + action,
      {
        bodyLimit: 1024,
        schema: {
          params: byId,
          body: Type.Object(
            { argument_version: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }) },
            { additionalProperties: false }
          )
        }
      },
      (request) =>
        operations[action](
          scope(request),
          request.params.operationId,
          request.body.argument_version
        )
    );
}
