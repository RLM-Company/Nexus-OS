import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IdentityContext } from "@cosmora/contracts";
import { MeetingStore, openDatabase, runMigrations } from "@cosmora/db";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerMeetingRoutes } from "../src/meeting-routes.js";
import { MediaService, type MediaAdapter } from "../src/media/media-service.js";
import { registerMediaRoutes } from "../src/media/media-routes.js";
import { pcmWav } from "./fixtures/media.js";

const apps: FastifyInstance[] = [];
const dbs: Array<ReturnType<typeof openDatabase>> = [];
const folders: string[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const db of dbs.splice(0)) db.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const identity: IdentityContext = {
  owner_id: "a",
  actor_id: "a",
  actor_kind: "owner",
  assurance: "local",
  session_id: "test",
  authenticated_at: "2026-11-28T00:00:00.000Z"
} as IdentityContext;
const setup = async (persistent = false, media?: MediaService) => {
  let path = ":memory:";
  if (persistent) {
    const folder = mkdtempSync(join(tmpdir(), "meetings-"));
    folders.push(folder);
    path = `file:${join(folder, "state.db")}`;
  }
  const db = openDatabase(path);
  dbs.push(db);
  await runMigrations(db);
  const app = Fastify();
  apps.push(app);
  registerMeetingRoutes({
    app,
    store: new MeetingStore(db.sqlite),
    media,
    identityFor: (request) =>
      request.headers["x-fixture-owner"] === "other"
        ? { ...identity, owner_id: "other", actor_id: "other" }
        : identity
  });
  if (media) registerMediaRoutes(app, media, () => identity);
  return { app, path };
};
const post = (app: FastifyInstance, url: string, body: unknown) =>
  app.inject({
    method: "POST",
    url,
    payload: JSON.stringify(body),
    headers: { "content-type": "application/json" }
  });
const at = "2026-11-28T12:00:00.000Z";

