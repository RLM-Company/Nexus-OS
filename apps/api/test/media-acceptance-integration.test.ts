/* eslint-disable @typescript-eslint/require-await -- Async deterministic media and budget fixtures. */
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import {
  OpenAIMediaAdapter,
  MediaCapabilityRegistry,
  validateImageParameters,
  validateSpeechParameters,
  estimateWavDurationSeconds
} from "@cosmora/model-gateway";
import { MediaService, type MediaAdapter } from "../src/media/media-service.js";
import { MediaFileStore } from "../src/media/media-store.js";
import { registerMediaRoutes } from "../src/media/media-routes.js";
import { pcmWav } from "./fixtures/media.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQDC3/DwADNQHdEwY0lAAAAABJRU5ErkJggg==",
  "base64"
);
const paths: string[] = [];
const services: MediaService[] = [];
const directory = () => {
  const path = mkdtempSync(join(tmpdir(), "kosmora-media-integration-"));
  paths.push(path);
  return path;
};
const fixture: MediaAdapter = {
  generateImage: async () => ({ bytes: png, mime: "image/png", extension: "png" }),
  speak: async () => ({ bytes: pcmWav(), mime: "audio/wav", extension: "wav" }),
  transcribe: async () => "fixture transcription"
};
const budget = () => ({
  reserve: vi.fn(async () => {}),
  reconcile: vi.fn(async () => {}),
  uncertain: vi.fn(async () => {})
});
function create(options: ConstructorParameters<typeof MediaService>[0] = {}) {
  const service = new MediaService({
    directory: directory(),
    paidEnabled: true,
    adapter: fixture,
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

describe("reviewed Gemini media integration", () => {
  it("validates geometry honestly and supports provider opus rather than nonexistent ogg output option", () => {
    const registry = new MediaCapabilityRegistry();
    expect(
      validateImageParameters(registry.route("image_generation"), { aspect_ratio: "3:2" }).size
    ).toBe("1536x1024");
    for (const value of [
      { aspect_ratio: "16:9" },
      { size: "1024x1024", aspect_ratio: "3:2" },
      { count: 2 },
      { reference_image_url: "https://example.com/a.png" }
    ])
      expect(() => validateImageParameters(registry.route("image_generation"), value)).toThrow();
    expect(
      validateSpeechParameters(registry.route("speech"), { format: "opus", speed: 1.5 }).format
    ).toBe("opus");
    expect(() => validateSpeechParameters(registry.route("speech"), { format: "ogg" })).toThrow();
  });
  it("rejects bad options before reserving, creating files or dispatching", () => {
    const ownerBudget = budget();
    const dispatch = vi.fn((...args: Parameters<MediaAdapter["generateImage"]>) =>
      fixture.generateImage(...args)
    );
    const path = directory();
    const service = create({
      directory: path,
      ownerBudget,
      adapter: { ...fixture, generateImage: dispatch }
    });
    expect(() =>
      service.enqueue("alice", "image", "moon", true, { aspect_ratio: "16:9" })
    ).toThrow();
    expect(() => service.enqueue("alice", "speech", "hello", true, { speed: 5 })).toThrow();
    expect(ownerBudget.reserve).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(readdirSync(path)).toEqual([]);
  });
  it("deduplicates concurrent and restarted requests, rejects changed input and isolates owners", async () => {
    const path = directory();
    const ownerBudget = budget();
    const dispatch = vi.fn((...args: Parameters<MediaAdapter["generateImage"]>) =>
      fixture.generateImage(...args)
    );
    const options = {
      directory: path,
      ownerBudget,
      adapter: { ...fixture, generateImage: dispatch }
    };
    const service = create(options);
    const first = service.enqueue("alice", "image", "moon", true, {
      client_request_id: "stable-id"
    });
    expect(
      service.enqueue("alice", "image", "moon", true, { client_request_id: "stable-id" }).id
    ).toBe(first.id);
    expect(() =>
      service.enqueue("alice", "image", "sun", true, { client_request_id: "stable-id" })
    ).toThrow("IDEMPOTENCY_CONFLICT");
    await settle(service, first.id);
    service.stop();
    const restart = create(options);
    expect(
      restart.enqueue("alice", "image", "moon", true, { client_request_id: "stable-id" }).id
    ).toBe(first.id);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(ownerBudget.reserve).toHaveBeenCalledTimes(1);
    const foreign = restart.enqueue("bob", "image", "moon", true, {
      client_request_id: "stable-id"
    });
    await settle(restart, foreign.id, "bob");
    expect(foreign.id).not.toBe(first.id);
    expect(restart.asset(first.id, "bob")).toBeNull();
  });
  it("preserves editing and includes references in idempotency fingerprints without persisting images", async () => {
    const editImage = vi.fn(async () => ({
      bytes: png,
      mime: "image/png" as const,
      extension: "png" as const
    }));
    const path = directory();
    const service = create({
      directory: path,
      imageEditingEnabled: true,
      adapter: { ...fixture, editImage }
    });
    const references = [
      {
        kind: "image" as const,
        name: "moon.png",
        media_type: "image/png" as const,
        data_base64: png.toString("base64")
      }
    ];
    const job = service.enqueue(
      "alice",
      "image",
      "edit",
      true,
      { client_request_id: "edit-id" },
      references
    );
    await settle(service, job.id);
    expect(editImage).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(path, `${job.id}.json`), "utf8")).not.toContain(
      png.toString("base64")
    );
    expect(() =>
      service.enqueue("alice", "image", "edit", true, { client_request_id: "edit-id" })
    ).toThrow("IDEMPOTENCY_CONFLICT");
  });
  it("enforces WAV duration even with intervening chunks and invalid headers", async () => {
    expect(estimateWavDurationSeconds(pcmWav(61, true))).toBe(61);
    const service = create();
    expect(() =>
      service.enqueueTranscription("alice", pcmWav(61, true), "audio/wav", true, {
        duration_seconds: 1
      })
    ).toThrow("AUDIO_DURATION_INVALID");
    expect(() =>
      service.enqueueTranscription("alice", Buffer.from("RIFFexample"), "audio/wav", true)
    ).toThrow("AUDIO_FORMAT_INVALID");
    const job = service.enqueueTranscription("alice", pcmWav(0.2, true), "audio/wav", true, {
      language: "ru",
      client_request_id: "stt-id"
    });
    expect((await settle(service, job.id)).transcript).toBe("fixture transcription");
  });
  it("times out uncooperative work promptly but keeps its concurrency slot and never commits late bytes", async () => {
    let finish!: (value: Awaited<ReturnType<MediaAdapter["generateImage"]>>) => void;
    const ownerBudget = budget();
    const service = create({
      executionTimeoutMs: 10,
      ownerBudget,
      adapter: {
        ...fixture,
        generateImage: () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      }
    });
    const job = service.enqueue("alice", "image", "moon", true);
    expect(await settle(service, job.id)).toMatchObject({
      status: "failed",
      error_code: "timeout",
      budget_state: "reserved"
    });
    expect(() => service.enqueue("alice", "image", "another", true)).toThrow("MEDIA_BUSY");
    finish(await fixture.generateImage("", "gpt-image-1", new AbortController().signal));
    await vi.waitFor(() => expect(ownerBudget.uncertain).toHaveBeenCalled());
    expect(service.asset(job.id, "alice")).toBeNull();
    expect(service.get(job.id, "alice")).toMatchObject({
      status: "failed",
      error_code: "timeout",
      budget_state: "uncertain"
    });
  });
  it("does not reclassify user cancellation as timeout and stops emergency work", async () => {
    let finish!: (value: Awaited<ReturnType<MediaAdapter["generateImage"]>>) => void;
    let emergency = false;
    const service = create({
      executionTimeoutMs: 25,
      emergencyStopped: () => emergency,
      adapter: {
        ...fixture,
        generateImage: () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      }
    });
    const job = service.enqueue("alice", "image", "moon", true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(finish).toBeTypeOf("function");
    service.cancel(job.id, "alice");
    await new Promise((resolve) => setTimeout(resolve, 30));
    finish(await fixture.generateImage("", "gpt-image-1", new AbortController().signal));
    expect((await settle(service, job.id)).status).toBe("cancelled");
    const stopped = create({
      emergencyStopped: () => emergency,
      adapter: {
        ...fixture,
        generateImage: () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      }
    });
    const second = stopped.enqueue("bob", "image", "moon", true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    emergency = true;
    expect(await settle(stopped, second.id, "bob")).toMatchObject({
      status: "failed",
      error_code: "EMERGENCY_STOP"
    });
    finish(await fixture.generateImage("", "gpt-image-1", new AbortController().signal));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  it("validates stored content on download and keeps legacy jobs readable", async () => {
    const path = directory();
    const service = create({ directory: path });
    const job = service.enqueue("alice", "image", "moon", true);
    await settle(service, job.id);
    expect(service.asset(job.id, "alice")?.bytes).toEqual(png);
    writeFileSync(join(path, `${job.id}.png`), Buffer.alloc(png.length));
    expect(service.asset(job.id, "alice")).toBeNull();
    expect(await service.delete(job.id, "bob")).toBe(false);
    expect(await service.delete(job.id, "alice")).toBe(true);
  });
  it("settles deactivation between polling ticks instead of leaving an orphan running job", async () => {
    for (const phase of ["provider", "ledger"]) {
      let active = true;
      const service = create({
        ownerActive: () => active,
        ownerBudget: {
          ...budget(),
          uncertain: async () => {
            if (phase === "ledger") active = false;
          }
        },
        adapter: {
          ...fixture,
          generateImage: async () => {
            if (phase === "provider") active = false;
            return fixture.generateImage("", "gpt-image-1", new AbortController().signal);
          }
        }
      });
      const job = service.enqueue("alice", "image", "moon", true);
      expect((await settle(service, job.id)).status).toBe("cancelled");
      expect(service.asset(job.id, "alice")).toBeNull();
    }
  });
  it("aborts even when the watchdog cannot persist its first transition", async () => {
    let finish!: (value: Awaited<ReturnType<MediaAdapter["generateImage"]>>) => void;
    let signal!: AbortSignal;
    const ownerBudget = budget();
    const service = create({
      executionTimeoutMs: 50,
      ownerBudget,
      adapter: {
        ...fixture,
        generateImage: (_prompt, _model, activeSignal) => {
          signal = activeSignal;
          return new Promise((resolve) => {
            finish = resolve;
          });
        }
      }
    });
    const job = service.enqueue("alice", "image", "moon", true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const transition = vi
      .spyOn(MediaFileStore.prototype, "transition")
      .mockImplementationOnce(() => {
        throw Error("fixture write failure");
      });
    try {
      await vi.waitFor(() => expect(signal.aborted).toBe(true));
      finish(await fixture.generateImage("", "gpt-image-1", new AbortController().signal));
      expect(await settle(service, job.id)).toMatchObject({
        status: "failed",
        error_code: "timeout"
      });
      expect(service.asset(job.id, "alice")).toBeNull();
      await vi.waitFor(() => expect(ownerBudget.uncertain).toHaveBeenCalled());
    } finally {
      transition.mockRestore();
    }
  });
  it("sends an owner-confirmed PNG mask through the real multipart adapter once", async () => {
    const maskBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=";
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({ data: [{ b64_json: maskBase64 }] })
    );
    const path = directory();
    const ownerBudget = budget();
    const service = create({
      directory: path,
      imageEditingEnabled: true,
      adapter: new OpenAIMediaAdapter("fixture-only", fetchImpl),
      ownerBudget
    });
    const app = Fastify();
    registerMediaRoutes(app, service, () => ({ owner_id: "alice" }) as never);
    const submit = (mask_base64: string) =>
      app.inject({
        method: "POST",
        url: "/api/v1/media/images",
        headers: { "x-kosmora-media-consent": "explicit", "idempotency-key": "masked-fixture" },
        payload: {
          prompt: "правка по маске",
          explicit_paid_consent: true,
          mask_base64,
          references: [
            {
              kind: "image",
              name: "source.png",
              media_type: "image/png",
              data_base64: maskBase64
            }
          ]
        }
      });
    try {
      const corruptMask = Buffer.from(maskBase64, "base64");
      corruptMask[29] = corruptMask[29]! ^ 1;
      const invalid = await submit(corruptMask.toString("base64"));
      expect(invalid.statusCode, invalid.body).toBe(400);
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(ownerBudget.reserve).not.toHaveBeenCalled();
      const accepted = await submit(maskBase64);
      expect(accepted.statusCode, accepted.body).toBe(202);
      const id = accepted.json<{ id: string }>().id;
      const job = await settle(service, id);
      expect(job.status).toBe("done");
      const replay = await submit(maskBase64);
      expect(replay.json<{ id: string }>().id).toBe(id);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(fetchImpl.mock.calls[0]?.[0]).toBe("https://api.openai.com/v1/images/edits");
      const form = fetchImpl.mock.calls[0]?.[1]?.body as FormData;
      const mask = form.get("mask") as File;
      expect(mask.type).toBe("image/png");
      expect(Buffer.from(await mask.arrayBuffer()).toString("base64")).toBe(maskBase64);
      expect(job.parameters?.mask_sha256).toMatch(/^[a-f0-9]{64}$/u);
      expect(readFileSync(join(path, `${id}.json`), "utf8")).not.toContain(maskBase64);
      expect(service.asset(id, "alice")?.bytes).toEqual(Buffer.from(maskBase64, "base64"));
      expect(service.asset(id, "bob")).toBeNull();
    } finally {
      await app.close();
    }
  });

  it("refuses empty and header-only speech, and records the duration of stored PCM WAV", async () => {
    const wave = pcmWav(0.25);
    const mpeg2 = Buffer.alloc(192);
    for (const offset of [0, 96]) mpeg2.set([0xff, 0xf3, 0x44, 0xc0], offset);
    const speak = vi
      .fn()
      .mockResolvedValueOnce({ bytes: Buffer.alloc(0), mime: "audio/wav", extension: "wav" })
      .mockResolvedValueOnce({ bytes: wave.subarray(0, 44), mime: "audio/wav", extension: "wav" })
      .mockResolvedValueOnce({
        bytes: Buffer.from("ID3-prefix"),
        mime: "audio/mpeg",
        extension: "mp3"
      })
      .mockResolvedValueOnce({ bytes: wave, mime: "audio/wav", extension: "wav" })
      .mockResolvedValueOnce({ bytes: mpeg2, mime: "audio/mpeg", extension: "mp3" });
    const service = create({ adapter: { ...fixture, speak } });
    for (const format of ["wav", "wav", "mp3"] as const) {
      const job = service.enqueue("alice", "speech", "fixture", true, { format });
      expect(await settle(service, job.id)).toMatchObject({ status: "failed", asset: null });
    }
    const job = service.enqueue("alice", "speech", "fixture", true, { format: "wav" });
    expect(await settle(service, job.id)).toMatchObject({ status: "done", duration_seconds: 0.25 });
    expect(service.asset(job.id, "alice")?.bytes).toEqual(wave);
    const low = service.enqueue("alice", "speech", "lower sample rate", true, { format: "mp3" });
    expect(await settle(service, low.id)).toMatchObject({
      status: "done",
      duration_seconds: 0.048
    });
    const out = process.env.KOSMORA_STUDIO_PROOF_DIR;
    if (out) {
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "synthetic-speech.wav"), wave);
    }
  });

  it("refuses a provider PNG with a valid envelope and broken compressed pixels without replaying the paid request", async () => {
    const corrupt = Buffer.from(png);
    const start = corrupt.indexOf("IDAT");
    const end = start + 4 + corrupt.readUInt32BE(start - 4);
    corrupt[start + 4] = 0;
    corrupt.writeUInt32BE(crc32(corrupt.subarray(start, end)), end);
    const transport = vi.fn<typeof fetch>(async () =>
      Response.json({ data: [{ b64_json: corrupt.toString("base64") }] })
    );
    const service = create({ adapter: new OpenAIMediaAdapter("fixture-only", transport) });
    const app = Fastify();
    registerMediaRoutes(app, service, () => ({ owner_id: "alice" }) as never);
    const submit = () =>
      app.inject({
        method: "POST",
        url: "/api/v1/media/images",
        headers: { "x-kosmora-media-consent": "explicit" },
        payload: {
          prompt: "изображение",
          explicit_paid_consent: true,
          client_request_id: "broken-pixels"
        }
      });
    try {
      const first = await submit();
      expect(first.statusCode).toBe(202);
      const { id } = first.json<{ id: string }>();
      expect(await settle(service, id)).toMatchObject({
        status: "failed",
        error_code: "corrupt_response",
        asset: null
      });
      expect((await app.inject(`/api/v1/media/assets/${id}`)).statusCode).toBe(404);
      expect((await submit()).json()).toMatchObject({ id });
      expect(transport).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it("uses the exact saved PNG as the first masked reference and preserves both versions across restart", async () => {
    const source = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
      "base64"
    );
    const edited = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC",
      "base64"
    );
    const mask =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=";
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      expect([
        "https://api.openai.com/v1/images/generations",
        "https://api.openai.com/v1/images/edits"
      ]).toContain(url);
      const bytes = url.endsWith("/edits") ? edited : source;
      return Response.json({ data: [{ b64_json: bytes.toString("base64") }] });
    });
    const options = {
      directory: directory(),
      imageEditingEnabled: true,
      adapter: new OpenAIMediaAdapter("fixture-only", fetchImpl)
    };
    const service = create(options);
    const app = Fastify();
    registerMediaRoutes(
      app,
      service,
      (request) =>
        ({ owner_id: request.headers.authorization === "Bearer bob" ? "bob" : "alice" }) as never
    );
    const submit = (body: Record<string, unknown>, owner = "alice") =>
      app.inject({
        method: "POST",
        url: "/api/v1/media/images",
        headers: { "x-kosmora-media-consent": "explicit", authorization: `Bearer ${owner}` },
        payload: { prompt: "изображение", explicit_paid_consent: true, ...body }
      });
    try {
      const first = await submit({ client_request_id: "original" });
      expect(first.statusCode, first.body).toBe(202);
      const originalId = first.json<{ id: string }>().id;
      expect((await settle(service, originalId)).status).toBe("done");
      const payload = {
        source_job_id: originalId,
        source_sha256: createHash("sha256").update(source).digest("hex"),
        mask_base64: mask,
        client_request_id: "edit-saved"
      };
      expect((await submit(payload, "bob")).statusCode).toBe(404);
      expect((await submit({ ...payload, explicit_paid_consent: false })).statusCode).toBe(403);
      expect(
        (await submit({ ...payload, mask_base64: source.toString("base64") })).statusCode
      ).toBe(400);
      const mismatchedSource = await submit({
        ...payload,
        source_sha256: createHash("sha256").update(edited).digest("hex")
      });
      expect(mismatchedSource.statusCode).toBe(409);
      expect(mismatchedSource.json()).toMatchObject({ error: { code: "IMAGE_SOURCE_CHANGED" } });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      const second = await submit(payload);
      expect(second.statusCode, second.body).toBe(202);
      const editedId = second.json<{ id: string }>().id;
      const result = await settle(service, editedId);
      expect(result).toMatchObject({
        status: "done",
        parameters: {
          source_job_id: originalId,
          source_sha256: service.get(originalId, "alice")?.asset?.sha256
        }
      });
      const form = fetchImpl.mock.calls[1]?.[1]?.body as FormData;
      expect(Buffer.from(await (form.get("image") as File).arrayBuffer())).toEqual(source);
      expect(Buffer.from(await (form.get("mask") as File).arrayBuffer()).toString("base64")).toBe(
        mask
      );
      expect((await submit(payload)).json<{ id: string }>().id).toBe(editedId);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect((await submit({ ...payload, source_sha256: "0".repeat(64) })).statusCode).toBe(409);
      const reloaded = new MediaService({ directory: options.directory });
      expect(reloaded.asset(originalId, "alice")?.bytes).toEqual(source);
      expect(reloaded.asset(editedId, "alice")?.bytes).toEqual(edited);
      expect(reloaded.asset(editedId, "bob")).toBeNull();
      const out = process.env.KOSMORA_STUDIO_PROOF_DIR;
      if (out) {
        mkdirSync(out, { recursive: true });
        writeFileSync(join(out, "original.png"), reloaded.asset(originalId, "alice")!.bytes);
        writeFileSync(join(out, "edited.png"), reloaded.asset(editedId, "alice")!.bytes);
        writeFileSync(join(out, "mask.png"), Buffer.from(mask, "base64"));
        writeFileSync(
          join(out, "image-jobs.json"),
          JSON.stringify(
            {
              original: reloaded.get(originalId, "alice"),
              edited: reloaded.get(editedId, "alice"),
              edit_requests: fetchImpl.mock.calls.length - 1
            },
            null,
            2
          )
        );
      }
    } finally {
      await app.close();
    }
  });

  it("serves parameters and stable request IDs through the owner HTTP boundary without cached private metadata", async () => {
    const service = create();
    const app = Fastify();
    registerMediaRoutes(
      app,
      service,
      (request) =>
        ({ owner_id: request.headers.authorization === "Bearer bob" ? "bob" : "alice" }) as never
    );
    const headers = { "x-kosmora-media-consent": "explicit", "idempotency-key": "http-id" };
    try {
      const payload = {
        prompt: "moon",
        explicit_paid_consent: true,
        size: "1536x1024",
        quality: "medium"
      };
      const first = await app.inject({
        method: "POST",
        url: "/api/v1/media/images",
        headers,
        payload
      });
      expect(first.statusCode).toBe(202);
      const id = first.json<{ id: string }>().id;
      const second = await app.inject({
        method: "POST",
        url: "/api/v1/media/images",
        headers,
        payload
      });
      expect(second.json<{ id: string }>().id).toBe(id);
      await settle(service, id);
      expect(
        (
          await app.inject({
            url: `/api/v1/media/assets/${id}`,
            headers: { authorization: "Bearer bob" }
          })
        ).statusCode
      ).toBe(404);
      const conflict = await app.inject({
        method: "POST",
        url: "/api/v1/media/images",
        headers,
        payload: { ...payload, client_request_id: "different" }
      });
      expect(conflict.statusCode).toBe(400);
      const status = await app.inject({ url: `/api/v1/media/jobs/${id}` });
      expect(status.headers["cache-control"]).toBe("private, no-store");
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/v1/media/images",
            headers,
            payload: { ...payload, prompt: "sun" }
          })
        ).statusCode
      ).toBe(409);
    } finally {
      await app.close();
    }
  });
});

