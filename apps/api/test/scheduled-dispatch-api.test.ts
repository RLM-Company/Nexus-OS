import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  openDatabase,
  runMigrations,
  GeneralChatStore,
  ProjectStore,
  ScheduledDispatchStore,
  StarsMissionStore,
  ManagerWorkStore
} from "@cosmora/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { registerScheduledDispatchRoutes } from "../src/scheduled-dispatch-routes.js";
import { dispatchScheduledStars } from "../src/scheduled-stars-dispatch.js";
import { LOCAL_DEVELOPMENT_IDENTITY } from "../src/identity.js";
import type { IdentityContext } from "@cosmora/contracts";

const cleanups = new Set<() => Promise<void>>();
const files: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const close of cleanups) await close();
  for (const file of files.splice(0)) rmSync(file, { force: true });
});
const fixture = async (owner = "a", withWorks = false, filename = ":memory:") => {
  const db = openDatabase(filename);
  const app = Fastify();
  const close = async (): Promise<void> => {
    cleanups.delete(close);
    await app.close();
    db.close();
  };
  cleanups.add(close);
  await runMigrations(db);
  const chats = new GeneralChatStore(db.sqlite);
  const projects = new ProjectStore(db.sqlite);
  const store = new ScheduledDispatchStore(db.sqlite);
  const stars = new StarsMissionStore(db.sqlite);
  const works = withWorks ? new ManagerWorkStore(db.sqlite, { maxConcurrentWork: 1 }) : undefined;
  const identity: IdentityContext = {
    ...LOCAL_DEVELOPMENT_IDENTITY,
    owner_id: owner,
    actor_id: owner
  };
  registerScheduledDispatchRoutes({
    app,
    store,
    chats,
    projects,
    stars,
    ...(works ? { works } : {}),
    identityFor: () => identity
  });
  return { db, chats, projects, store, works, app, stars, close };
};
const call = (
  app: FastifyInstance,
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown
) =>
  app.inject({
    method,
    url: path,
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    headers: body === undefined ? {} : { "content-type": "application/json" }
  });