describe("meeting HTTP lifecycle", () => {
  const participants = [
    {
      id: "host",
      role: "host",
      capabilities: ["listen", "write", "transcribe", "speak", "create_task"]
    },
    { id: "agent", role: "agent", capabilities: ["listen", "transcribe"] },
    { id: "tester", role: "human", capabilities: ["listen", "write"] }
  ];
  it("imports only an acknowledged owner recording, preserves provenance, and refuses after revocation", async () => {
    const directory = mkdtempSync(join(tmpdir(), "meeting-media-"));
    folders.push(directory);
    const audio = pcmWav();
    const text = "Согласовано передать смету к пятнице.";
    const adapter: MediaAdapter = {
      generateImage: () => Promise.reject(Error("Not used")),
      speak: () => Promise.reject(Error("Not used")),
      transcribe: () => Promise.resolve(text)
    };
    const noop = () => Promise.resolve();
    const media = new MediaService({
      directory,
      paidEnabled: true,
      adapter,
      ownerBudget: { reserve: noop, reconcile: noop, uncertain: noop }
    });
    try {
      const { app } = await setup(false, media);
      const create = await post(app, "/api/v1/meetings", {
        client_request_id: randomUUID(),
        title: "Тест записи",
        participants
      });
      expect(create.statusCode, create.body).toBe(201);
      const id = create.json<{ id: string }>().id;
      const route = "/api/v1/meetings/" + id;
      const submitted = await app.inject({
        method: "POST",
        url: "/api/v1/media/transcriptions",
        headers: { "x-kosmora-media-consent": "explicit", "idempotency-key": randomUUID() },
        payload: {
          mime: "audio/wav",
          audio_base64: audio.toString("base64"),
          explicit_paid_consent: true
        }
      });
      expect(submitted.statusCode, submitted.body).toBe(202);
      const { id: job } = submitted.json<{ id: string }>();
      await vi.waitFor(() => expect(media.get(job, "a")?.status).toBe("done"));
      const input = { expected_version: 1, job_id: job, confirmed: true };
      expect(
        (await post(app, route + "/transcriptions", { ...input, confirmed: false })).statusCode
      ).toBe(400);
      expect(
        (await post(app, route + "/transcriptions", { ...input, job_id: randomUUID() })).statusCode
      ).toBe(404);
      const foreign = await app.inject({
        method: "POST",
        url: route + "/transcriptions",
        headers: { "x-fixture-owner": "other" },
        payload: input
      });
      expect(foreign.statusCode).toBe(404);
      const saved = await post(app, route + "/transcriptions", input);
      expect(saved.statusCode, saved.body).toBe(200);
      expect(saved.json()).toMatchObject({
        version: 2,
        transcript: [
          {
            participant_id: "agent",
            capability: "transcribe",
            text,
            recording: { job_id: job, sha256: createHash("sha256").update(audio).digest("hex") }
          }
        ]
      });
      expect((await post(app, route + "/transcriptions", input)).json()).toEqual(saved.json());
      const revoke = await post(app, route + "/events", {
        expected_version: 2,
        type: "revoke",
        participant_id: "agent",
        capability: "transcribe"
      });
      expect(revoke.statusCode).toBe(200);
      expect(
        (await post(app, route + "/transcriptions", { ...input, expected_version: 3 })).statusCode
      ).toBe(403);
      expect((await app.inject({ url: route })).json()).toEqual(revoke.json());
    } finally {
      media.stop();
    }
  });

  type State = {
    version: number;
    status: string;
    transcript?: Array<{ participant_id: string }>;
  };
  const runTurns = async (app: FastifyInstance, id: string) => {
    const url = `${base(id)}/events`;
    const send = async (body: Record<string, unknown>) => {
      const response = await post(app, url, body);
      if (response.statusCode !== 200) console.log(body.type, response.body);
      expect(response.statusCode, `${body.type as string}: ${response.body}`).toBe(200);
      return response.json<State>();
    };
    let state = await send({
      type: "transcribe",
      participant_id: "agent",
      text: "Срок — 5 дней",
      at,
      expected_version: 1
    });
    state = await send({
      type: "grant",
      participant_id: "agent",
      capability: "speak",
      expected_version: state.version
    });
    state = await send({
      type: "speak",
      participant_id: "agent",
      text: "Напомню срок",
      at,
      expected_version: state.version
    });
    expect(state.transcript).toHaveLength(2);
    expect(state.status).toBe("active");
    state = await send({
      type: "revoke",
      participant_id: "agent",
      capability: "speak",
      expected_version: state.version
    });
    const refused = await post(app, url, {
      type: "speak",
      participant_id: "agent",
      text: "ещё",
      at,
      expected_version: state.version
    });
    expect(refused.statusCode, `refused: ${refused.body}`).toBe(403);
    state = await send({
      type: "task",
      participant_id: "host",
      text: "Проверить доставку",
      at,
      expected_version: state.version
    });
    state = await send({
      type: "decision",
      text: "Поставщик А выбран",
      at,
      expected_version: state.version
    });
    return state;
  };
  const base = (id: string) => `/api/v1/meetings/${id}`;

  it("runs a bounded local meeting: transcript, granted turn, revocation, task and minutes", async () => {
    const { app } = await setup();
    const created = await post(app, "/api/v1/meetings", {
      client_request_id: "local-recording-1",
      title: "Сверка поставщиков",
      participants
    });
    expect(created.statusCode).toBe(201);
    const id = created.json<{ id: string }>().id;
    const finalState = await runTurns(app, id);
    expect(finalState.status).toBe("active");
    const minutes = await app.inject({ method: "GET", url: `${base(id)}/minutes` });
    expect(minutes.statusCode).toBe(200);
    const body = minutes.json<{
      format: string;
      decisions: unknown[];
      tasks: unknown[];
      digest: string;
    }>();
    expect(body.format).toBe("kosmora.meeting-minutes.v1");
    expect(body.decisions).toHaveLength(1);
    expect(body.tasks).toHaveLength(1);
    expect(body.digest).toMatch(/^[a-f0-9]{64}$/);
    const ended = await post(app, base(id) + "/events", {
      type: "end",
      at,
      expected_version: finalState.version
    });
    expect(ended.json<{ status: string }>().status).toBe("ended");
    const late = await post(app, base(id) + "/events", {
      type: "speak",
      participant_id: "host",
      text: "поздно",
      at,
      expected_version: finalState.version
    });
    expect(late.statusCode, `late: ${late.body}`).toBe(409);
  });

  it("survives a real database restart and keeps owner isolation", async () => {
    const { app, path } = await setup(true);
    const created = await post(app, "/api/v1/meetings", {
      client_request_id: "restart-1",
      title: "Сверка",
      participants
    });
    const id = created.json<{ id: string }>().id;
    await runTurns(app, id);
    // A different owner never sees this meeting.
    const appForeign = Fastify();
    apps.push(appForeign);
    registerMeetingRoutes({
      app: appForeign,
      store: new MeetingStore(dbs[dbs.length - 1]!.sqlite),
      identityFor: () => ({ ...identity, owner_id: "intruder", actor_id: "intruder" })
    });
    const foreign = await appForeign.inject({ method: "GET", url: base(id) });
    expect(foreign.statusCode).toBe(404);
    const folder = path.replace("file:", "");
    dbs[dbs.length - 1]!.close();
    const reopened = openDatabase(`file:${folder}`);
    // Replace the closed handle so afterEach closes the live one exactly once.
    dbs[dbs.length - 1] = reopened;
    const app2 = Fastify();
    apps.push(app2);
    registerMeetingRoutes({
      app: app2,
      store: new MeetingStore(reopened.sqlite),
      identityFor: () => identity
    });
    const minutes = await app2.inject({ method: "GET", url: `${base(id)}/minutes` });
    expect(minutes.statusCode).toBe(200);
    expect(minutes.json<{ tasks: unknown[] }>().tasks).toHaveLength(1);
    const listed = await app2.inject({ method: "GET", url: "/api/v1/meetings" });
    expect(
      listed.json<{ items: Array<{ id: string; version: number }> }>().items[0]!.version
    ).toBeGreaterThan(1);
  });
});
