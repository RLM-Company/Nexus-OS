import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import type { ManagerWorkStore, ProjectStore } from "@cosmora/db";
import { Type } from "typebox";

export function registerImageStudioWorkBriefRoutes(
  app: FastifyInstance,
  works: ManagerWorkStore,
  projects: ProjectStore,
  identityFor: (request: FastifyRequest) => IdentityContext
): void {
  const id = Type.String({ minLength: 1, maxLength: 160 });
  app.post<{
    Body: {
      project_id: string;
      work_id: string;
      artifact_id: string;
      version: number;
      sha256: string;
    };
  }>(
    "/api/v1/media/image-studio/work-brief",
    {
      schema: {
        body: Type.Object(
          {
            project_id: id,
            work_id: id,
            artifact_id: id,
            version: Type.Integer({ minimum: 1 }),
            sha256: Type.String({ pattern: "^[a-f0-9]{64}$" })
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const owner = identityFor(request).owner_id;
      const ref = request.body;
      const missing = () => reply.code(404).send({ error: { code: "WORK_RESULT_NOT_FOUND" } });
      if (!projects.getProject(ref.project_id, owner)) return missing();
      const work = works.get(ref.work_id, owner);
      const file = works.runtime.artifact(ref.project_id, owner, ref.artifact_id);
      if (
        !work ||
        work.project_id !== ref.project_id ||
        !file ||
        file.metadata.work_id !== ref.work_id
      )
        return missing();
      if (
        work.status !== "completed" ||
        work.review?.verdict !== "PASS" ||
        !file.metadata.published
      )
        return reply.code(409).send({ error: { code: "WORK_REVIEW_REQUIRED" } });
      if (
        file.metadata.version !== ref.version ||
        file.metadata.sha256 !== ref.sha256 ||
        createHash("sha256").update(file.content).digest("hex") !== ref.sha256 ||
        Buffer.byteLength(file.content) !== file.metadata.bytes
      )
        return reply.code(409).send({ error: { code: "WORK_RESULT_CHANGED" } });
      if (
        !/\.(txt|md)$/i.test(file.metadata.name) ||
        !file.content.trim() ||
        file.content.length > 1800
      )
        return reply.code(422).send({ error: { code: "INVALID_IMAGE_BRIEF" } });
      return { name: file.metadata.name, prompt: file.content, source: ref };
    }
  );
}
