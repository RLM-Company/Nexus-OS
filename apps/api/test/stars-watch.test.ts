import type { IdentityContext, StarsOrganizationInput, StarsWatchState } from "@cosmora/contracts";
import { canProposeOrganizationInitiative } from "@cosmora/core";
import {
  NotificationStore,
  openDatabase,
  runMigrations,
  StarsMissionStore,
  StarsOrgStore
} from "@cosmora/db";
import Fastify, { type LightMyRequestResponse } from "fastify";
import { expect, it, onTestFinished, vi } from "vitest";
import { ProjectAutomationPrivacy } from "../src/project-automation-privacy.js";
import { registerStarsMissionRoutes } from "../src/stars-mission-routes.js";
import { collectStarsWatch } from "../src/stars-watch.js";

const config: StarsOrganizationInput = {
  name: "Team",
  autonomy: "A2",
  departments: [{ id: "d", name: "Business", parent_id: null, autonomy: "A2" }],
  participants: [{ id: "agent", name: "Agent", kind: "agent", autonomy: "A2" }],
  assignments: [
    {
      id: "a",
      participant_id: "agent",
      department_id: "d",
      manager_assignment_id: null,
      role: "executor",
      title: "Agent",
      autonomy: "A2"
    }
  ]
};
const at = (time: string) => `2026-12-10T${time}:00.000Z`;
const goal = "Private expense details";

function state(response: LightMyRequestResponse) {
  expect(response.statusCode).toBe(200);
  return response.json<StarsWatchState>();
}

async function fixture() {
  const db = openDatabase(":memory:");
  onTestFinished(() => {
    vi.useRealTimers();
    db.close();
  });
  await runMigrations(db);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(at("10:00")));

  function connect(owner = "alice") {
    const app = Fastify();
    onTestFinished(async () => {
      await app.close();
    });
    const store = new StarsOrgStore(db.sqlite);
    const identity: IdentityContext = {
      owner_id: owner,
      actor_id: owner,
      actor_kind: "owner",
      assurance: "local",
      session_id: "test",
      authenticated_at: at("10:00"),
      expires_at: "2099-12-10T00:00:00.000Z"
    };
    registerStarsMissionRoutes({
      app,
      store: new StarsMissionStore(db.sqlite),
      orgStore: store,
      identityFor: () => identity
    });
    const { team_scope } = store.createOrganization(owner, owner, "watch", config);
    const base = "/api/v1/stars/organizations/" + encodeURIComponent(team_scope);
    const url = base + "/watch";
    const get = () => app.inject(url);
    const put = (cadence: StarsWatchState["cadence"], version: number, orgVersion = 1) =>
      app.inject({
        method: "PUT",
        url,
        payload: { expected_version: version, expected_organization_version: orgVersion, cadence }
      });
    const act = (id: string, action: "dismiss" | "snooze", version: number, orgVersion = 1) =>
      app.inject({
        method: "POST",
        url: url + "/" + encodeURIComponent(id),
        payload: { expected_version: version, expected_organization_version: orgVersion, action }
      });
    const propose = async (time = "11:00") => {
      const due = at(time);
      const created = await app.inject({
        method: "POST",
        url: base + "/initiatives",
        payload: {
          client_request_id: "rule-" + time.replace(":", ""),
          expected_organization_version: 1,
          assignment_id: "a",
          title: "Review expenses",
          goal,
          due_at: due,
          mode: "once"
        }
      });
      expect(created.statusCode).toBe(200);
      vi.setSystemTime(new Date(due));
      expect(store.collectProactiveRules(due, canProposeOrganizationInitiative)).toBe(1);
    };
    const tick = (now = at("11:02")) => {
      vi.setSystemTime(new Date(now));
      return collectStarsWatch(store, now);
    };
    return { identity, store, team_scope, get, put, act, propose, tick };
  }
  return { db, connect, ...connect() };
}

async function deliveredReminder() {
  const client = await fixture();
  const enabled = state(await client.put("normal", 0));
  await client.propose();
  expect(client.tick()).toBe(1);
  const pending = state(await client.get());
  expect(pending.items).toHaveLength(1);
  return { ...client, enabled, pending, id: pending.items[0]!.id };
}

