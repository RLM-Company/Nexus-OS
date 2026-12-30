import type { FastifyInstance, FastifyRequest } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import { Type } from "typebox";
import type { MailMeetings, MeetingForm } from "./mail-meetings.js";

export function registerMailMeetings(
  app: FastifyInstance,
  work: MailMeetings,
  owner: (request: FastifyRequest, project: string) => IdentityContext
) {
  const path = "/api/v1/projects/:projectId/integrations/meetings";
  const uuid = Type.String({ pattern: "^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$" });
  const version = Type.String({ pattern: "^[0-9a-f]{64}$" });
  const params = Type.Object({ projectId: Type.String({ minLength: 1, maxLength: 128 }) });
  const item = Type.Object({ ...params.properties, id: uuid });
  type Base = { projectId: string };
  type Item = Base & { id: string };
  const scope = (request: FastifyRequest<{ Params: Base }>) => ({
    ownerId: owner(request, request.params.projectId).owner_id,
    projectId: request.params.projectId
  });
  const str = (maxLength: number, minLength = 1) => Type.String({ minLength, maxLength });
  const shape = (props: Record<string, ReturnType<typeof Type.String>>) =>
    Type.Object(props, { additionalProperties: false });
  app.get<{ Params: Base }>(path, { schema: { params } }, (req) => ({
    items: work.list(scope(req))
  }));
  app.get<{ Params: Item }>(path + "/:id", { schema: { params: item } }, (req) =>
    work.view(scope(req), req.params.id)
  );
  app.post<{ Params: Base; Body: { query: string } }>(
    path + "/search",
    { schema: { params, body: shape({ query: str(256) }) }, bodyLimit: 2048 },
    (req) => work.search(scope(req), req.body.query)
  );
  app.post<{ Params: Base; Body: MeetingForm }>(
    path + "/preview",
    {
      bodyLimit: 16384,
      schema: {
        params,
        body: Type.Object(
          {
            message: Type.String({ pattern: "^[a-zA-Z0-9_-]{1,256}$" }),
            wall: str(16, 16),
            zone: str(80),
            guestZone: str(80),
            minutes: Type.Integer({ minimum: 15, maximum: 90 }),
            title: str(160, 0),
            reply: str(800),
            guests: str(2600, 0),
            previous: Type.Optional(version)
          },
          { additionalProperties: false }
        )
      }
    },
    (req) => work.prepare(scope(req), req.body)
  );
  for (const action of ["cancel", "reconcile"] as const)
    app.post<{ Params: Item; Body: { version: string } }>(
      path + "/:id/" + action,
      { bodyLimit: 256, schema: { params: item, body: shape({ version }) } },
      (req) => work[action](scope(req), req.params.id, req.body.version)
    );
  app.post<{ Params: Item; Body: { version: string; sha256: string; confirm: true } }>(
    path + "/:id/confirm",
    {
      bodyLimit: 512,
      schema: {
        params: item,
        body: Type.Object(
          { version, sha256: version, confirm: Type.Literal(true) },
          { additionalProperties: false }
        )
      }
    },
    (req) => work.confirm(scope(req), req.params.id, req.body.version, req.body.sha256)
  );
  for (const action of ["schedule", "opened"] as const)
    app.post<{ Params: Item; Body: { version: string; sha256: string; device: string } }>(
      path + "/:id/" + action,
      {
        bodyLimit: 512,
        schema: { params: item, body: shape({ version, sha256: version, device: uuid }) }
      },
      (req) =>
        work.device(
          scope(req),
          req.params.id,
          req.body.version,
          req.body.device,
          action,
          req.body.sha256
        )
    );
}
