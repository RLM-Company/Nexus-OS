import { randomUUID } from "node:crypto";
import type { IdentityContext } from "@cosmora/contracts";
import { openDatabase, runMigrations, MeetingStore, StarsMissionStore } from "@cosmora/db";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { registerMeetingRoutes } from "../src/meeting-routes.js";

const apps: FastifyInstance[] = [];
const dbs: Array<ReturnType<typeof openDatabase>> = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const db of dbs.splice(0)) db.close();
});

const owner: IdentityContext = {
  owner_id: "owner-a",
  actor_id: "owner-a",
  actor_kind: "owner",
  session_id: "s",
  assurance: "local",
  authenticated_at: "2026-12-08T00:00:00.000Z"
} as IdentityContext;

const setup = async () => {
  const db = openDatabase(":memory:");
  dbs.push(db);
  await runMigrations(db);
  const app = Fastify();
  apps.push(app);
  registerMeetingRoutes({
    app,
    store: new MeetingStore(db.sqlite),
    stars: new StarsMissionStore(db.sqlite),
    identityFor: (request) =>
      request.headers["x-owner"] === "other"
        ? ({ ...owner, owner_id: "owner-b", actor_id: "owner-b" })
        : owner
  });
  const created = await app.inject({
    method: "POST",
    url: "/api/v1/meetings",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify({
      client_request_id: randomUUID(),
      title: "Совещание команды",
      purpose: "minutes",
      participants: [
        { id: "chief", role: "host", capabilities: ["speak", "write", "create_task"] },
        { id: "researcher", role: "agent", capabilities: ["speak", "write"] },
        { id: "executor", role: "agent", capabilities: ["speak", "create_task"] }
      ]
    })
  });
  expect(created.statusCode).toBe(201);
  return {
    app,
    db,
    stars: new StarsMissionStore(db.sqlite),
    meetingId: created.json<{ id: string }>().id
  };
};

const post = (app: FastifyInstance, url: string, body: unknown, other = false) =>
  app.inject({
    method: "POST",
    url,
    headers: { "content-type": "application/json", ...(other ? { "x-owner": "other" } : {}) },
    payload: JSON.stringify(body)
  });

const get = (app: FastifyInstance, url: string, other = false) =>
  app.inject({ method: "GET", url, headers: other ? { "x-owner": "other" } : {} });