it("defaults to off and requires current watch and organization versions to change cadence", async () => {
  const { get, put, propose, tick } = await fixture();
  const initial = { version: 0, organization_version: 1, cadence: "off", items: [] };
  expect(state(await get())).toMatchObject(initial);
  await propose();
  expect(tick()).toBe(0);
  expect(state(await get())).toMatchObject(initial);
  expect((await put("normal", 0, 2)).statusCode).toBe(409);
  const enabled = state(await put("normal", 0));
  expect(enabled).toMatchObject({ version: 1, cadence: "normal", items: [] });
  expect((await put("quiet", 0)).statusCode).toBe(409);
  expect(state(await get())).toEqual(enabled);
  const disabled = state(await put("off", enabled.version));
  expect(disabled).toMatchObject({ cadence: "off", items: [] });
  expect(disabled.version).toBeGreaterThan(enabled.version);
  expect(tick(at("13:00"))).toBe(0);
  expect(state(await get())).toEqual(disabled);
});

it("hides a delivered reminder immediately when turned off and rejects actions on it", async () => {
  const { get, put, act, pending, id, propose, tick } = await deliveredReminder();
  const disabled = state(await put("off", pending.version));
  expect(disabled).toMatchObject({ cadence: "off", items: [] });
  expect(state(await get())).toEqual(disabled);
  expect((await act(id, "dismiss", disabled.version)).statusCode).toBe(404);
  await propose("12:10");
  expect(tick(at("12:12"))).toBe(0);
  expect(state(await get())).toEqual(disabled);
});

it("drops the previous team's reminders when the owner disables agent initiatives", async () => {
  const { store, team_scope, get, put, act, pending, id, tick } = await deliveredReminder();
  const denied = structuredClone(config);
  denied.participants[0]!.initiative_policy = "disabled";
  const revised = store.replaceOrganization(team_scope, "alice", "alice", 1, denied);
  expect(canProposeOrganizationInitiative(revised, "a")).toBe(false);
  const hidden = state(await get());
  expect(hidden).toMatchObject({ organization_version: 2, cadence: "off", items: [] });
  expect((await put("normal", pending.version)).statusCode).toBe(409);
  expect((await act(id, "dismiss", pending.version)).statusCode).toBe(409);
  expect((await act(id, "dismiss", hidden.version, 2)).statusCode).toBe(404);
  expect(tick(at("12:10"))).toBe(0);
  const reset = state(await get());
  expect(reset).toMatchObject({ organization_version: 2, cadence: "off", items: [] });
  const enabled = state(await put("normal", reset.version, 2));
  expect(enabled).toMatchObject({ organization_version: 2, cadence: "normal", items: [] });
  expect(tick(at("12:12"))).toBe(0);
  expect(state(await get()).items).toEqual([]);
});

it("hides delivered items and pauses new ones until notifications and quiet hours allow both", async () => {
  const { db, get, act, pending, id, propose, tick } = await deliveredReminder();
  const notifications = new NotificationStore(db.sqlite);
  const preferences = notifications.savePreferences("alice", {
    in_app_enabled: false,
    browser_enabled: false,
    quiet_from: "12:30",
    quiet_until: "13:00",
    time_zone: "UTC"
  });
  const muted = state(await get());
  expect(muted).toMatchObject({ cadence: "normal", paused: "notifications", items: [] });
  expect((await act(id, "dismiss", muted.version)).statusCode).toBe(404);
  await propose("12:10");
  expect(tick(at("12:12"))).toBe(0);
  vi.setSystemTime(new Date(at("12:30")));
  notifications.savePreferences("alice", { ...preferences, in_app_enabled: true });
  const quiet = state(await get());
  expect(quiet).toMatchObject({ cadence: "normal", paused: "quiet_hours", items: [] });
  expect((await act(id, "snooze", quiet.version)).statusCode).toBe(404);
  expect(tick(at("12:58"))).toBe(0);
  vi.setSystemTime(new Date(at("13:00")));
  const resumed = state(await get());
  expect(resumed).not.toHaveProperty("paused");
  expect(resumed.items).toEqual(pending.items);
  expect(tick(at("13:00"))).toBe(1);
  const items = state(await get()).items;
  expect(items).toHaveLength(2);
  expect(new Set(items.map((item) => item.id)).size).toBe(2);
  expect(items).toContainEqual(pending.items[0]);
});

