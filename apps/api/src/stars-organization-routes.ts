import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import {
  StarsOrganizationInputSchema,
  STARS_ORGANIZATION_PREFIX,
  type IdentityContext,
  type StarsOrganization,
  type StarsOrganizationInput
} from "@cosmora/contracts";
import {
  organizationAssignments,
  StarsOrganizationValidationError,
  validateOrganizationRevision
} from "@cosmora/core";
import { StarsOrganizationStoreError, type StarsOrgStore } from "@cosmora/db";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";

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
  { expected_version: Version, configuration: StarsOrganizationInputSchema },
  { additionalProperties: false }
);
const view = (record: StarsOrganization) => ({
  ...record,
  assignments: organizationAssignments(record.team_scope, record.configuration),
  execution_enabled: false as const
});

export function registerStarsOrganizationRoutes(
  app: FastifyInstance,
  store: StarsOrgStore,
  identityFor: (request: FastifyRequest) => IdentityContext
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
      if (error instanceof StarsOrganizationStoreError) {
        const status =
          error.code === "NOT_FOUND" ? 404 : error.code === "OWNER_DATA_FENCED" ? 423 : 409;
        return reply.code(status).send({ error: error.code });
      }
      throw error;
    }
  };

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
  app.put<{
    Params: { teamScope: string };
    Body: { expected_version: number; configuration: StarsOrganizationInput };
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
            request.body.configuration
          )
        );
      })
  );
}
