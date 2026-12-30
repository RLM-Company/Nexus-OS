import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  openDatabase,
  PolicyStore,
  ProjectStore,
  runMigrations,
  EmergencyStopStore
} from "@cosmora/db";
import Fastify from "fastify";
import { expect, it, onTestFinished } from "vitest";
import { CustomCredentialCipher } from "../src/integrations/custom-connector-credentials.js";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import {
  CustomConnectorExecution,
  compareReturnedFields
} from "../src/integrations/custom-connector-execution.js";
import { CustomConnectorGrantStore } from "../src/integrations/custom-connector-grant-store.js";
import { CustomConnectorHandoff } from "../src/integrations/custom-connector-handoff.js";
import { registerCustomConnectorExecutionRoutes } from "../src/integrations/custom-connector-execution-routes.js";
import { CustomConnectorModeStore } from "../src/integrations/custom-connector-mode-store.js";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";
import { providerAccount, parseAccount } from "../src/integrations/custom-connector-account.js";

const gitlab = "https://gitlab.com/api/v4/projects/724";
const github = "https://api.github.com/repos/acme/demo";
const record = {
  id: 19542,
  iid: 42,
  project_id: 724,
  title: "sample",
  labels: ["b", "a"],
  state: "opened",
  assignees: [{ id: 7 }, { id: 4 }]
};
const fields = { title: "sample", labels: "a, b", assignee_ids: [4, 7] };
const origin = "https://app.example.com";
const credential = { kind: "bearer", value: "private-fixture-only" };
const login = "test-account-42";
const text = { type: "string" };
const postBody = {
  required: true,
  content: {
    "application/json": {
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["title"],
        properties: {
          title: text,
          labels: text,
          assignee_ids: { type: "array", items: { type: "integer" } }
        }
      }
    }
  }
};

async function fixture(
  provider: "GitHub" | "GitLab",
  options: { enabled?: boolean; invalid?: boolean; lost?: boolean; partial?: boolean } = {}
) {
  const db = openDatabase(":memory:");
  const server = Fastify();
  onTestFinished(async () => {
    await server.close();
    db.close();
  });
  await runMigrations(db);
  const projects = new ProjectStore(db.sqlite);
  const ownerId = "owner-test";
  const projectId = projects.createEmptyProject("fixture", "Inbox", ownerId, "ACTIVE").id;
  const scope = { ownerId, projectId };
  const connectorId = "sample";
  const baseUrl = provider === "GitHub" ? github : gitlab;
  const param = provider === "GitHub" ? "issue_number" : "issue_iid";
  const source = {
    connectorId,
    baseUrl,
    document: JSON.stringify({
      openapi: "3.0.3",
      security: [{ token: [] }],
      components: { securitySchemes: { token: { type: "http", scheme: "bearer" } } },
      paths: {
        "/issues": { post: { requestBody: postBody } },
        ["/issues/{" + param + "}"]: {
          get: { parameters: [{ in: "path", name: param, required: true, schema: text }] }
        }
      }
    })
  };
  const draft = compileCustomConnectorDraft(source);
  const write = draft.operations.find((o) => o.method === "POST")!.id;
  const read = draft.operations.find((o) => o.method === "GET")!.id;
  const drafts = new CustomConnectorStore(db.sqlite);
  drafts.save(scope, source, 0, draft.draft_sha256);
  const settings = { revision: 1, draft_sha256: draft.draft_sha256, lifetime_seconds: 600 };
  const modes = new CustomConnectorModeStore(db.sqlite, drafts);
  const mode = modes.configure(scope, connectorId, {
    ...settings,
    expected_generation: null,
    mode: "chat",
    operations: [write]
  });
  const grants = new CustomConnectorGrantStore(
    db.sqlite,
    drafts,
    new CustomCredentialCipher(Buffer.alloc(32, 3))
  );
  const policy = new PolicyStore(db.sqlite);
  const now = new Date().toISOString();
  const profile = policy.ensureProfile(projectId, now)!;
  policy.updateProfile({
    projectId,
    baseLevel: "A5",
    overrides: [],
    expectedVersion: profile.version,
    issuedAt: now
  });
  const calls: string[] = [];
  const execution = new CustomConnectorExecution(
    grants,
    policy,
    () => false,
    async (input) => {
      await Promise.resolve();
      input.assertActive();
      calls.push(input.plan.method + " " + input.plan.url);
      if (input.plan.url.endsWith("/user")) {
        expect(input.credential).toEqual(credential);
        expect(input.plan.body).toBeUndefined();
        expect(input.approvedBaseUrl).toBe(new URL(baseUrl).origin);
        if (options.lost) throw Error("transport lost");
        return {
          status: 200,
          body: {
            id: options.invalid ? 0 : 19,
            [provider === "GitHub" ? "login" : "username"]: login,
            email: "secret@example.invalid",
            bio: "private biography"
          }
        };
      }
      if (input.plan.method === "POST") return { status: 201, body: record };
      return { status: 200, body: options.partial ? { ...record, assignees: [] } : record };
    }
  );
  let mfa = true;
  registerCustomConnectorExecutionRoutes(
    server,
    {
      origin,
      projects,
      ownerActive: () => true,
      stop: new EmergencyStopStore(db.sqlite),
      identityFor: () => ({
        actor_kind: "owner",
        actor_id: ownerId,
        owner_id: ownerId,
        session_id: "fixture",
        authenticated_at: now,
        expires_at: "9999-12-31T23:59:59.999Z",
        assurance: mfa ? "multi_factor" : "single_factor"
      })
    },
    grants,
    execution
  );
  const url = "/api/v1/projects/" + projectId + "/integrations/custom/" + connectorId + "/grant";
  const post = async (path: string, payload: Record<string, unknown>) => {
    const r = await server.inject({
      method: "POST",
      url: url + path,
      headers: { origin, "x-kosmora-integration-consent": "explicit" },
      payload
    });
    for (const secret of [
      "sealed_account",
      credential.value,
      "secret@example.invalid",
      "private biography"
    ])
      expect(r.body).not.toContain(secret);
    return r;
  };
  const connect = (check_account: boolean) =>
    post("", { ...settings, credential, operations: [read, write], max_calls: 3, check_account });
  const response = await connect(options.enabled ?? true);
  expect(response.statusCode).toBe(200);
  const generation = response.json<{ grant: { generation: string } }>().grant.generation;
  const check = (name = provider) => post("/account", { revision: 1, generation, provider: name });
  const approve = () => {
    const pending = policy.listConfirmations(projectId, "PENDING");
    expect(pending).toHaveLength(1);
    const item = pending[0]!;
    expect(
      policy.decideConfirmation({
        confirmationId: item.confirmation_id,
        challengeNonce: item.challenge_nonce,
        decision: "approve",
        decidedBy: ownerId,
        approvalMethod: "session",
        decidedAt: new Date().toISOString()
      }).status
    ).toBe("APPROVED");
  };
  const handoff = new CustomConnectorHandoff(modes, execution, () => {
    throw Error();
  });
  const id = randomUUID();
  modes.propose(scope, mode.generation, write, { body: fields }, id);
  const args = [scope, mode.generation, id, generation] as const;
  return {
    sqlite: db.sqlite,
    calls,
    check,
    approve,
    connect,
    profile: () => execution.connection(scope, connectorId),
    noMfa: () => {
      mfa = false;
    },
    stored: () =>
      JSON.stringify(
        policy.getOperation(projectId, "custom-account:" + connectorId + ":" + generation)
      ),
    preview: () => handoff.preview(...args),
    send: (sha: string) => handoff.invoke(...args, sha),
    review: () => handoff.review(scope, mode.generation, id),
    read: () => handoff.previewReadback(...args),
    verify: (sha: string) => handoff.verify(...args, sha, () => {}),
    revoke: () => grants.revoke(scope, connectorId, generation)
  };
}