it("persists one private reminder and dismisses it without reviewing the rule or creating work", async () => {
  const { db, connect, get, tick, enabled, pending } = await deliveredReminder();
  expect(pending.version).toBeGreaterThan(enabled.version);
  expect(pending.items).toMatchObject([
    { kind: "reminder", participant_id: "agent", assignment_id: "a" }
  ]);
  const item = pending.items[0]!;
  expect(item.id).toBeTruthy();
  expect(item).not.toHaveProperty("goal");
  expect(JSON.stringify(pending)).not.toContain(goal);
  expect(tick()).toBe(0);
  const reopened = connect();
  expect(reopened.tick()).toBe(0);
  expect(state(await reopened.get())).toEqual(pending);
  expect((await reopened.act(item.id, "dismiss", enabled.version)).statusCode).toBe(409);
  expect((await reopened.act(item.id, "dismiss", pending.version, 2)).statusCode).toBe(409);
  expect(state(await reopened.get())).toEqual(pending);
  const dismissed = state(await reopened.act(item.id, "dismiss", pending.version));
  expect(dismissed.items).toEqual([]);
  expect(dismissed.version).toBeGreaterThan(pending.version);
  expect(tick(at("14:00"))).toBe(0);
  expect(state(await get())).toEqual(dismissed);
  expect(reopened.store.listProactiveRules(reopened.team_scope, "alice").items).toMatchObject([
    { status: "pending_review", recorded_count: 1, execution_enabled: false }
  ]);
  expect(db.sqlite.prepare("SELECT id FROM stars_organization_task_plans").all()).toEqual([]);
  expect(db.sqlite.prepare("SELECT id FROM work_dags").all()).toEqual([]);
  expect(db.sqlite.prepare("SELECT id FROM manager_work").all()).toEqual([]);
});

it("rejects foreign owners, delegated actors and writes during an owner work fence", async () => {
  const { db, identity, get, put, act, pending, id, propose, tick } = await deliveredReminder();
  const rows = () => db.sqlite.prepare("SELECT * FROM stars_watch").all();
  const before = rows();
  const denied = async (status: number) => {
    expect((await get()).statusCode).toBe(status);
    expect((await put("off", pending.version)).statusCode).toBe(status);
    expect((await act(id, "dismiss", pending.version)).statusCode).toBe(status);
    expect(rows()).toEqual(before);
  };
  identity.actor_kind = "agent";
  await denied(403);
  identity.actor_kind = "owner";
  identity.actor_id = "bob";
  await denied(403);
  identity.owner_id = "bob";
  await denied(404);
  identity.owner_id = "alice";
  identity.actor_id = "alice";
  expect(state(await get())).toEqual(pending);
  await propose("12:10");
  db.sqlite.prepare("INSERT INTO work_owner_fences(owner_id, fenced) VALUES(?, 1)").run("alice");
  await denied(423);
  expect(tick(at("12:12"))).toBe(0);
  expect(rows()).toEqual(before);
});

it("keeps the normal one-hour gap and daily cap of three even after dismissals", async () => {
  const { get, put, act, propose, tick } = await fixture();
  state(await put("normal", 0));
  const receive = async (time: string) => {
    expect(tick(at(time))).toBe(1);
    const pending = state(await get());
    expect(pending.items).toHaveLength(1);
    expect(state(await act(pending.items[0]!.id, "dismiss", pending.version)).items).toEqual([]);
  };
  await propose();
  await receive("11:02");
  await propose("11:10");
  expect(tick(at("11:55"))).toBe(0);
  await receive("12:05");
  await propose("13:10");
  await receive("13:12");
  await propose("14:20");
  expect(tick(at("16:00"))).toBe(0);
  expect(state(await get()).items).toEqual([]);
});

it("respects quiet hours, snoozes for an hour and limits quiet cadence to one new item per day", async () => {
  const { db, get, put, act, propose, tick } = await fixture();
  new NotificationStore(db.sqlite).savePreferences("alice", {
    in_app_enabled: true,
    browser_enabled: false,
    quiet_from: "10:30",
    quiet_until: "11:30",
    time_zone: "UTC"
  });
  state(await put("quiet", 0));
  await propose();
  expect(tick()).toBe(0);
  expect(state(await get()).items).toEqual([]);
  expect(tick(at("11:32"))).toBe(1);
  const first = state(await get());
  const id = first.items[0]!.id;
  const snoozed = state(await act(id, "snooze", first.version));
  expect(snoozed.items).toEqual([]);
  expect(snoozed.version).toBeGreaterThan(first.version);
  expect(tick(at("12:31"))).toBe(0);
  expect(state(await get()).items).toEqual([]);
  tick(at("12:33"));
  const resumed = state(await get());
  expect(resumed.items).toMatchObject([{ id }]);
  state(await act(id, "dismiss", resumed.version));
  await propose("13:00");
  expect(tick(at("17:00"))).toBe(0);
  expect(state(await get()).items).toEqual([]);
  expect(tick("2026-12-11T12:00:00.000Z")).toBe(1);
  expect(state(await get()).items[0]!.id).not.toBe(id);
});

