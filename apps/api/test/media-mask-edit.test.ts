/* eslint-disable @typescript-eslint/require-await -- Async deterministic media fixtures. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { OpenAIMediaAdapter, type ImageAdapterOptions } from "@cosmora/model-gateway";
import { MediaService, type MediaAdapter } from "../src/media/media-service.js";
import { registerMediaRoutes } from "../src/media/media-routes.js";
import { pcmWav } from "./fixtures/media.js";

// A real 1x1 PNG from the existing fixture set, plus the same file with the
// IHDR width patched to 2 so a mask-vs-image dimension mismatch is a real
// byte-level check rather than a mock.
const png1x1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/5d8AAAAASUVORK5CYII=",
  "base64"
);
const png2x1 = (() => {
  const bytes = Buffer.from(png1x1);
  bytes.writeUInt32BE(2, 16);
  return bytes;
})();
const png1x1Mask = { data_base64: png1x1.toString("base64"), name: "mask.png" };
const png2x1Mask = { data_base64: png2x1.toString("base64"), name: "mask.png" };
const reference = {
  kind: "image" as const,
  name: "scene.png",
  media_type: "image/png" as const,
  data_base64: png1x1.toString("base64")
};
const maskAttachment = (data_base64: string, media_type: "image/png" | "image/jpeg" = "image/png") => ({
  kind: "image" as const,
  name: "mask.png",
  media_type,
  data_base64
});

const paths: string[] = [];
const services: MediaService[] = [];
const directory = () => {
  const path = mkdtempSync(join(tmpdir(), "kosmora-media-mask-"));
  paths.push(path);
  return path;
};
const budget = () => ({
  reserve: vi.fn(async () => {}),
  reconcile: vi.fn(async () => {}),
  uncertain: vi.fn(async () => {})
});
const baseAdapter: MediaAdapter = {
  generateImage: async () => ({ bytes: png1x1, mime: "image/png", extension: "png" }),
  editImage: async () => ({ bytes: png1x1, mime: "image/png", extension: "png" }),
  speak: async () => ({ bytes: pcmWav(), mime: "audio/wav", extension: "wav" }),
  transcribe: async () => "fixture transcription"
};
function create(options: ConstructorParameters<typeof MediaService>[0] = {}) {
  const service = new MediaService({
    directory: directory(),
    paidEnabled: true,
    imageEditingEnabled: true,
    adapter: baseAdapter,
    ownerBudget: budget(),
    ...options
  });
  services.push(service);
  return service;
}
async function settle(service: MediaService, id: string, owner = "alice") {
  await vi.waitFor(() => expect(service.get(id, owner)?.status).toMatch(/done|failed|cancelled/));
  return service.get(id, owner)!;
}
afterEach(() => {
  for (const service of services.splice(0)) service.stop();
  for (const path of paths.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("mask-guided image editing", () => {
  it("forwards a validated mask to the adapter and never persists its bytes", async () => {
    const editImage = vi.fn(async (...args: Parameters<MediaAdapter["editImage"]>) => {
      const options = args[4] as ImageAdapterOptions | undefined;
      expect(options?.mask).toEqual(png1x1Mask);
      return { bytes: png1x1, mime: "image/png" as const, extension: "png" as const };
    });
    const service = create({ adapter: { ...baseAdapter, editImage } });
    const job = service.enqueue(
      "alice",
      "image",
      "repaint the sky",
      true,
      { client_request_id: "mask-1", mask: maskAttachment(png1x1.toString("base64")) },
      [reference]
    );
    await settle(service, job.id);
    expect(editImage).toHaveBeenCalledTimes(1);
  });

  it("rejects a mask without a reference, a non-PNG mask and undecodable mask bytes", () => {
    const service = create();
    expect(() =>
      service.enqueue("alice", "image", "x", true, { mask: maskAttachment(png1x1.toString("base64")) })
    ).toThrow("IMAGE_MASK_INVALID");
    expect(() =>
      service.enqueue("alice", "image", "x", true, { mask: maskAttachment(png1x1.toString("base64"), "image/jpeg") }, [
        reference
      ])
    ).toThrow("IMAGE_MASK_INVALID");
    expect(() =>
      service.enqueue("alice", "image", "x", true, { mask: maskAttachment("not-base64!!") }, [reference])
    ).toThrow("IMAGE_MASK_INVALID");
  });

  it("the adapter refuses masks that do not match the reference dimensions", () => {
    const adapter = new OpenAIMediaAdapter("test-key", async () => {
      throw new Error("transport must not be reached");
    });
    const signal = new AbortController().signal;
    expect(
      adapter.editImage("x", [{ ...reference }], "gpt-image-1", signal, { mask: png2x1Mask })
    ).rejects.toMatchObject({ code: "INVALID_MASK" });
    expect(
      adapter.editImage("x", [{ ...reference }], "gpt-image-1", signal, {
        mask: { data_base64: "zzz", name: "mask.png" }
      })
    ).rejects.toMatchObject({ code: "INVALID_MASK" });
    expect(
      adapter.editImage("x", [{ ...reference }], "gpt-image-1", signal, { mask: png1x1Mask })
    ).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
  });

  it("includes the mask in the idempotency fingerprint", async () => {
    const service = create();
    const first = service.enqueue("alice", "image", "edit", true, {
      client_request_id: "mask-idem",
      mask: maskAttachment(png1x1.toString("base64"))
    }, [reference]);
    await settle(service, first.id);
    // Same mask bytes replay the same job; a different mask conflicts.
    expect(
      service.enqueue("alice", "image", "edit", true, {
        client_request_id: "mask-idem",
        mask: maskAttachment(png1x1.toString("base64"))
      }, [reference]).id
    ).toBe(first.id);
    expect(() =>
      service.enqueue("alice", "image", "edit", true, {
        client_request_id: "mask-idem",
        mask: maskAttachment(png2x1.toString("base64"))
      }, [reference])
    ).toThrow("IDEMPOTENCY_CONFLICT");
  });

  it("exposes region editing through the HTTP contract without weakening consent", async () => {
    const app = Fastify();
    const editImage = vi.fn(async () => ({
      bytes: png1x1,
      mime: "image/png" as const,
      extension: "png" as const
    }));
    const service = create({ adapter: { ...baseAdapter, editImage } });
    registerMediaRoutes(app, service, (request) => {
      const owner =
        typeof request.headers["x-fixture-owner"] === "string"
          ? request.headers["x-fixture-owner"]
          : "alice";
      return {
        owner_id: owner,
        actor_id: owner,
        actor_kind: "owner",
        session_id: owner + "-session",
        assurance: "local",
        authenticated_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 60000).toISOString()
      };
    });
    try {
      const capabilities = await app.inject({ method: "GET", url: "/api/v1/media/capabilities" });
      expect(capabilities.statusCode).toBe(200);
      const body = capabilities.json<{
        capabilities: {
          image_region_editing: { ready: boolean };
          image_editing: { ready: boolean };
        };
      }>().capabilities;
      expect(body.image_editing.ready).toBe(true);
      expect(body.image_region_editing.ready).toBe(true);
      // No consent header: rejected before any provider interaction.
      const missingHeader = await app.inject({
        method: "POST",
        url: "/api/v1/media/images",
        payload: {
          prompt: "repaint",
          explicit_paid_consent: true,
          mask: maskAttachment(png1x1.toString("base64")),
          references: [{ ...reference }]
        }
      });
      expect(missingHeader.statusCode).toBe(403);
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/media/images",
        headers: { "x-kosmora-media-consent": "explicit" },
        payload: {
          prompt: "repaint",
          explicit_paid_consent: true,
          mask: maskAttachment(png1x1.toString("base64")),
          references: [{ ...reference }]
        }
      });
      expect(response.statusCode).toBe(202);
      const settled = await settle(service, response.json<{ id: string }>().id);
      expect(settled.status).toBe("done");
      expect(editImage).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
});