describe("scheduled dispatch HTTP scenario", () => {
  it("delayed message: create -> tick -> dispatch into an ordinary chat -> replay is idempotent", async () => {
    const { app, chats } = await fixture();
    const chat = chats.createChat("Обычный чат", "c1", "a");
    chats.cancelRun(chat.run.id, "a");
    const dueAt = new Date(Date.now() - 60_000).toISOString();
    const created = await call(app, "POST", "/api/v1/scheduled-dispatches", {
      client_request_id: "msg-1",
      kind: "message",
      mode: "once",
      due_at: dueAt,
      text: "Напомни про отчёт",
      chat_id: chat.chat.id
    });
    expect(created.statusCode).toBe(201);
    const id = created.json<{ id: string }>().id;

    // Повтор того же запроса возвращает ту же запись.
    const replay = await call(app, "POST", "/api/v1/scheduled-dispatches", {
      client_request_id: "msg-1",
      kind: "message",
      mode: "once",
      due_at: dueAt,
      text: "Напомни про отчёт",
      chat_id: chat.chat.id
    });
    expect(replay.json<{ id: string }>().id).toBe(id);
    // Конфликтующий ключ отклоняется.
    expect(
      (
        await call(app, "POST", "/api/v1/scheduled-dispatches", {
          client_request_id: "msg-1",
          kind: "message",
          mode: "once",
          due_at: new Date(Date.now()).toISOString(),
          text: "Другое",
          chat_id: chat.chat.id
        })
      ).statusCode
    ).toBe(409);

    const tick = await call(app, "POST", "/api/v1/scheduled-dispatches/tick", {});
    expect(tick.json<{ ready: number }>().ready).toBe(1);
    const beforeDispatch = await call(
      app,
      "POST",
      `/api/v1/scheduled-dispatches/${id}/dispatch`,
      {}
    );
    expect(beforeDispatch.statusCode).toBe(200);
    expect(
      chats.listMessages(chat.chat.id, "a").some((m) => m.content === "Напомни про отчёт")
    ).toBe(true);
    // Повтор dispatch не создаёт второе сообщение (client_message_id = scheduled:id).
    expect(
      (await call(app, "POST", `/api/v1/scheduled-dispatches/${id}/dispatch`, {})).statusCode
    ).toBe(409);
    expect(
      chats.listMessages(chat.chat.id, "a").filter((m) => m.content === "Напомни про отчёт")
    ).toHaveLength(1);
  });

  it("keeps each daily occurrence ready until accepted and admits each occurrence once", async () => {
    vi.setSystemTime(new Date("2026-11-19T09:00:00.000Z"));
    const { app, projects, store, works } = await fixture("a", true);
    const project = projects.createProject("Проект", "p1", "a").project.id;
    const dueAt = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const created = await call(app, "POST", "/api/v1/scheduled-dispatches", {
      client_request_id: "task-1",
      kind: "work_task",
      mode: "daily",
      due_at: dueAt,
      text: "Проверить план",
      title: "Ежедневная проверка",
      project_id: project
    });
    expect(created.statusCode).toBe(201);
    const id = created.json<{ id: string }>().id;
    const tick = await call(app, "POST", "/api/v1/scheduled-dispatches/tick", {});
    expect(tick.json()).toMatchObject({ ready: 1, rescheduled: 0 });
    expect(store.get(id, "a")).toMatchObject({ status: "ready", due_at: dueAt });
    const dispatch = () => call(app, "POST", `/api/v1/scheduled-dispatches/${id}/dispatch`, {});
    expect((await dispatch()).statusCode).toBe(200);
    expect((await dispatch()).statusCode).toBe(409);
    expect(store.get(id, "a")).toMatchObject({
      status: "scheduled",
      due_at: "2026-11-20T09:00:00.000Z"
    });

    vi.setSystemTime(new Date("2026-11-20T09:00:00.000Z"));
    await call(app, "POST", "/api/v1/scheduled-dispatches/tick", {});
    expect((await dispatch()).statusCode).toBe(200);
    const tasks = works!.list(project, "a");
    expect(tasks).toHaveLength(2);
    expect(tasks.every((task) => task.status === "paused" && task.model_requests === 0)).toBe(true);
    expect(new Set(tasks.map((task) => task.request.client_request_id)).size).toBe(2);
  });

  it("pass 4: restart and redelivery use separate request ids and never replay a closed occurrence", async () => {
    vi.setSystemTime(new Date("2026-11-21T09:00:00.000Z"));
    const { app, projects, works, store } = await fixture("a", true);
    const project = projects.createProject("Проект", "p4", "a").project.id;
    const make = (clientRequestId: string) =>
      call(app, "POST", "/api/v1/scheduled-dispatches", {
        client_request_id: clientRequestId,
        kind: "work_task",
        mode: "once",
        due_at: new Date(Date.now() - 60_000).toISOString(),
        text: "Ежедневная сверка заказа 00123",
        title: "Сверка",
        project_id: project
      });
    // Оригинальное задание оплачено и закрыто.
    const first = await make("occurrence-1");
    const firstId = first.json<{ id: string }>().id;
    await call(app, "POST", "/api/v1/scheduled-dispatches/tick", {});
    expect(
      (await call(app, "POST", `/api/v1/scheduled-dispatches/${firstId}/dispatch`, {})).statusCode
    ).toBe(200);
    expect(
      (await call(app, "POST", `/api/v1/scheduled-dispatches/${firstId}/dispatch`, {})).statusCode
    ).toBe(409);

    // Рестарт после сбоя — отдельное задание со своим client_request_id.
    const restart = await make("occurrence-1-restart");
    expect(restart.statusCode).toBe(201);
    expect(restart.json<{ id: string }>().id).not.toBe(firstId);
    // Повторная доставка — третье задание; исходное не переоткрывается.
    const redelivery = await make("occurrence-1-redelivery");
    expect(redelivery.statusCode).toBe(201);
    expect(
      new Set([firstId, restart.json<{ id: string }>().id, redelivery.json<{ id: string }>().id])
        .size
    ).toBe(3);
    expect(store.get(firstId, "a")!.status).toBe("dispatched");
    expect(works!.list(project, "a")).toHaveLength(1); // закрытое задание не дублируется
  });

  it("cancel, owner isolation and foreign chat/project are rejected", async () => {
    const { app, projects } = await fixture("a");
    const foreign = await fixture("b");
    const project = projects.createProject("Проект", "p1", "a").project.id;
    const created = await call(app, "POST", "/api/v1/scheduled-dispatches", {
      client_request_id: "task-2",
      kind: "koscode_task",
      mode: "weekdays",
      due_at: new Date(Date.now() + 3_600_000).toISOString(),
      text: "Ревью кода",
      project_id: project
    });
    const id = created.json<{ id: string }>().id;
    expect(
      (await call(foreign.app, "GET", "/api/v1/scheduled-dispatches")).json<{ items: unknown[] }>()
        .items
    ).toHaveLength(0);
    expect(
      (await call(foreign.app, "DELETE", `/api/v1/scheduled-dispatches/${id}`)).statusCode
    ).toBe(404);
    expect(
      (
        await call(app, "POST", "/api/v1/scheduled-dispatches", {
          client_request_id: "bad-chat",
          kind: "message",
          mode: "once",
          due_at: new Date(Date.now() + 3_600_000).toISOString(),
          text: "Привет",
          chat_id: "missing"
        })
      ).statusCode
    ).toBe(404);
    expect((await call(app, "DELETE", `/api/v1/scheduled-dispatches/${id}`)).statusCode).toBe(204);
    expect((await call(app, "DELETE", `/api/v1/scheduled-dispatches/${id}`)).statusCode).toBe(404);
  });

  it("task dispatch creates a dormant Work task, is idempotent and never starts a model", async () => {
    const { app, projects, works } = await fixture("a", true);
    const project = projects.createProject("Проект", "p1", "a").project.id;
    const dueAt = new Date(Date.now() - 60_000).toISOString();
    const created = await call(app, "POST", "/api/v1/scheduled-dispatches", {
      client_request_id: "task-admission-1",
      kind: "work_task",
      mode: "once",
      due_at: dueAt,
      text: "Собрать ежедневный отчёт",
      title: "Отчёт",
      project_id: project
    });
    expect(created.statusCode).toBe(201);
    const id = created.json<{ id: string }>().id;
    await call(app, "POST", "/api/v1/scheduled-dispatches/tick", {});

    // До dispatch задачи ещё нет.
    expect(works!.list(project, "a")).toHaveLength(0);
    const dispatched = await call(app, "POST", `/api/v1/scheduled-dispatches/${id}/dispatch`, {});
    expect(dispatched.statusCode).toBe(200);
    const list = works!.list(project, "a");
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ status: "paused" }); // dormant: модель не запущена
    expect(list[0]!.request.client_request_id).toBe(`scheduled:${id}`);
    expect(list[0]!.request.goal).toContain("Собрать ежедневный отчёт");
    // Повторный dispatch невозможен (запись уже dispatched), вторая задача не создаётся.
    expect(
      (await call(app, "POST", `/api/v1/scheduled-dispatches/${id}/dispatch`, {})).statusCode
    ).toBe(409);
    expect(works!.list(project, "a")).toHaveLength(1);
  });

  it("routes an explicit team dispatch into the same owned Stars draft on replay", async () => {
    const { app, projects, works, stars } = await fixture("a", true);
    const project = projects.createProject("Проект", "p2", "a").project.id;
    const created = await call(app, "POST", "/api/v1/scheduled-dispatches", {
      client_request_id: "team-admission-1",
      kind: "team_task",
      mode: "once",
      due_at: new Date(Date.now() - 60_000).toISOString(),
      text: "Проверить состав команды",
      project_id: project
    });
    expect(created.statusCode).toBe(201);
    const id = created.json<{ id: string }>().id;
    const path = `/api/v1/scheduled-dispatches/${id}/dispatch`;
    const dispatched = await call(app, "POST", path, {});
    expect(dispatched.statusCode).toBe(200);
    const { mission_id: missionId } = dispatched.json<{ mission_id: string }>();
    expect(stars.get(missionId, "a")).toMatchObject({
      team_scope: project,
      goal: "Проверить состав команды",
      stage: "briefing",
      version: 1
    });
    expect(stars.get(missionId, "b")).toBeNull();
    expect((await call(app, "POST", path, {})).json()).toEqual(dispatched.json());
    const schedules = await call(app, "GET", "/api/v1/scheduled-dispatches");
    expect(schedules.json()).toMatchObject({
      items: [{ id, mission_id: missionId, status: "dispatched" }]
    });
    expect(stars.list("a")).toHaveLength(1);
    expect(works!.list(project, "a")).toHaveLength(0);
  });

  it("recovers a recurring Stars receipt after reopening SQLite and skips missed repeats", async () => {
    const filename = join(tmpdir(), `scheduled-stars-${randomUUID()}.sqlite`);
    files.push(filename);
    const base = "/api/v1/scheduled-dispatches";
    const first = await fixture("a", false, filename);
    const request = {
      client_request_id: "stars-daily",
      project_id: first.projects.createProject("Проект", "daily", "a").project.id,
      kind: "team_task",
      mode: "daily",
      text: "Отчёт команды",
      due_at: "2026-11-16T09:00:00.000Z",
      until_at: "2026-11-20T09:00:00.000Z"
    };
    vi.setSystemTime(new Date("2026-11-19T11:00:00.000Z"));
    const created = await call(first.app, "POST", base, request);
    expect(created.statusCode).toBe(201);
    const { id } = created.json<{ id: string }>();
    const path = `${base}/${id}/dispatch`;
    const item = first.store.get(id, "a")!;
    const now = new Date().toISOString();
    const mission = dispatchScheduledStars(first.store, first.stars, item, now);
    expect(mission).toBeTruthy();
    expect(dispatchScheduledStars(first.store, first.stars, item, now)).toBeNull();
    await first.close();

    const { app, store, stars } = await fixture("a", false, filename);
    const replay = await call(app, "POST", base, request);
    expect(replay.statusCode).toBe(201);
    expect(replay.json()).toMatchObject({ id, status: "scheduled", due_at: request.until_at });
    const changed = await call(app, "POST", base, { ...request, due_at: request.until_at });
    expect(changed.statusCode).toBe(409);
    expect((await call(app, "POST", path, {})).statusCode).toBe(409);
    expect(stars.list("a")).toHaveLength(1);
    const receipt = {
      schedule_id: id,
      due_at: request.due_at,
      state: "dispatched",
      mission_id: mission,
      run_id: null,
      run_status: null,
      mail_state: null
    };
    expect((await call(app, "GET", base)).json()).toMatchObject({ occurrences: [receipt] });

    vi.setSystemTime(new Date(request.until_at));
    const last = await call(app, "POST", path, {});
    expect(last.statusCode).toBe(200);
    const lastId = last.json<{ mission_id: string }>().mission_id;
    expect(lastId).not.toBe(mission);
    expect((await call(app, "POST", path, {})).json()).toEqual(last.json());
    expect((await call(app, "GET", base)).json()).toMatchObject({
      items: [{ id, status: "dispatched", mission_id: lastId }],
      occurrences: [{ ...receipt, due_at: request.until_at, mission_id: lastId }, receipt]
    });
    expect(stars.list("a")).toHaveLength(2);
    expect(store.dueEmails()).toEqual([]);
    expect(store.occurrences("b")).toEqual([]);
  });

  it("honours local weekdays across DST and never schedules a draft past the end", async () => {
    const { app, projects, store, stars } = await fixture();
    const base = "/api/v1/scheduled-dispatches";
    // Friday 23:45 in New York is Saturday UTC. Monday follows the autumn clock change.
    const due = "2026-10-31T03:45:12.123Z";
    const monday = "2026-11-03T04:45:12.123Z";
    const created = await call(app, "POST", base, {
      client_request_id: "stars-weekdays",
      project_id: projects.createProject("Проект", "weekdays", "a").project.id,
      kind: "team_task",
      mode: "weekdays",
      text: "Сводка",
      time_zone: "America/New_York",
      due_at: due,
      until_at: "2026-11-03T12:00:00.000Z"
    });
    const { id } = created.json<{ id: string }>();
    const dispatch = () => call(app, "POST", `${base}/${id}/dispatch`, {});
    vi.setSystemTime(new Date(Date.parse(due) - 1));
    expect((await dispatch()).statusCode).toBe(409);
    expect(store.occurrences("a")).toEqual([]);
    vi.setSystemTime(new Date(due));
    expect((await dispatch()).statusCode).toBe(200);
    expect(store.get(id, "a")).toMatchObject({ status: "scheduled", due_at: monday });
    vi.setSystemTime(new Date(monday));
    expect((await dispatch()).statusCode).toBe(200);
    expect(store.get(id, "a")).toMatchObject({ status: "dispatched", due_at: monday });
    expect(stars.list("a")).toHaveLength(2);
  });

  it("records expiry before the first Stars dispatch once, without a draft or chat run", async () => {
    const { app, projects, stars, store } = await fixture();
    const base = "/api/v1/scheduled-dispatches";
    const created = await call(app, "POST", base, {
      client_request_id: "stars-expired",
      project_id: projects.createProject("Проект", "expired", "a").project.id,
      kind: "team_task",
      mode: "daily",
      text: "Сводка",
      due_at: "2026-11-16T09:00:00.000Z",
      until_at: "2026-11-16T12:00:00.000Z"
    });
    const { id } = created.json<{ id: string }>();
    vi.setSystemTime(new Date("2026-11-16T12:00:00.001Z"));
    await call(app, "POST", `${base}/tick`, {});
    const dispatch = () => call(app, "POST", `${base}/${id}/dispatch`, {});
    const expired = await dispatch();
    expect(expired.statusCode).toBe(409);
    expect(expired.json()).toMatchObject({ error: { code: "SCHEDULE_EXPIRED" } });
    expect((await dispatch()).statusCode).toBe(409);
    const history = (await call(app, "GET", base)).json<{ occurrences: unknown[] }>();
    expect(history).toMatchObject({
      items: [{ id, status: "cancelled" }],
      occurrences: [
        { schedule_id: id, state: "failed", error_code: "SCHEDULE_EXPIRED", run_id: null }
      ]
    });
    expect(history.occurrences[0]).not.toHaveProperty("mission_id");
    expect(store.dueTeamTasks(new Date().toISOString())).toEqual([]);
    expect(stars.list("a")).toEqual([]);
  });

  it("rolls back a failed receipt and hides a draft outside its project or owner", async () => {
    const { app, projects, stars, store, db } = await fixture();
    const base = "/api/v1/scheduled-dispatches";
    const project = projects.createProject("Проект", "rollback", "a").project.id;
    const other = projects.createProject("Другой", "other", "a").project.id;
    const created = await call(app, "POST", base, {
      client_request_id: "stars-rollback",
      project_id: project,
      kind: "team_task",
      mode: "once",
      text: "Сводка",
      due_at: new Date(Date.now() - 60_000).toISOString()
    });
    const { id } = created.json<{ id: string }>();
    const dispatch = () => call(app, "POST", `${base}/${id}/dispatch`, {});
    db.sqlite.exec(`CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON scheduled_task_occurrences
      BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END`);
    expect((await dispatch()).statusCode).toBe(500);
    expect(store.get(id, "a")?.status).toBe("scheduled");
    expect(store.occurrences("a")).toEqual([]);
    expect(stars.list("a")).toEqual([]);
    db.sqlite.exec("DROP TRIGGER fail_receipt");
    expect((await dispatch()).statusCode).toBe(200);

    const checkMissing = async () => {
      const history = (await call(app, "GET", base)).json<{
        items: unknown[];
        occurrences: unknown[];
      }>();
      expect(history.items[0]).not.toHaveProperty("mission_id");
      expect(history.occurrences[0]).not.toHaveProperty("mission_id");
      expect((await dispatch()).statusCode).toBe(409);
    };
    const move = db.sqlite.prepare("UPDATE scheduled_dispatches SET project_id=? WHERE id=?");
    move.run(other, id);
    await checkMissing();
    move.run(project, id);
    db.sqlite.exec("UPDATE stars_missions SET owner_id='b' WHERE owner_id='a'");
    await checkMissing();
  });
});