describe("media adapter protocol fixtures", () => {
  it.each([
    [401, "invalid_key"],
    [402, "insufficient_funds"],
    [404, "capability_unavailable"],
    [429, "rate_limit"],
    [504, "timeout"]
  ])("normalizes HTTP %i without echoing provider text or retrying", async (status, code) => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ error: { message: "private prompt and credential" } }), {
          status: Number(status)
        })
    );
    const adapter = new OpenAIMediaAdapter("fixture-only", fetchImpl);
    await expect(
      adapter.generateImage("moon", "gpt-image-1", new AbortController().signal)
    ).rejects.toMatchObject({ normalizedCode: code });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("retains configured proxy origin, forwards real image parameters and rejects arbitrary result URLs without fetching", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }))
    );
    const adapter = new OpenAIMediaAdapter(
      "fixture-only",
      fetchImpl,
      "https://ru.cheapvibecode.ru/v1"
    );
    await adapter.generateImage("moon", "gpt-image-1", new AbortController().signal, {
      size: "1536x1024",
      quality: "high"
    });
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("https://ru.cheapvibecode.ru/v1/images/generations");
    expect(JSON.parse(fetchImpl.mock.calls[0]?.[1]?.body as string)).toMatchObject({
      size: "1536x1024",
      quality: "high"
    });
    const remote = vi.fn(
      async () =>
        new Response(JSON.stringify({ data: [{ url: "https://public.example/private.png" }] }))
    );
    await expect(
      new OpenAIMediaAdapter("fixture-only", remote).generateImage(
        "moon",
        "gpt-image-1",
        new AbortController().signal
      )
    ).rejects.toMatchObject({ code: "INVALID_ASSET" });
    expect(remote).toHaveBeenCalledTimes(1);
  });
  it("passes TTS opus, voice and speed and persists the actual Ogg container type", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(Buffer.from("OggSfixture-opus"), { headers: { "content-type": "audio/ogg" } })
    );
    const binary = await new OpenAIMediaAdapter("fixture-only", fetchImpl).speak(
      "hello",
      "gpt-4o-mini-tts",
      new AbortController().signal,
      { voice: "coral", format: "opus", speed: 1.5 }
    );
    expect(binary).toMatchObject({ mime: "audio/ogg", extension: "ogg" });
    expect(JSON.parse(fetchImpl.mock.calls[0]?.[1]?.body as string)).toMatchObject({
      response_format: "opus",
      voice: "coral",
      speed: 1.5
    });
  });
  it("bounds streams after headers, propagates timeout and cancellation and never accepts a mismatched image format", async () => {
    const cancel = vi.fn();
    const stalled: typeof fetch = async () => new Response(new ReadableStream({ cancel }));
    await expect(
      new OpenAIMediaAdapter("fixture-only", stalled, undefined, 10).generateImage(
        "moon",
        "gpt-image-1",
        new AbortController().signal
      )
    ).rejects.toMatchObject({ normalizedCode: "timeout" });
    expect(cancel).toHaveBeenCalled();
    const controller = new AbortController();
    const pending = new OpenAIMediaAdapter("fixture-only", stalled).speak(
      "hello",
      "gpt-4o-mini-tts",
      controller.signal
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ normalizedCode: "aborted" });
    const adapter = new OpenAIMediaAdapter(
      "fixture-only",
      async () => new Response(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }))
    );
    await expect(
      adapter.generateImage("moon", "gpt-image-1", new AbortController().signal, { format: "jpeg" })
    ).rejects.toMatchObject({ normalizedCode: "invalid_mime" });
  });
});
