import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import type { MediaService } from "../src/media/media-service.js";
import { studioAssetAttachment, studioAssetHandoff } from "../src/media/image-studio-handoff.js";
it("pins the verified original and never exposes another owner's asset", () => {
  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0GQAAAAASUVORK5CYII=",
    "base64"
  );
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const id = "11111111-1111-4111-8111-111111111111";
  const media = {
    get: (jobId: string, owner: string) =>
      jobId === id && owner === "alice"
        ? { kind: "image", status: "done", asset: { sha256 } }
        : null,
    asset: (jobId: string, owner: string) =>
      jobId === id && owner === "alice" ? { mime: "image/png", bytes } : null
  } as unknown as MediaService;
  expect(studioAssetHandoff(media, "alice", id).descriptor).toMatchObject({
    sha256,
    access: "owner_session",
    model_context: "metadata_only"
  });
  expect(studioAssetAttachment(media, "alice", id, sha256).data_base64).toBe(
    bytes.toString("base64")
  );
  expect(() => studioAssetAttachment(media, "bob", id, sha256)).toThrow("MEDIA_SOURCE_NOT_FOUND");
  expect(() => studioAssetAttachment(media, "alice", id, "0".repeat(64))).toThrow(
    "IMAGE_SOURCE_CHANGED"
  );
});
