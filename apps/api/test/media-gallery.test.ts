import Fastify from "fastify";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { registerMediaRoutes } from "../src/media/media-routes.js";
import { MediaFileStore } from "../src/media/media-store.js";
import { MediaService } from "../src/media/media-service.js";
import { generateChatImage } from "../src/media/chat-images.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQDC3/DwADNQHdEwY0lAAAAABJRU5ErkJggg==",
  "base64"
);

describe("owner image gallery, without a provider", () => {
  it("includes real chat and Studio execution paths with a deterministic adapter, and GET never generates", async () => {
    const directory = mkdtempSync(join(tmpdir(), "kosmora-gallery-paths-"));
    let calls = 0;
    const service = new MediaService({
      directory,
      paidEnabled: true,
      ownerBudget: {
        reserve: () => Promise.resolve(),
        reconcile: () => Promise.resolve(),
        uncertain: () => Promise.resolve()
      },
      adapter: {
        generateImage: () => {
          calls++;
          return Promise.resolve({
            bytes: png,
            mime: "image/png" as const,
            extension: "png" as const
          });
        },
        speak: () => Promise.reject(new Error("unconfigured")),
        transcribe: () => Promise.reject(new Error("unconfigured"))
      }
    });
    const app = Fastify();
    registerMediaRoutes(app, service, () => ({ owner_id: "alice" }) as never);
    try {
      const chatId = await generateChatImage(
        service,
        "alice",
        "Лунная станция",
        new AbortController().signal
      );
      const studio = await app.inject({
        method: "POST",
        url: "/api/v1/media/images",
        headers: { "x-kosmora-media-consent": "explicit" },
        payload: { prompt: "Орбитальная станция", explicit_paid_consent: true }
      });
      expect(studio.statusCode).toBe(202);
      const studioId = studio.json<{ id: string }>().id;
      for (let index = 0; index < 50 && service.get(studioId, "alice")?.status !== "done"; index++)
        await new Promise((resolve) => setTimeout(resolve, 5));
      for (let index = 0; index < 3; index++) {
        const response = await app.inject({ method: "GET", url: "/api/v1/media/gallery" });
        const ids = response.json<{ items: { id: string }[] }>().items.map((item) => item.id);
        expect(ids.sort()).toEqual([chatId, studioId].sort());
      }
      expect(calls).toBe(2);
    } finally {
      await app.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it("lists only published owned images across restart; verified download and deletion retain the owner fence", async () => {
    const directory = mkdtempSync(join(tmpdir(), "kosmora-gallery-"));
    const store = new MediaFileStore(directory);
    const image = (owner: string) => {
      const job = store.create(owner, "image", {
        provider: "fixture-only-private-provider",
        parameters: { private: "must not be in the gallery" }
      });
      store.transition(job.id, owner, "running");
      store.complete(
        job.id,
        owner,
        { bytes: png, mime: "image/png", extension: "png" },
        "reconciled"
      );
      return job.id;
    };
    const aliceId = image("alice");
    const bobId = image("bob");
    const failed = store.create("alice", "image");
    store.transition(failed.id, "alice", "failed", "fixture");
    store.create("alice", "image");
    const transcript = store.create("alice", "transcription");
    store.transition(transcript.id, "alice", "running");
    store.completeTranscript(transcript.id, "alice", "private transcript", "reconciled");
    // Load the on-disk results in a service with no key, adapter or paid execution.
    const service = new MediaService({ directory, paidEnabled: false });
    const app = Fastify();
    registerMediaRoutes(
      app,
      service,
      (request) =>
        ({
          owner_id: request.headers.authorization === "Bearer bob" ? "bob" : "alice"
        }) as never
    );
    try {
      for (const [owner, ownId, foreignId] of [
        ["alice", aliceId, bobId],
        ["bob", bobId, aliceId]
      ]) {
        const headers = { authorization: `Bearer ${owner}` };
        const response = await app.inject({ method: "GET", url: "/api/v1/media/gallery", headers });
        expect(response.statusCode).toBe(200);
        expect(response.headers["cache-control"]).toBe("private, no-store");
        expect(response.json()).toMatchObject({
          items: [
            {
              id: ownId,
              status: "done",
              asset: { mime: "image/png", bytes: png.length, width: 1, height: 1 }
            }
          ]
        });
        expect(response.json<{ items: unknown[] }>().items).toHaveLength(1);
        for (const privateValue of [
          foreignId,
          "private transcript",
          "private-provider",
          "owner_id",
          "parameters",
          "request_fingerprint"
        ])
          expect(response.body).not.toContain(privateValue);
        const download = await app.inject({
          method: "GET",
          url: `/api/v1/media/assets/${ownId}?download=1`,
          headers
        });
        expect(download.rawPayload).toEqual(png);
        expect(download.headers["content-disposition"]).toContain("attachment;");
        expect(
          (await app.inject({ method: "GET", url: `/api/v1/media/assets/${foreignId}`, headers }))
            .statusCode
        ).toBe(404);
        expect(
          (
            await app.inject({
              method: "DELETE",
              url: `/api/v1/media/assets/${foreignId}`,
              headers
            })
          ).statusCode
        ).toBe(404);
      }
      await app.inject({ method: "DELETE", url: `/api/v1/media/assets/${aliceId}` });
      expect((await app.inject({ method: "GET", url: "/api/v1/media/gallery" })).json()).toEqual({
        items: []
      });
      expect(service.list("alice")).toHaveLength(3);
      expect(service.list("bob")).toHaveLength(1);
    } finally {
      await app.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reports unavailable storage rather than an empty gallery", async () => {
    const app = Fastify();
    registerMediaRoutes(app, new MediaService({}), () => ({ owner_id: "alice" }) as never);
    try {
      const response = await app.inject({ method: "GET", url: "/api/v1/media/gallery" });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ error: { code: "MEDIA_STORAGE_UNAVAILABLE" } });
    } finally {
      await app.close();
    }
  });
});