it.each(["GitHub", "GitLab"] as const)(
  "verifies only the approved %s profile, encrypts the receipt and forgets it on reconnect",
  async (provider) => {
    const f = await fixture(provider);
    expect(f.preview).toThrow("CUSTOM_ACCOUNT_REQUIRED");
    expect((await f.check(provider === "GitHub" ? "GitLab" : "GitHub")).statusCode).toBe(409);
    expect((await f.check()).json()).toMatchObject({ status: "WAITING_CONFIRMATION" });
    expect(f.calls).toEqual([]);
    f.approve();
    expect(f.profile()).toMatchObject({ account_check: { status: "READY" } });
    const who = { provider, id: 19, login };
    expect((await f.check()).json()).toMatchObject({ status: "VERIFIED", account: who });
    expect(f.stored()).not.toContain(login);
    expect(f.stored()).not.toContain("private biography");
    expect(f.stored()).toContain("sealed_account");
    expect(f.preview()).toMatchObject({ account: who });
    expect((await f.check()).json()).toMatchObject({ status: "VERIFIED" });
    expect(f.calls).toEqual([
      provider === "GitHub"
        ? "GET https://api.github.com/user"
        : "GET https://gitlab.com/api/v4/user"
    ]);
    expect((await f.connect(false)).statusCode).toBe(200);
    expect(f.profile()).not.toHaveProperty("account_check");
    expect((await f.check()).statusCode).toBe(409);
  }
);
it("keeps an existing project grant and its remaining calls unchanged on upgrade", async () => {
  const f = await fixture("GitLab", { enabled: false });
  // Use only the in-memory fixture, with a pre-0140 grant and a spent call.
  f.sqlite.exec("ALTER TABLE kosmora_custom_connector_grants DROP COLUMN account_check");
  f.sqlite.exec("UPDATE kosmora_custom_connector_grants SET calls_admitted=1");
  const before = f.sqlite.prepare("SELECT * FROM kosmora_custom_connector_grants").get();
  expect(before).toMatchObject({ calls_admitted: 1, max_calls: 3 });
  f.sqlite.exec(
    readFileSync(
      new URL("../../../packages/db/migrations/0140_connector_account_check.sql", import.meta.url),
      "utf8"
    )
  );
  expect(f.sqlite.prepare("SELECT * FROM kosmora_custom_connector_grants").get()).toEqual({
    ...(before as Record<string, unknown>),
    account_check: 0
  });
  expect(f.profile()).not.toHaveProperty("account_check");
  expect((await f.check()).statusCode).toBe(409);
  expect(f.preview()).not.toHaveProperty("account");
  expect(f.calls).toEqual([]);
});
it("denies profile access on unmodified grants", async () => {
  const f = await fixture("GitHub", { enabled: false });
  expect((await f.check()).statusCode).toBe(409);
  expect(f.calls).toEqual([]);
  expect(f.preview()).not.toHaveProperty("account");
});
it("requires MFA on every check and fences revoked approvals", async () => {
  const f = await fixture("GitLab");
  await f.check();
  f.approve();
  f.noMfa();
  expect((await f.check()).statusCode).toBe(403);
  const revoked = await fixture("GitLab");
  await revoked.check();
  revoked.approve();
  revoked.revoke();
  expect((await revoked.check()).statusCode).toBe(409);
  expect([...f.calls, ...revoked.calls]).toEqual([]);
});
it.each([{ lost: true }, { invalid: true }])(
  "blocks writes and never repeats an unavailable account check %j",
  async (options) => {
    const f = await fixture("GitHub", options);
    await f.check();
    f.approve();
    for (let i = 0; i < 2; i++)
      expect((await f.check()).json()).toMatchObject({ status: "UNAVAILABLE" });
    expect(f.calls).toHaveLength(1);
    expect(f.preview).toThrow("CUSTOM_ACCOUNT_REQUIRED");
  }
);
it.each([false, true])(
  "checks GitLab by project and iid with omitted assignment %s",
  async (partial) => {
    const f = await fixture("GitLab", { partial });
    await f.check();
    f.approve();
    await f.check();
    const plan = f.preview();
    const send = () => f.send(plan.reviewed_plan_sha256);
    expect(await send()).toMatchObject({ status: "WAITING_CONFIRMATION" });
    f.approve();
    expect(await send()).toMatchObject({ gitlab_issue_iid: 42 });
    expect(f.review()).toMatchObject({ decision: { gitlab_issue_iid: 42 } });
    const read = f.read();
    expect(read.plan.url).toBe(gitlab + "/issues/42");
    const check = () => f.verify(read.reviewed_plan_sha256);
    expect(await check()).toMatchObject({ status: "WAITING_CONFIRMATION" });
    f.approve();
    const expected = {
      response_comparison: {
        different: partial ? ["assignee_ids"] : [],
        state: partial ? "partial" : "matching"
      }
    };
    expect(await check()).toMatchObject(expected);
    expect(f.review()).toMatchObject({ readback: expected });
    expect(await send()).toMatchObject({ replayed: true });
    expect(f.calls).toEqual([
      "GET https://gitlab.com/api/v4/user",
      "POST " + gitlab + "/issues",
      "GET " + gitlab + "/issues/42"
    ]);
  }
);
it.each([
  "https://api.github.com.example.org/repos/acme/demo",
  "https://gitlab.com/api/v4/projects/1/other",
  "https://gitlab.com/user",
  "https://github.com/repos/acme/demo"
])("no automatic profile endpoint for %s", (url) => expect(providerAccount(url)).toBeNull());
it.each(["../wrong", "user@private.org", "user\nname", ""])(
  "does not display invalid login %j",
  (value) => expect(parseAccount("GitHub", { id: 12, login: value })).toBeNull()
);
it.each([
  { project_id: 725 },
  { iid: 43 },
  { id: undefined },
  { issue_type: "incident" },
  { source_branch: "feature" }
])("does not count foreign GitLab records %j", (extra) => {
  expect(
    compareReturnedFields(
      JSON.stringify(fields),
      200,
      { ...record, ...extra },
      gitlab + "/issues/42"
    ).state
  ).toBe("unavailable");
});
it("checks GitLab label deltas and state transitions against the saved record", () => {
  const expected = {
    add_labels: "a",
    remove_labels: "c",
    state_event: "reopen",
    assignee_ids: [7, 4]
  };
  const check = (data: unknown) =>
    compareReturnedFields(JSON.stringify(expected), 200, data, gitlab + "/issues/42");
  expect(check(record).state).toBe("matching");
  expect(check({ ...record, labels: ["c"], state: "closed" })).toMatchObject({
    state: "partial",
    different: ["add_labels", "remove_labels", "state_event"]
  });
});
