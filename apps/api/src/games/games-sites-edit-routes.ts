/**
 * Structured (addressable) edit operations on live Games/Sites artifacts.
 *
 * The stored artifact is a Canvas artifact whose content is a validated
 * `kosmora.game-project.v2` (games) or `kosmora.site-project.v1` (sites)
 * document. Every request carries the exact `base_version` it was based on:
 * a stale base is rejected with 409 and the artifact is never overwritten.
 * Revalidation happens after every edit, so a corrupted asset or invalid
 * markup leaves the stored project untouched.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "typebox";
import type { IdentityContext } from "@cosmora/contracts";
import { applyV2FieldEdit, type V2FieldEdit } from "@cosmora/contracts/game-project-v2-edits";
import {
  editSiteBlock,
  editSiteResource,
  type SiteResource
} from "@cosmora/contracts/site-project";
import { GAME_PROJECT_V2_FORMAT } from "@cosmora/contracts/game-project-v2";
import { SITE_PROJECT_FORMAT } from "@cosmora/contracts/site-project";
import { type CanvasArtifactStore, CanvasConflictError, CanvasLimitError } from "@cosmora/db";

const idString = Type.String({ minLength: 1, maxLength: 128 });
const params = Type.Object(
  { projectId: idString, artifactId: idString },
  { additionalProperties: false }
);
const baseVersion = Type.Integer({ minimum: 1 });

const gameEditBody = Type.Object(
  {
    base_version: baseVersion,
    // Structural validation of the edit happens in applyV2FieldEdit; unknown or
    // malformed commands are rejected there instead of by the HTTP schema.
    edit: Type.Unknown()
  },
  { additionalProperties: false }
);

const siteEditBody = Type.Object(
  {
    base_version: baseVersion,
    edit: Type.Union([
      Type.Object(
        {
          kind: Type.Literal("block"),
          id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,60}$" }),
          title: Type.String({ minLength: 1, maxLength: 120 }),
          html: Type.String({ maxLength: 65536 })
        },
        { additionalProperties: false }
      ),
      Type.Object(
        {
          kind: Type.Literal("resource"),
          resource: Type.Object(
            {
              name: Type.String({ pattern: "^[A-Za-z0-9._-]{1,80}$" }),
              media_type: Type.Union([
                Type.Literal("image/png"),
                Type.Literal("image/jpeg"),
                Type.Literal("image/webp"),
                Type.Literal("text/plain")
              ]),
              data_base64: Type.String({ maxLength: 131072 })
            },
            { additionalProperties: false }
          )
        },
        { additionalProperties: false }
      )
    ])
  },
  { additionalProperties: false }
);

/** A rejected edit never changes the stored project; the reason is reportable. */
const EDIT_REASONS = [
  "INVALID_EDIT",
  "INVALID_GAME_PROJECT_V2",
  "INVALID_SITE_PROJECT",
  "BLOCK_NOT_FOUND",
  "SCENE_NOT_FOUND",
  "MODEL_NOT_FOUND",
  "MODEL_NAME_MISMATCH",
  "MODEL_FORMAT_UNSUPPORTED",
  "INVALID_COLOR",
  "ASSET_EXISTS",
  "ASSET_NOT_FOUND",
  "AMBIGUOUS_SECTION",
  "RESULT_INVALID"
];

export function registerGameSiteEditRoutes(
  app: FastifyInstance,
  store: CanvasArtifactStore,
  identityFor: (request: FastifyRequest) => IdentityContext
): void {
  const handle = (
    reply: { code: (n: number) => { send: (o: unknown) => unknown } },
    error: unknown
  ) => {
    if (error instanceof CanvasConflictError)
      return reply.code(409).send({
        error: { code: "PROJECT_VERSION_CONFLICT", currentVersion: error.currentVersion }
      });
    if (error instanceof CanvasLimitError)
      return reply.code(/FENCED|CONFLICT/.test(error.code) ? 409 : 413).send({
        error: { code: error.code }
      });
    if (error instanceof Error && EDIT_REASONS.includes(error.message))
      return reply
        .code(400)
        .send({ error: { code: "PROJECT_EDIT_REJECTED", reason: error.message } });
    throw error;
  };
  /** Non-null only when the artifact content is a project of the expected format. */
  const loadProjectContent = (content: string, format: string): string | null => {
    let parsed: { format?: string };
    try {
      parsed = JSON.parse(content) as { format?: string };
    } catch {
      return null;
    }
    return parsed.format === format ? content : null;
  };

  app.post<{
    Params: { projectId: string; artifactId: string };
    Body: { base_version: number; edit: V2FieldEdit };
  }>(
    "/api/v1/projects/:projectId/games/:artifactId/edits",
    { schema: { params, body: gameEditBody } },
    (request, reply) => {
      try {
        const ownerId = identityFor(request).owner_id;
        const { projectId, artifactId: id } = request.params;
        const existing = store.get(projectId, ownerId, id);
        if (!existing || existing.artifact.format !== "code")
          return reply.code(404).send({ error: { code: "GAME_PROJECT_NOT_FOUND" } });
        const source = loadProjectContent(existing.revision.content, GAME_PROJECT_V2_FORMAT);
        if (source === null)
          return reply.code(404).send({ error: { code: "GAME_PROJECT_NOT_FOUND" } });
        const result = applyV2FieldEdit(source, request.body.edit);
        if (!result.ok)
          return reply
            .code(400)
            .send({ error: { code: "PROJECT_EDIT_REJECTED", reason: result.error } });
        const saved = store.update(projectId, ownerId, id, {
          baseVersion: request.body.base_version,
          title: existing.artifact.title,
          format: "code",
          content: result.json
        });
        return saved ?? reply.code(404).send({ error: { code: "GAME_PROJECT_NOT_FOUND" } });
      } catch (error) {
        return handle(reply, error);
      }
    }
  );

  app.post<{
    Params: { projectId: string; artifactId: string };
    Body: {
      base_version: number;
      edit:
        | { kind: "block"; id: string; title: string; html: string }
        | { kind: "resource"; resource: SiteResource };
    };
  }>(
    "/api/v1/projects/:projectId/sites/:artifactId/edits",
    { schema: { params, body: siteEditBody } },
    (request, reply) => {
      try {
        const ownerId = identityFor(request).owner_id;
        const { projectId, artifactId: id } = request.params;
        const existing = store.get(projectId, ownerId, id);
        if (!existing || existing.artifact.format !== "code")
          return reply.code(404).send({ error: { code: "SITE_PROJECT_NOT_FOUND" } });
        const source = loadProjectContent(existing.revision.content, SITE_PROJECT_FORMAT);
        if (source === null)
          return reply.code(404).send({ error: { code: "SITE_PROJECT_NOT_FOUND" } });
        const result =
          request.body.edit.kind === "block"
            ? editSiteBlock(source, request.body.edit.id, {
                title: request.body.edit.title,
                html: request.body.edit.html
              })
            : editSiteResource(source, request.body.edit.resource);
        if (!result.ok)
          return reply
            .code(400)
            .send({ error: { code: "PROJECT_EDIT_REJECTED", reason: result.error } });
        const saved = store.update(projectId, ownerId, id, {
          baseVersion: request.body.base_version,
          title: existing.artifact.title,
          format: "code",
          content: result.json
        });
        return saved ?? reply.code(404).send({ error: { code: "SITE_PROJECT_NOT_FOUND" } });
      } catch (error) {
        return handle(reply, error);
      }
    }
  );
}
