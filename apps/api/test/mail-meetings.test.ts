import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, afterEach } from "vitest";
import {
  openDatabase,
  ProjectStore,
  PolicyStore,
  runMigrations,
  EmergencyStopStore
} from "@cosmora/db";
import { loadServerConfig } from "@cosmora/config";
import { buildApp } from "../src/app.js";
import { ServiceAccounts } from "../src/integrations/oauth-runtime.js";
import { ServiceAccountStore, ServiceGrantCipher } from "../src/integrations/oauth-store.js";
import { serviceAccountsPrivacy } from "../src/integrations/oauth-privacy.js";
import { MailMeetings } from "../src/integrations/mail-meetings.js";
import { integrationArgumentHash } from "../src/integration-request-key.js";
import {
  digest,
  instant,
  local,
  recipients,
  findSlot,
  readLetter
} from "../src/integrations/mail-agenda.js";
const origin = "https://kosmora.example";
const ownerId = "local-owner";
const body = "Прошу согласовать закрытый бюджет и сроки.";
const date = new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10);
const form = {
  message: "m1",
  wall: date + "T10:00",
  zone: "Europe/Moscow",
  guestZone: "Asia/Tokyo",
  minutes: 30,
  title: "",
  reply: "Обсудим план",
  guests: ""
};
type Preview = {
  id: string;
  file: string;
  version: string;
  sha256: string;
  guests: string[];
  start: number;
  status: string;
  task: { state: string } | null;
};
const start = instant(form.wall, form.zone);
const block = (a: number, b: number) => ({
  start: { dateTime: new Date(a).toISOString() },
  end: { dateTime: new Date(b).toISOString() }
});
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function setup(file = ":memory:", previous?: string) {
  const db = openDatabase(file);
  await runMigrations(db);
  const projectStore = new ProjectStore(db.sqlite),
    policyStore = new PolicyStore(db.sqlite),
    stop = new EmergencyStopStore(db.sqlite);
  const projectId = previous ?? projectStore.createProject("Work", randomUUID()).project.id;
  const scope = { ownerId, projectId };
  const store = new ServiceAccountStore(
    db.sqlite,
    new ServiceGrantCipher(new Uint8Array(32).fill(7))
  );
  const gmail = { ...scope, service: "gmail" as const };
  const calendar = { ...scope, service: "google-calendar" as const };
  if (!previous) {
    policyStore.updateProfile({
      projectId,
      expectedVersion: policyStore.ensureProfile(projectId)!.version,
      baseLevel: "A5",
      overrides: [],
      issuedAt: new Date().toISOString()
    });
    for (const s of [gmail, calendar])
      store.connect(store.begin(s), {
        accessToken: "fixture-credential",
        expiresAt: null,
        scope: [
          s.service === "gmail"
            ? "https://www.googleapis.com/auth/gmail.readonly"
            : "https://www.googleapis.com/auth/calendar.events.owned"
        ]
      });
  }
  const state = {
    writes: 0,
    reads: 0,
    mode: "ok",
    busy: false,
    text: body,
    posted: {} as Record<string, unknown>
  };
  const accounts = new ServiceAccounts(store, [], origin, (url, init) => {
    if (!(url instanceof URL) || init?.redirect !== "error") throw Error("unexpected transport");
    state.reads++;
    if (url.hostname === "gmail.googleapis.com") {
      if (!url.pathname.endsWith("/m1"))
        return Promise.resolve(Response.json({ messages: [{ id: "m1" }] }));
      return Promise.resolve(
        Response.json({
          id: "m1",
          payload: {
            mimeType: "text/plain",
            headers: [
              { name: "Subject", value: "Запуск" },
              { name: "From", value: "Демо <demo@example.com>" }
            ],
            body: { data: Buffer.from(state.text).toString("base64url") }
          }
        })
      );
    }
    if (url.hostname !== "www.googleapis.com") throw Error("invalid host");
    if (init.method === "POST") {
      state.writes++;
      if (typeof init.body !== "string" || url.searchParams.get("sendUpdates") !== "all")
        throw Error();
      state.posted = JSON.parse(init.body) as Record<string, unknown>;
      if (state.mode === "lost") return Promise.reject(Error("lost"));
      if (state.mode === "refused") return Promise.resolve(Response.json({}, { status: 403 }));
      return Promise.resolve(Response.json(state.posted));
    }
    if (url.pathname.endsWith("/events"))
      return Promise.resolve(
        Response.json({ items: [block(start, start + (state.busy ? 90 : 30) * 60000)] })
      );
    if (!url.pathname.endsWith("/" + String(state.posted.id))) throw Error();
    if (state.mode === "offline") return Promise.reject(Error("calendar disconnected"));
    return Promise.resolve(
      Response.json({
        ...state.posted,
        status: "confirmed",
        ...(state.mode === "changed" ? { attendees: [] } : {})
      })
    );
  });
  const app = buildApp({
    config: loadServerConfig({ NODE_ENV: "test", WEB_ORIGIN: origin }),
    database: db,
    projectStore,
    policyStore,
    emergencyStopStore: stop,
    serviceAccounts: accounts
  });
  const path = "/api/v1/projects/" + projectId + "/integrations/meetings";
  const post = (route: string, payload: object, from = origin) =>
    app.inject({ method: "POST", url: path + route, headers: { origin: from }, payload });
  const preview = async () => {
    const r = await post("/preview", form);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<Preview>();
  };
  const submit = (p: Preview) =>
    post("/" + p.id + "/confirm", { confirm: true, sha256: p.sha256, version: p.version });
  let closed = false;
  const close = async () => {
    if (!closed) {
      await app.close();
      db.close();
      closed = true;
    }
  };
  cleanups.push(close);
  return {
    scope,
    accounts,
    policyStore,
    app,
    path,
    db,
    stop,
    close,
    post,
    submit,
    preview,
    state,
    calendar,
    gmail
  };
}
it("distinguishes HTML alternatives from extra sections and enforces the end of day", () => {
  const part = (mimeType: string, text: string) => ({
    mimeType,
    body: { data: Buffer.from(text).toString("base64url") }
  });
  const read = (mimeType: string) =>
    readLetter(
      {
        data: {
          id: "m1",
          payload: {
            mimeType,
            parts: [part("text/plain", "Что обсудим?"), part("text/html", "<b>Срок завтра</b>")]
          }
        }
      },
      "m1"
    );
  expect(read("multipart/alternative").memo).toContain("Что обсудим?");
  expect(() => read("multipart/mixed")).toThrow("SERVICE_MAIL_INCOMPLETE");
  expect(() =>
    findSlot({ data: { items: [] } }, instant(date + "T23:45", "UTC"), "UTC", 30)
  ).toThrow("SERVICE_CALENDAR_BUSY");
});
it("handles daylight saving gaps, overlaps, all-day events, transparency and incomplete pages", () => {
  for (const t of ["2026-03-29T02:30", "2026-10-25T02:30"])
    expect(() => instant(t, "Europe/Berlin")).toThrow("SERVICE_INVALID_TIME");
  expect(() => instant(form.wall, "Bad/Zone")).toThrow("SERVICE_INVALID_ZONE");
  expect(() => findSlot({ data: { items: [], nextPageToken: "next" } }, start, "UTC", 30)).toThrow(
    "SERVICE_CALENDAR_INCOMPLETE"
  );
  expect(() =>
    findSlot(
      {
        data: {
          timeZone: "Europe/Moscow",
          items: [
            {
              start: { date },
              end: { date: new Date(start + 86400000).toISOString().slice(0, 10) }
            }
          ]
        }
      },
      start,
      "UTC",
      30
    )
  ).toThrow("SERVICE_CALENDAR_BUSY");
  expect(
    findSlot(
      { data: { items: [{ ...block(start, start + 3600000), transparency: "transparent" }] } },
      start,
      "UTC",
      30
    ).start
  ).toBe(start);
});
it.each(["a@x.org,A@x.org", "a@x.org\nBcc: b@y.com", "not@mail", "one@example.com,"])(
  "rejects ambiguous guests %s",
  (v) => expect(() => recipients(v)).toThrow()
);
it("verifies private file, two time zones, changed guest, one external invite and restart-safe device reminder", async () => {
  const root = mkdtempSync(join(tmpdir(), "b3-"));
  cleanups.push(() => {
    rmSync(root, { recursive: true, force: true });
    return Promise.resolve();
  });
  const file = join(root, "state.db");
  const f = await setup(file);
  expect((await f.post("/search", { query: "subject:test" })).json()).toEqual(["m1"]);
  const a = await f.preview();
  expect(a.file).toContain(body);
  expect(a.sha256).toBe(digest(a.file));
  expect(local(a.start, form.guestZone)).toBe(date + "T16:30");
  expect(a.guests).toEqual(["demo@example.com"]);
  const other = await f.post("/preview", {
    ...form,
    previous: a.version,
    guests: "partner@example.com"
  });
  expect(other.statusCode, other.body).toBe(200);
  const b = other.json<Preview>();
  expect((await f.submit(a)).statusCode).toBe(409);
  expect(
    (await f.post("/" + b.id + "/confirm", { confirm: true, version: b.version, sha256: a.sha256 }))
      .statusCode
  ).toBe(409);
  expect(f.state.writes).toBe(0);
  const [first, second] = await Promise.all([f.submit(b), f.submit(b)]);
  expect([first.statusCode, second.statusCode].sort()).toEqual([200, 409]);
  expect(f.state.writes).toBe(1);
  expect(f.state.posted.attendees).toEqual([{ email: "partner@example.com" }]);
  expect(JSON.stringify(f.state.posted)).not.toContain(body);
  expect((await f.app.inject({ url: f.path + "/" + b.id })).json()).toMatchObject({
    status: "verified"
  });
  const device = randomUUID(),
    key = { version: b.version, device, sha256: b.sha256 };
  const task = await f.post("/" + b.id + "/schedule", key);
  expect(task.statusCode, task.body).toBe(200);
  expect(task.json<Preview>().task?.state).toBe("scheduled");
  expect((await f.post("/" + b.id + "/schedule", key)).statusCode).toBe(200);
  expect(f.db.sqlite.prepare("SELECT count(*) n FROM scheduled_dispatches").get()?.n).toBe(1);
  expect(
    JSON.stringify(f.db.sqlite.prepare("SELECT * FROM kosmora_work_mail_meetings").all())
  ).not.toContain("partner@example.com");
  await f.close();
  const g = await setup(file, f.scope.projectId);
  const later = new MailMeetings(
    g.accounts,
    () => Promise.reject(Error("no network")),
    () => b.start - 600000
  );
  expect(later.view(g.scope, b.id)).toMatchObject({
    status: "verified",
    task: { state: "waiting_device" },
    sha256: b.sha256
  });
  await expect(
    later.device(g.scope, b.id, b.version, randomUUID(), "opened", b.sha256)
  ).rejects.toThrow("SERVICE_OTHER_DEVICE");
  expect(
    (await later.device(g.scope, b.id, b.version, device, "opened", b.sha256)).task?.state
  ).toBe("opened");
  expect(g.state.writes).toBe(0);
});
it.each(["changed", "offline"])(
  "blocks a new reminder if the calendar is %s after verification",
  async (mode) => {
    const f = await setup();
    const p = await f.preview();
    const ref = { version: p.version, sha256: p.sha256 };
    expect((await f.post("/" + p.id + "/confirm", ref)).statusCode).toBe(400);
    expect(f.state.writes).toBe(0);
    expect((await f.submit(p)).json()).toMatchObject({ status: "verified" });
    f.state.mode = mode;
    const response = await f.post("/" + p.id + "/schedule", { ...ref, device: randomUUID() });
    expect(response.json()).toMatchObject({ status: "uncertain", task: null });
    expect(f.db.sqlite.prepare("SELECT count(*) n FROM scheduled_dispatches").get()?.n).toBe(0);
    expect(f.state.writes).toBe(1);
  }
);
it.each(["lost", "changed"])("recovers %s by readback only", async (mode) => {
  const f = await setup();
  const p = await f.preview();
  f.state.mode = mode;
  const result = await f.submit(p);
  expect(result.json(), result.body).toMatchObject({ status: "uncertain" });
  expect((await f.submit(p)).statusCode).toBe(409);
  f.state.mode = "ok";
  expect((await f.post("/" + p.id + "/reconcile", { version: p.version })).json()).toMatchObject({
    status: "verified"
  });
  expect(f.state.writes).toBe(1);
});
it("denies origin, stale mail, conflict, cancel, revocation and stop before dispatch", async () => {
  const f = await setup();
  expect((await f.post("/preview", form, "https://wrong.example")).statusCode).toBe(403);
  const p = await f.preview();
  f.state.text = "другая версия";
  expect((await f.submit(p)).statusCode).toBe(409);
  f.state.text = body;
  f.state.busy = true;
  expect((await f.submit(p)).json()).toMatchObject({ error: { code: "SERVICE_CALENDAR_BUSY" } });
  expect((await f.post("/" + p.id + "/cancel", { version: p.version })).json()).toMatchObject({
    status: "cancelled"
  });
  expect((await f.submit(p)).statusCode).toBe(409);
  const next = await f.preview();
  f.accounts.disconnect(f.calendar);
  expect((await f.submit(next)).statusCode).not.toBe(200);
  f.stop.activateProject(f.scope.projectId, "test", ownerId, ownerId);
  expect((await f.post("/preview", form)).statusCode).toBe(409);
  expect(f.state.writes).toBe(0);
});
it("lets owners discard a detached draft after upgrading a read-only calendar without showing it", async () => {
  const f = await setup();
  const connect = (scope: string) =>
    f.accounts.store.connect(f.accounts.store.begin(f.calendar), {
      accessToken: "fixture-credential",
      expiresAt: null,
      scope: ["https://www.googleapis.com/auth/" + scope]
    });
  connect("calendar.readonly");
  const p = await f.preview();
  expect(p).toMatchObject({ can_invite: false });
  expect((await f.submit(p)).json()).toMatchObject({
    error: { code: "SERVICE_WRITE_SCOPE_REQUIRED" }
  });
  connect("calendar.events.owned");
  const list = await f.app.inject({ url: f.path });
  expect(list.json()).toMatchObject({ items: [{ id: p.id, detached: true }] });
  expect(list.body).not.toContain(body);
  expect((await f.app.inject({ url: f.path + "/" + p.id })).statusCode).toBe(409);
  expect((await f.post("/" + p.id + "/cancel", { version: p.version })).statusCode).toBe(200);
  expect(await f.preview()).toMatchObject({ can_invite: true, detached: false });
  expect(f.state.writes).toBe(0);
});
it("resumes both read approvals once, keeps receipts private and never replays them at dispatch", async () => {
  const f = await setup();
  const projectId = f.scope.projectId;
  const overrides = (
    [
      ["gmail", "read", { id: "m1" }],
      [
        "google-calendar",
        "list",
        {
          time_min: new Date(start).toISOString(),
          time_max: new Date(start + 480 * 60000).toISOString()
        }
      ]
    ] as const
  ).map(([service, operation, argumentsForRead]) => ({
    override_id: randomUUID(),
    capability_id: "integration.private.use" as const,
    mode: "CONFIRM" as const,
    object_ids: [
      projectId,
      "service:" + service,
      "revision:" + f.accounts.store.context({ ...f.scope, service }).connectionId,
      "arguments:" + integrationArgumentHash(argumentsForRead)
    ],
    purpose: "Read connected " + service + " " + operation,
    valid_until: null,
    remaining_uses: null
  }));
  f.policyStore.updateProfile({
    projectId,
    expectedVersion: f.policyStore.ensureProfile(projectId)!.version,
    baseLevel: "A5",
    overrides,
    issuedAt: new Date().toISOString()
  });
  const waiting = async () => {
    expect((await f.post("/preview", form)).json()).toMatchObject({
      error: { code: "SERVICE_READ_WAITING" }
    });
    expect(f.state.reads).toBe(0);
  };
  await waiting();
  const pending = f.policyStore.listConfirmations(projectId, "PENDING");
  expect(pending).toHaveLength(2);
  const approve = (index: number) => {
    const item = pending[index]!;
    expect(
      f.policyStore.decideConfirmation({
        confirmationId: item.confirmation_id,
        challengeNonce: item.challenge_nonce,
        decision: "approve",
        decidedBy: ownerId,
        approvalMethod: "step_up"
      }).status
    ).toBe("APPROVED");
  };
  approve(0);
  await waiting();
  expect(f.policyStore.listConfirmations(projectId, "PENDING")).toHaveLength(1);
  approve(1);
  const p = await f.preview();
  expect(f.state.reads).toBe(2);
  const receipts = f.db.sqlite
    .prepare("SELECT result_json FROM policy_operations WHERE status='SUCCEEDED'")
    .all();
  expect(receipts).toHaveLength(2);
  for (const receipt of receipts)
    expect(JSON.parse(String(receipt.result_json))).toEqual({ private_read: true });
  expect((await f.submit(p)).json()).toMatchObject({ error: { code: "SERVICE_READ_WAITING" } });
  expect(f.state.writes).toBe(0);
});
it("allows only scoped project reads and does not downgrade a denial", async () => {
  const f = await setup();
  const projectId = f.scope.projectId;
  for (const baseLevel of ["A2", "A0"] as const) {
    f.policyStore.updateProfile({
      projectId,
      expectedVersion: f.policyStore.ensureProfile(projectId)!.version,
      baseLevel,
      overrides: [],
      issuedAt: new Date().toISOString()
    });
    const result = await f.post("/search", { query: "launch" });
    if (baseLevel === "A2") expect(result.json()).toEqual(["m1"]);
    else expect(result.json()).toMatchObject({ error: { code: "SERVICE_READ_NOT_APPROVED" } });
    expect(f.state.reads).toBe(1);
  }
});
it("blocks a previously reviewed invitation after project permissions drop, even with OAuth write", async () => {
  const f = await setup();
  const p = await f.preview();
  expect(p).toMatchObject({ can_invite: true, policy_allows_invite: true });
  const projectId = f.scope.projectId;
  f.policyStore.updateProfile({
    projectId,
    expectedVersion: f.policyStore.ensureProfile(projectId)!.version,
    baseLevel: "A1",
    overrides: [],
    issuedAt: new Date().toISOString()
  });
  expect((await f.app.inject({ url: f.path + "/" + p.id })).json()).toMatchObject({
    can_invite: true,
    policy_allows_invite: false
  });
  expect((await f.submit(p)).json()).toMatchObject({ error: { code: "SERVICE_INVITE_FORBIDDEN" } });
  expect(f.state.writes).toBe(0);
});
it("expires the review before a dispatch without contacting Google", async () => {
  const f = await setup();
  const p = await f.preview();
  const before = f.state.reads;
  const later = new MailMeetings(
    f.accounts,
    () => Promise.reject(Error("unexpected read")),
    () => Date.now() + 900001
  );
  await expect(later.confirm(f.scope, p.id, p.version, p.sha256)).rejects.toThrow(
    "SERVICE_PREVIEW_STALE"
  );
  expect(f.state.reads).toBe(before);
  expect(f.state.writes).toBe(0);
});
it("does not claim success after provider refusal and removes private data on account deletion", async () => {
  const f = await setup();
  const p = await f.preview();
  f.state.mode = "refused";
  expect((await f.submit(p)).json()).toMatchObject({ error: { code: "SERVICE_PROVIDER_REFUSED" } });
  const privacy = serviceAccountsPrivacy(f.accounts);
  const exported = JSON.stringify(await privacy.export(ownerId));
  expect(exported).toContain(body);
  expect(exported).not.toContain("fixture-credential");
  f.db.sqlite
    .prepare(
      "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES (?,1,'deleting','fixture',datetime('now'),datetime('now'))"
    )
    .run(ownerId);
  await privacy.delete(ownerId, 1);
  expect(f.db.sqlite.prepare("SELECT count(*) n FROM kosmora_work_mail_meetings").get()?.n).toBe(0);
});