describe("Stars conference HTTP path", () => {
  it("persists a deliberation, records a reasoned change, and creates an idempotent follow-up", async () => {
    const f = await setup();
    const url = `/api/v1/meetings/${f.meetingId}/deliberation`;
    let version = 1;
    const step = async (body: Record<string, unknown>, code = 200) => {
      const response = await post(f.app, url, { expected_version: version, ...body });
      expect(response.statusCode, response.body).toBe(code);
      if (response.statusCode < 400) version += 1;
      return response.json<Record<string, unknown>>();
    };

    await step({ action: "create", topic: "Сменять ли поставщика", moderator_id: "chief" }, 201);
    const claimState = await step({
      action: "claim",
      participant_id: "researcher",
      kind: "argument_for",
      text: "Новый поставщик быстрее"
    });
    const claimId = (claimState.claims as Array<{ id: string }>).at(-1)!.id;
    await step({
      action: "claim",
      participant_id: "executor",
      kind: "fact",
      text: "Совместимость с API не проверена"
    });
    const objectionState = await step({
      action: "object",
      participant_id: "executor",
      target_claim_id: claimId,
      weak_point: "нет пилота",
      proposal: "провести пилот до смены"
    });
    const firstDecision = await step({
      action: "decide",
      moderator_id: "chief",
      text: "Сменить сразу",
      basis: claimId
    });
    const changed = await step({
      action: "decide",
      moderator_id: "chief",
      text: "Сначала пилот",
      basis: `${claimId} ${(objectionState.objections as Array<{ id: string }>).at(-1)!.id}`,
      changed_from: firstDecision.id
    });
    expect(changed.decisions).toHaveLength(2);
    await step({ action: "conclude", moderator_id: "chief" });

    const followUrl = `/api/v1/meetings/${f.meetingId}/deliberation/follow-up`;
    const payload = {
      expected_version: version,
      decision_id: (changed.decisions as Array<{ id: string }>)[1]!.id,
      target_agent: "executor",
      task: "Подготовить пилот",
      mission_id: "mission-1",
      node_id: "node-1"
    };
    const created = await post(f.app, followUrl, payload, false);
    expect(created.statusCode).toBe(201);
    const followUp = created.json<{ idempotency_key: string; target_agent: string }>();
    expect(followUp.idempotency_key).toContain("meeting:");
    expect(followUp.target_agent).toBe("executor");

    // Same decision and task again: no second task, just the same key.
    const replay = await post(f.app, followUrl, { ...payload, expected_version: version + 1 });
    expect(replay.statusCode).toBe(200);
    expect(replay.json<{ idempotency_key: string }>().idempotency_key).toBe(
      followUp.idempotency_key
    );

    // Persisted across reads; not visible to another owner.
    const saved = await get(f.app, url);
    expect(saved.statusCode).toBe(200);
    expect(saved.json<{ decisions: unknown[] }>().decisions).toHaveLength(2);
    expect((await get(f.app, url, true)).statusCode).toBe(404);
    expect(
      (await post(f.app, url, { expected_version: 1, action: "conclude" }, true)).statusCode
    ).toBe(404);
  });

  it("refuses a non-moderator decision and a shallow objection before any task is created", async () => {
    const f = await setup();
    const url = `/api/v1/meetings/${f.meetingId}/deliberation`;
    const created = await post(f.app, url, {
      expected_version: 1,
      action: "create",
      topic: "Проверка",
      moderator_id: "chief"
    });
    expect(created.statusCode).toBe(201);
    const claim = await post(f.app, url, {
      expected_version: 2,
      action: "claim",
      participant_id: "researcher",
      kind: "fact",
      text: "факт"
    });
    const claimId = claim.json<{ claims: Array<{ id: string }> }>().claims.at(-1)!.id;
    expect(
      (
        await post(f.app, url, {
          expected_version: 3,
          action: "decide",
          moderator_id: "researcher",
          text: "не moderator",
          basis: claimId
        })
      ).statusCode
    ).toBe(403);
    expect(
      (
        await post(f.app, url, {
          expected_version: 3,
          action: "object",
          participant_id: "executor",
          target_claim_id: claimId,
          weak_point: "",
          proposal: ""
        })
      ).statusCode
    ).toBe(400);
    // Version stayed at 3: rejected events did not mutate the meeting.
    expect(
      (await get(f.app, `/api/v1/meetings/${f.meetingId}`)).json<{ version: number }>().version
    ).toBe(3);
  });

  it("dispatches a conference follow-up into a real mission node message once", async () => {
    const f = await setup();
    const url = `/api/v1/meetings/${f.meetingId}/deliberation`;
    await post(f.app, url, {
      expected_version: 1,
      action: "create",
      topic: "Пилот",
      moderator_id: "chief"
    });
    const claim = await post(f.app, url, {
      expected_version: 2,
      action: "claim",
      participant_id: "researcher",
      kind: "fact",
      text: "нужна проверка"
    });
    const claimId = claim.json<{ claims: Array<{ id: string }> }>().claims.at(-1)!.id;
    const decision = await post(f.app, url, {
      expected_version: 3,
      action: "decide",
      moderator_id: "chief",
      text: "Провести пилот",
      basis: claimId
    });
    const decisionId = decision.json<{ decisions: Array<{ id: string }> }>().decisions.at(-1)!.id;
    const followUp = await post(f.app, `/api/v1/meetings/${f.meetingId}/deliberation/follow-up`, {
      expected_version: 4,
      decision_id: decisionId,
      target_agent: "executor",
      task: "Подготовить пилот",
      mission_id: "mission-live",
      node_id: "node-1"
    });
    const key = followUp.json<{ idempotency_key: string }>().idempotency_key;
    expect(followUp.statusCode).toBe(201);

    f.stars.save(
      {
        id: "mission-live",
        team_scope: "team",
        version: 1,
        stage: "working",
        goal: "Проверить поставщика",
        agents: [],
        dependencies: {},
        messages: [],
        results: [],
        combined_result: null,
        accepted_by_human: null,
        stop_reason: null,
        conflicts: [],
        resolution: null,
        question: null,
        history: []
      },
      owner.owner_id,
      0
    );

    const dispatchUrl = `/api/v1/meetings/${f.meetingId}/deliberation/dispatch`;
    const payload = { idempotency_key: key, mission_id: "mission-live", node_id: "node-1" };
    const first = await post(f.app, dispatchUrl, payload);
    expect(first.statusCode).toBe(201);
    const messageId = first.json<{ id: string }>().id;
    const replay = await post(f.app, dispatchUrl, payload);
    expect(replay.statusCode).toBe(200);
    expect(replay.json<{ id: string }>().id).toBe(messageId);
    const mission = f.stars.get("mission-live", owner.owner_id)!;
    expect((mission.node_messages as unknown[]).length).toBe(1);
    expect((await post(f.app, dispatchUrl, payload, true)).statusCode).toBe(404);
  });
});