it("exports and deletes only the fenced owner's watch data", async () => {
  const { db, connect, put, act, pending, id, tick } = await deliveredReminder();
  const bob = connect("bob");
  const other = state(await bob.put("quiet", 0));
  const before = db.sqlite.prepare("SELECT * FROM stars_watch WHERE owner_id=?").all("alice");
  db.sqlite
    .prepare(
      "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES(?,1,'quiescing','fixture',?,?)"
    )
    .run("alice", at("11:03"), at("11:03"));
  expect((await put("off", pending.version)).statusCode).toBe(423);
  expect((await act(id, "dismiss", pending.version)).statusCode).toBe(423);
  expect(tick(at("12:12"))).toBe(0);
  const privacy = new ProjectAutomationPrivacy(db.sqlite);
  const rows = (await privacy.export("alice")).records.stars_watch;
  expect(rows).toEqual(before);
  expect(rows).toMatchObject([{ owner_id: "alice" }]);
  expect(JSON.stringify(rows)).not.toContain(goal);
  db.sqlite
    .prepare("UPDATE kosmora_owner_data_lifecycle SET state='deleting' WHERE owner_id=?")
    .run("alice");
  await privacy.delete("alice", 1);
  expect(db.sqlite.prepare("SELECT owner_id FROM stars_watch").all()).toEqual([
    { owner_id: "bob" }
  ]);
  expect(state(await bob.get())).toEqual(other);
});

it("still delivers reminder 101 after a large backlog was hidden without reviewing the rules", async () => {
  const { team_scope, store, put, tick, get, act } = await fixture();
  state(await put("quiet", 0));
  for (let index = 0; index <= 100; index++) {
    store.createProactiveRule(
      team_scope,
      "alice",
      "alice",
      {
        client_request_id: "many-" + index,
        expected_organization_version: 1,
        assignment_id: "a",
        title: "Review " + index,
        goal,
        mode: "once",
        due_at: new Date(Date.parse(at("11:00")) + index * 1000).toISOString()
      },
      canProposeOrganizationInitiative
    );
  }
  vi.setSystemTime(new Date(at("12:00")));
  const collect = () => store.collectProactiveRules(at("12:00"), canProposeOrganizationInitiative);
  expect(collect() + collect() + collect()).toBe(101);
  for (let index = 0; index <= 100; index++) {
    expect(tick(new Date(Date.parse(at("12:01")) + index * 86400000).toISOString())).toBe(1);
    const item = state(await get());
    expect(item.items.map((i) => i.title)).toEqual(["Review " + index]);
    state(await act(item.items[0]!.id, "dismiss", item.version));
  }
});

it("isolates a failed write from the next owner and retries cleanly after rollback", async () => {
  const { db, store, connect, put, propose, get, tick } = await fixture();
  const bob = connect("bob");
  state(await put("normal", 0));
  state(await bob.put("normal", 0));
  await propose();
  await bob.propose("11:01");
  db.sqlite.exec(
    "CREATE TRIGGER fail_one BEFORE UPDATE ON stars_watch WHEN new.owner_id='alice' BEGIN SELECT RAISE(ABORT,'sensitive'); END"
  );
  const failed = vi.fn();
  expect(collectStarsWatch(store, at("11:02"), failed)).toBe(1);
  expect(failed.mock.calls).toEqual([[]]);
  expect(state(await get()).items).toHaveLength(0);
  expect(state(await bob.get()).items).toHaveLength(1);
  db.sqlite.exec("DROP TRIGGER fail_one");
  expect(tick(at("11:03"))).toBe(1);
  expect(state(await get()).items).toHaveLength(1);
  expect(state(await bob.get()).items).toHaveLength(1);
});
