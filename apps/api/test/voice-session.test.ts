import { afterEach, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MediaService } from "../src/media/media-service.js";
import { VoiceSessions } from "../src/voice/voice-session.js";
import { LOCAL_DEVELOPMENT_IDENTITY as identity } from "../src/identity.js";
import { loadServerConfig } from "@cosmora/config";
import { buildApp } from "../src/app.js";
import { vi } from "vitest";
import { pcmWav } from "./fixtures/media.js";

const folders: string[] = [];
afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true });
});

it("uses the existing transcription budget, binds the session and never executes a transcript", async () => {
  const directory = mkdtempSync(join(tmpdir(), "voice-session-"));
  folders.push(directory);
  let calls = 0;
  let epoch = 0;
  const media = new MediaService({
    directory,
    paidEnabled: true,
    ownerBudget: {
      reserve: () => Promise.resolve(),
      reconcile: () => Promise.resolve(),
      uncertain: () => Promise.resolve()
    },
    adapter: {
      generateImage: () => Promise.reject(Error("unexpected")),
      speak: () => Promise.reject(Error("unexpected")),
      transcribe: () => {
        calls++;
        return Promise.resolve("Open my project");
      }
    }
  });
  const sessions = new VoiceSessions(
    media,
    () => epoch,
    () => false
  );
  const { session_id: id } = sessions.create(identity);
  try {
    expect(sessions.status().assistant.configured).toBe(false);
    const input = {
      kind: "transcription" as const,
      mime: "audio/wav" as const,
      audio_base64: Buffer.from(pcmWav()).toString("base64")
    };
    expect(() => sessions.submit(identity, id, "turn", input, false)).toThrow(
      "VOICE_CONSENT_REQUIRED"
    );
    const job = sessions.submit(identity, id, "turn", input, true);
    expect(sessions.submit(identity, id, "turn", input, true).job_id).toBe(job.job_id);
    expect(() => sessions.get({ ...identity, session_id: "different-browser" }, id)).toThrow(
      "VOICE_SESSION_NOT_FOUND"
    );
    await vi.waitFor(() => expect(media.get(job.job_id, identity.owner_id)?.status).toBe("done"));
    expect(sessions.handoff(identity, id, job.job_id)).toMatchObject({
      transcript: "Open my project",
      execution_authorized: false
    });
    expect(calls).toBe(1);
    epoch++;
    expect(() => sessions.get(identity, id)).toThrow("VOICE_SESSION_NOT_FOUND");
  } finally {
    sessions.stop();
    media.stop();
  }
});

it("exposes honest capabilities and refuses cross-origin voice session creation", async () => {
  const app = buildApp({
    config: loadServerConfig({ NODE_ENV: "test", WEB_ORIGIN: "https://kosmora.example" }),
    database: { ping: () => undefined }
  });
  try {
    const response = await app.inject("/api/v1/voice/capabilities");
    expect(response.json()).toMatchObject({
      assistant: { configured: false },
      transcription: { ready: false },
      realtime: false
    });
    const path = "/api/v1/voice/sessions";
    expect((await app.inject({ method: "POST", url: path })).statusCode).toBe(403);
    const created = await app.inject({
      method: "POST",
      url: path,
      headers: { origin: "https://kosmora.example", "x-kosmora-voice-consent": "explicit" }
    });
    expect(created.statusCode).toBe(200);
    expect(created.json()).toMatchObject({ assistant_configured: false, turns: [] });
  } finally {
    await app.close();
  }
});

it("fences an in-flight turn on close, expiry, privacy change or emergency stop", async () => {
  for (const reason of ["close", "expiry", "privacy", "stop"] as const) {
    const directory = mkdtempSync(join(tmpdir(), "voice-session-"));
    folders.push(directory);
    let resolveTranscript!: (value: string) => void;
    let calls = 0;
    let epoch = 0;
    let stopped = false;
    let now = Date.now();
    const media = new MediaService({
      directory,
      paidEnabled: true,
      ownerBudget: {
        reserve: () => Promise.resolve(),
        reconcile: () => Promise.resolve(),
        uncertain: () => Promise.resolve()
      },
      adapter: {
        generateImage: () => Promise.reject(Error("unexpected")),
        speak: () => Promise.reject(Error("unexpected")),
        transcribe: () => {
          calls++;
          return new Promise<string>((resolve) => {
            resolveTranscript = resolve;
          });
        }
      }
    });
    const sessions = new VoiceSessions(
      media,
      () => epoch,
      () => stopped,
      () => now
    );
    try {
      const { session_id: id } = sessions.create(identity);
      const input = {
        kind: "transcription" as const,
        mime: "audio/wav" as const,
        audio_base64: Buffer.from(pcmWav()).toString("base64")
      };
      const job = sessions.submit(identity, id, "turn", input, true);
      await vi.waitFor(() => expect(calls).toBe(1));
      expect(() => sessions.submit(identity, id, "second", input, true)).toThrow("VOICE_TURN_BUSY");
      expect(() =>
        sessions.submit(identity, id, "turn", { ...input, language: "en" }, true)
      ).toThrow("VOICE_CONFLICT");
      if (reason === "close") expect(sessions.close(identity, id)).toEqual({ closed: true });
      if (reason === "expiry") now += 15 * 60_000;
      if (reason === "privacy") epoch++;
      if (reason === "stop") stopped = true;
      // Expiry and revocation are checked on access, including during handoff.
      expect(() => sessions.get(identity, id)).toThrow();
      expect(media.get(job.job_id, identity.owner_id)?.status).toBe("cancelled");
      resolveTranscript("late untrusted command");
      await vi.waitFor(() =>
        expect(media.get(job.job_id, identity.owner_id)?.status).toBe("cancelled")
      );
      expect(() => sessions.handoff(identity, id, job.job_id)).toThrow();
      expect(calls).toBe(1);
    } finally {
      resolveTranscript?.("cleanup");
      sessions.stop();
      media.stop();
    }
  }
});

it("does not start another turn when the earlier durable job is missing", async () => {
  const directory = mkdtempSync(join(tmpdir(), "voice-session-"));
  folders.push(directory);
  const media = new MediaService({
    directory,
    paidEnabled: true,
    ownerBudget: {
      reserve: () => Promise.resolve(),
      reconcile: () => Promise.resolve(),
      uncertain: () => Promise.resolve()
    },
    adapter: {
      generateImage: () => Promise.reject(Error("unexpected")),
      speak: () => Promise.reject(Error("unexpected")),
      transcribe: () => Promise.resolve("Test")
    }
  });
  const sessions = new VoiceSessions(
    media,
    () => 0,
    () => false
  );
  try {
    const { session_id: id } = sessions.create(identity);
    const input = {
      kind: "transcription" as const,
      mime: "audio/wav" as const,
      audio_base64: Buffer.from(pcmWav()).toString("base64")
    };
    const job = sessions.submit(identity, id, "turn", input, true);
    await vi.waitFor(() => expect(media.get(job.job_id, identity.owner_id)?.status).toBe("done"));
    expect(await media.delete(job.job_id, identity.owner_id)).toBe(true);
    expect(() => sessions.submit(identity, id, "second", input, true)).toThrow(
      "VOICE_JOB_UNAVAILABLE"
    );
    expect(sessions.get(identity, id).turns).toEqual([
      { request_id: "turn", job_id: job.job_id, status: "unavailable" }
    ]);
  } finally {
    sessions.stop();
    media.stop();
  }
});
