import type {
  IdentityContext,
  OrganizationMeeting,
  OrganizationMeetingInput,
  OrganizationMeetingEvent,
  OrganizationMeetingPage,
  StarsOrganizationInput
} from "@cosmora/contracts";
import { openDatabase, runMigrations, StarsOrgStore } from "@cosmora/db";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerStarsMissionRoutes } from "../src/stars-mission-routes.js";
import { ProjectAutomationPrivacy } from "../src/project-automation-privacy.js";

const config: StarsOrganizationInput = {
  name: "Team",
  autonomy: "A2",
  departments: [{ id: "d", name: "Development", parent_id: null, autonomy: "A2" }],
  participants: [
    { id: "p", name: "Chief", kind: "agent", autonomy: "A2" },
    { id: "worker", name: "Worker", kind: "agent", autonomy: "A2" }
  ],
  assignments: [
    {
      id: "a",
      participant_id: "p",
      department_id: "d",
      manager_assignment_id: null,
      role: "chief",
      title: "Chief",
      autonomy: "A2"
    },
    {
      id: "b",
      participant_id: "worker",
      department_id: "d",
      manager_assignment_id: "a",
      role: "executor",
      title: "Worker",
      autonomy: "A2"
    }
  ]
};
it("records owner-moderated deliberations with grounded decisions, scope and replay protection", async () => {
  const db = openDatabase(":memory:");
  const app = Fastify();
  try {
    await runMigrations(db);
    const store = new StarsOrgStore(db.sqlite);
    let identity = {
      owner_id: "alice",
      actor_id: "alice",
      actor_kind: "owner",
      assurance: "local",
      session_id: "test",
      authenticated_at: "2026-12-09T00:00:00.000Z",
      expires_at: "2099-12-09T00:00:00.000Z"
    } as IdentityContext;
    registerStarsMissionRoutes({
      app,
      store: { get: () => null, list: () => [], save: (value: unknown) => value } as never,
      orgStore: store,
      identityFor: () => identity
    });
    const org = store.createOrganization("alice", "alice", "meetings", config);
    const other = store.createOrganization("alice", "alice", "other", config);
    const url = (scope: string) =>
      "/api/v1/stars/organizations/" + encodeURIComponent(scope) + "/meetings";
    const base = url(org.team_scope);
    const input: OrganizationMeetingInput = {
      client_request_id: "meeting",
      expected_version: 1,
      title: "Release",
      agenda: ["Discuss options"],
      assignment_ids: ["a", "b"],
      report_to_assignment_id: "a"
    };
    const create = (body: OrganizationMeetingInput) =>
      app.inject({ method: "POST", url: base, payload: body });
    expect((await create({ ...input, report_to_assignment_id: "b" })).statusCode).toBe(422);
    expect((await create({ ...input, assignment_ids: ["foreign"] })).statusCode).toBe(422);
    const created = await create(input);
    expect(created.statusCode).toBe(200);
    const meeting = created.json<OrganizationMeeting>();
    expect(meeting.protocol.participants.filter((p) => p.role === "observer")).toHaveLength(2);
    expect(meeting.execution_enabled).toBe(false);
    expect(meeting.report_status).toBe("not_delivered");
    expect((await create(input)).json<OrganizationMeeting>()).toEqual(meeting);
    const events = base + "/" + meeting.id + "/events";
    const post = (body: OrganizationMeetingEvent, destination = events) =>
      app.inject({ method: "POST", url: destination, payload: body });
    const first = {
      client_request_id: "claim",
      expected_meeting_version: 1,
      expected_organization_version: 1,
      action: "claim",
      kind: "hypothesis",
      text: "Option A"
    } as const;
    expect(
      (
        await app.inject({
          method: "POST",
          url: events,
          payload: { ...first, participant_id: "b" }
        })
      ).statusCode
    ).toBe(400);
    expect(
      (await post(first, url(other.team_scope) + "/" + meeting.id + "/events")).statusCode
    ).toBe(404);
    const claimResponse = await post(first);
    expect(claimResponse.statusCode).toBe(200);
    const claimed = claimResponse.json<OrganizationMeeting>();
    expect(claimed.audit[0]?.actor_id).toBe("alice");
    expect(claimed.protocol.claims[0]?.participant_id).toBe("owner-moderator");
    expect((await post(first)).json<OrganizationMeeting>()).toEqual(claimed);
    expect((await post({ ...first, text: "Different" })).statusCode).toBe(409);
    const common = {
      client_request_id: "object",
      expected_meeting_version: 2,
      expected_organization_version: 1
    };
    const objection = await post({
      ...common,
      action: "object",
      target_claim_id: claimed.protocol.claims[0]!.id,
      weak_point: "Time",
      proposal: "Option B"
    });
    expect(objection.statusCode).toBe(200);
    const debated = objection.json<OrganizationMeeting>();
    const decision: OrganizationMeetingEvent = {
      ...common,
      client_request_id: "decision",
      expected_meeting_version: 3,
      action: "decide",
      text: "Choose B",
      basis: ["unknown"]
    };
    expect((await post(decision)).statusCode).toBe(422);
    const decided = await post({ ...decision, basis: [debated.protocol.objections[0]!.id] });
    expect(decided.statusCode).toBe(200);
    expect(decided.json<OrganizationMeeting>().protocol.decisions).toHaveLength(1);
    const end = await post({
      ...common,
      client_request_id: "end",
      expected_meeting_version: 4,
      action: "conclude"
    });
    expect(end.statusCode).toBe(200);
    expect(end.json<OrganizationMeeting>().protocol.status).toBe("concluded");
    expect(
      (await post({ ...first, client_request_id: "late", expected_meeting_version: 5 })).statusCode
    ).toBe(422);
    expect((await app.inject(base)).json<OrganizationMeetingPage>().items).toHaveLength(1);
    expect((await app.inject(url(other.team_scope))).json<OrganizationMeetingPage>().items).toEqual(
      []
    );
    const second = (
      await create({ ...input, client_request_id: "two" })
    ).json<OrganizationMeeting>();
    store.replaceOrganization(org.team_scope, "alice", "alice", 1, { ...config, name: "New" });
    expect(
      (
        await post(
          { ...first, expected_organization_version: 2 },
          base + "/" + second.id + "/events"
        )
      ).statusCode
    ).toBe(409);
    identity = { ...identity, actor_id: "worker" };
    expect((await app.inject(base)).statusCode).toBe(403);
    identity = { ...identity, owner_id: "bob", actor_id: "bob" };
    expect((await app.inject(base)).statusCode).toBe(404);
    identity = { ...identity, owner_id: "alice", actor_id: "alice" };
    const at = new Date().toISOString();
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES(?,1,'quiescing','fixture',?,?)"
      )
      .run("alice", at, at);
    expect((await app.inject(base)).statusCode).toBe(423);
    const privacy = new ProjectAutomationPrivacy(db.sqlite);
    expect((await privacy.export("alice")).records.stars_organization_meetings).toHaveLength(2);
    db.sqlite
      .prepare("UPDATE kosmora_owner_data_lifecycle SET state='deleting' WHERE owner_id=?")
      .run("alice");
    await privacy.delete("alice", 1);
    expect(db.sqlite.prepare("SELECT id FROM stars_organization_meetings").all()).toEqual([]);
    expect(db.sqlite.prepare("SELECT id FROM meetings").all()).toEqual([]);
  } finally {
    await app.close();
    db.close();
  }
});
