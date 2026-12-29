import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import type { StarsMissionStore } from "@cosmora/db";
import type { OrderMissionRequest } from "./custom-connector-order-mission.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import type { McpRouteDependencies } from "../mcp-routes.js";
import type { OrderInbox } from "./custom-connector-orders.js";

const receivePath = "/api/v1/integrations/order-events/";
const uuid = "[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}";
export const orderReceiver = new RegExp("^" + receivePath + uuid + "$", "u");
const base = "/api/v1/projects/:projectId/integrations/custom/:connectorId/order-inbox";
const id = Type.String({ pattern: "^" + uuid + "$" });
const revision = Type.Integer({ minimum: 1, maximum: 16 });
const target = {
  projectId: Type.String({ minLength: 1, maxLength: 128 }),
  connectorId: Type.String({ pattern: "^[A-Za-z][A-Za-z0-9_-]{0,63}$" })
};
type Target = { projectId: string; connectorId: string };
type Feed = Target & { feedId: string };
type File = Feed & { fileId: string };

function fail(reply: FastifyReply, error: unknown) {
  const code = error instanceof Error ? error.message : "";
  if (code === "ORDER_SIGNATURE") return reply.code(401).send({ error: { code } });
  if (
    [
      "ORDER_STOCK_INVALID",
      "ORDER_BRIEF_TOO_LONG",
      "ORDER_FORMAT",
      "ORDER_JSON_INVALID",
      "ORDER_PART_INVALID",
      "ORDER_CHECKSUM"
    ].includes(code)
  )
    return reply.code(422).send({ error: { code } });
  if (
    [
      "ORDER_AUTOMATION_CHANGED",
      "ORDER_CHANGED",
      "ORDER_REVISION_CHANGED",
      "ORDER_FEED_EXISTS",
      "ORDER_DUPLICATE",
      "ORDER_CAPACITY",
      "ORDER_OFFSET",
      "ORDER_STOPPED"
    ].includes(code)
  )
    return reply.code(409).send({ error: { code } });
  if (
    [
      "ORDER_FEED_MISSING",
      "ORDER_FILE_MISSING",
      "CUSTOM_PROJECT_NOT_FOUND",
      "CUSTOM_CONNECTOR_NOT_FOUND",
      "CUSTOM_OWNER_FENCED"
    ].includes(code)
  )
    return reply.code(404).send({ error: { code: "ORDER_NOT_FOUND" } });
  return reply.code(503).send({ error: { code: "ORDER_UNAVAILABLE" } });
}
export function registerOrderRoutes(
  app: FastifyInstance,
  deps: Pick<McpRouteDependencies, "identityFor" | "projects" | "origin" | "ownerActive"> & {
    assertSessionCurrent: (request: FastifyRequest) => void;
  },
  inbox: OrderInbox,
  missions?: StarsMissionStore
) {
  const origin = new URL(deps.origin).origin;
  const owner = (
    req: FastifyRequest<{ Params: Target }>,
    reply: FastifyReply,
    action: (scope: { ownerId: string; projectId: string }) => unknown
  ) => {
    reply.header("cache-control", "private, no-store");
    const identity = deps.identityFor(req);
    if (
      identity.actor_kind !== "owner" ||
      identity.actor_id !== identity.owner_id ||
      !deps.ownerActive(identity.owner_id) ||
      !deps.projects?.getProject(req.params.projectId, identity.owner_id)
    )
      return reply.code(404).send({ error: { code: "ORDER_NOT_FOUND" } });
    if (
      identity.assurance !== "multi_factor" ||
      (req.method !== "GET" &&
        (req.headers.origin !== origin ||
          req.headers["x-kosmora-integration-consent"] !== "explicit"))
    )
      return reply.code(403).send({ error: { code: "ORDER_CONSENT" } });
    try {
      deps.assertSessionCurrent(req);
    } catch {
      return reply.code(403).send({ error: { code: "ORDER_SESSION" } });
    }
    try {
      return action({ ownerId: identity.owner_id, projectId: req.params.projectId });
    } catch (error) {
      return fail(reply, error);
    }
  };
  app.get<{ Params: Target; Querystring: { revision: number } }>(
    base,
    { schema: { params: Type.Object(target), querystring: Type.Object({ revision }) } },
    (req, reply) =>
      owner(req, reply, (scope) => ({
        ...inbox.inspect(scope, req.params.connectorId, req.query.revision),
        ...(missions ? { stars_available: true } : {})
      }))
  );
  app.post<{ Params: Target; Body: { revision: number; draft_sha256: string } }>(
    base,
    {
      bodyLimit: 512,
      schema: {
        params: Type.Object(target),
        body: Type.Object(
          { revision, draft_sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }) },
          { additionalProperties: false }
        )
      }
    },
    (req, reply) =>
      owner(req, reply, (scope) =>
        inbox.create(scope, req.params.connectorId, req.body.revision, req.body.draft_sha256)
      )
  );
  app.delete<{ Params: Feed }>(
    base + "/:feedId",
    { schema: { params: Type.Object({ ...target, feedId: id }) } },
    (req, reply) =>
      owner(req, reply, (scope) => inbox.revoke(scope, req.params.connectorId, req.params.feedId))
  );
  const fileRoute = base + "/:feedId/files/:fileId";
  const fileParams = Type.Object({ ...target, feedId: id, fileId: id });
  if (missions) {
    const sha = Type.String({ pattern: "^[a-f0-9]{64}$" });
    app.post<{
      Params: Feed;
      Body: { revision: number; draft_sha256: string; enabled: boolean; expected_version: number };
    }>(
      base + "/:feedId/stars-automation",
      {
        validatorCompiler: TypeBoxValidatorCompiler,
        bodyLimit: 512,
        schema: {
          params: Type.Object({ ...target, feedId: id }),
          body: Type.Object(
            {
              revision,
              draft_sha256: sha,
              enabled: Type.Boolean(),
              expected_version: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
            },
            { additionalProperties: false }
          )
        }
      },
      (req, reply) =>
        owner(req, reply, (scope) =>
          inbox.setStarsAutomation(scope, req.params.connectorId, req.params.feedId, req.body)
        )
    );
    app.post<{ Params: File; Body: OrderMissionRequest }>(
      fileRoute + "/stars",
      {
        validatorCompiler: TypeBoxValidatorCompiler,
        bodyLimit: 16_384,
        schema: {
          params: fileParams,
          body: Type.Object(
            {
              action: Type.Union([Type.Literal("prepare"), Type.Literal("lookup")]),
              revision,
              draft_sha256: sha,
              file_sha256: sha,
              reviewed_brief_sha256: sha,
              stock: Type.String({ maxLength: 8192 })
            },
            { additionalProperties: false }
          )
        }
      },
      (req, reply) =>
        owner(req, reply, (scope) =>
          inbox.orderMission(
            scope,
            req.params.connectorId,
            req.params.feedId,
            req.params.fileId,
            req.body,
            missions
          )
        )
    );
  }
  app.delete<{ Params: File }>(fileRoute, { schema: { params: fileParams } }, (req, reply) =>
    owner(req, reply, (scope) =>
      inbox.cancel(scope, req.params.connectorId, req.params.feedId, req.params.fileId)
    )
  );
  app.get<{ Params: File }>(fileRoute, { schema: { params: fileParams } }, (req, reply) =>
    owner(req, reply, (scope) => {
      const { file, source } = inbox.download(
        scope,
        req.params.connectorId,
        req.params.feedId,
        req.params.fileId
      );
      return reply
        .type("application/json")
        .header("content-disposition", 'attachment; filename="order-' + file.file_id + '.json"')
        .header("x-content-type-options", "nosniff")
        .header("x-kosmora-sha256", file.sha256)
        .header("x-kosmora-feed-id", file.feed_id)
        .header("x-kosmora-source", encodeURIComponent(source))
        .send(Buffer.from(file.payload));
    })
  );

  // Keep the original bytes only for this one route. No user identity is derived from the payload.
  app.register((routes, _options, done) => {
    routes.removeContentTypeParser("application/json");
    routes.addContentTypeParser("application/json", { parseAs: "buffer" }, (_req, body, next) =>
      next(null, body)
    );
    routes.post<{ Params: { feedId: string }; Body: Buffer }>(
      receivePath + ":feedId",
      { bodyLimit: 24576, schema: { params: Type.Object({ feedId: id }) } },
      (req, reply) => {
        reply.header("cache-control", "no-store");
        if (
          !orderReceiver.test(req.url) ||
          req.headers["content-encoding"] ||
          !/^application\/json(?:;\s*charset=utf-8)?$/iu.test(req.headers["content-type"] ?? "")
        )
          return reply.code(415).send({ error: { code: "ORDER_PART_INVALID" } });
        try {
          return inbox.receive(
            req.params.feedId,
            req.body,
            {
              timestamp: req.headers["x-kosmora-timestamp"],
              signature: req.headers["x-kosmora-signature"],
              delivery: req.headers["x-kosmora-delivery-id"]
            },
            missions
          );
        } catch (error) {
          return fail(reply, error);
        }
      }
    );
    done();
  });
}
