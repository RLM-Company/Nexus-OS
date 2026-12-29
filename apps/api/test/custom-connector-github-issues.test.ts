import { randomUUID } from "node:crypto";
import { PolicyStore, ProjectStore } from "@cosmora/db";
import { connectorDatabase } from "./fixtures/isolated-connector-database.js";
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
import { registerCustomConnectorModeRoutes } from "../src/integrations/custom-connector-mode-routes.js";
import { CustomConnectorModeStore } from "../src/integrations/custom-connector-mode-store.js";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";

const ownerId = "owner-issues";
const origin = "https://app.example.com";
const connectorId = "gh-acme-demo";
const baseUrl = "https://api.github.com/repos/acme/demo";
const issueUrl = baseUrl + "/issues/42";
const credential = { kind: "bearer", value: "private-fixture-token" };
const textField = { type: "string" };
const list = { type: "array", items: textField };
const parameters = [{ in: "path", name: "issue_number", required: true, schema: textField }];
function requestBody(create: boolean) {
  const schema = {
    type: "object",
    additionalProperties: false,
    required: create ? ["title"] : [],
    properties: {
      title: textField,
      body: textField,
      labels: list,
      assignees: list,
      ...(create ? {} : { state: textField, state_reason: textField })
    }
  };
  return { required: true, content: { "application/json": { schema } } };
}
// Issue operations from the GitHub write template, including the collection GET.
const document = JSON.stringify({
  openapi: "3.0.3",
  security: [{ access: [] }],
  components: {
    securitySchemes: { access: { type: "http", scheme: "bearer" } }
  },
  paths: {
    "/issues": { get: {}, post: { requestBody: requestBody(true) } },
    "/issues/{issue_number}": {
      get: { parameters },
      patch: { parameters, requestBody: requestBody(false) }
    }
  }
});
const body = {
  title: "Handle a failed import",
  body: "Show the line number",
  labels: ["Bug", "UI"],
  assignees: ["alice", "bob"]
};
const issue = {
  ...body,
  number: 42,
  id: 123,
  url: issueUrl,
  repository_url: baseUrl,
  html_url: "https://github.com/acme/demo/issues/42",
  labels: [{ name: "ui", color: "ff0000" }, { name: "bug" }],
  assignees: [
    { login: "Bob", id: 8 },
    { login: "ALICE", id: 7 }
  ]
};
type Preview = { reviewed_plan_sha256: string };
type Options = {
  writeOutcome?: "lost" | "pending";
  alternative?: boolean;
  maxCalls?: number;
  method?: "POST" | "PATCH";
  writeBody?: Record<string, unknown>;
  readBody?: Record<string, unknown>;
  writeOnly?: boolean;
  failFirstRead?: "network" | 503;
};

async function fixture(options: Options = {}) {
  const db = await connectorDatabase();
  const server = Fastify();
  onTestFinished(async () => {
    await server.close();
    db.close();
  });
  const projects = new ProjectStore(db.sqlite);
  const projectId = projects.createEmptyProject("fixture", "Issues", ownerId, "ACTIVE").id;
  const scope = { ownerId, projectId };
  const method = options.method ?? "POST";
  const source = { connectorId, baseUrl, document };
  const draft = compileCustomConnectorDraft(source);
  const write = draft.operations.find((op) => op.method === method)!.id;
  const read = draft.operations.find(
    (op) => op.method === "GET" && op.path === "/issues/{issue_number}"
  )!.id;
  const drafts = new CustomConnectorStore(db.sqlite);
  drafts.save(scope, source, 0, draft.draft_sha256);
  const modes = new CustomConnectorModeStore(db.sqlite, drafts);
  const settings = {
    revision: 1,
    draft_sha256: draft.draft_sha256,
    lifetime_seconds: 600
  };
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
  const grant = grants.connect(scope, connectorId, {
    ...settings,
    credential,
    operations: options.writeOnly ? [write] : [write, read],
    max_calls: options.maxCalls ?? 3
  }).grant!;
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
  const id = randomUUID();
  const second = { ...body, assignees: ["bob"] };
  modes.propose(
    scope,
    mode.generation,
    write,
    method === "POST"
      ? { body, ...(options.alternative ? { alternative_body: second } : {}) }
      : { path: { issue_number: "42" }, body },
    id
  );
  const calls: string[] = [];
  const execution = new CustomConnectorExecution(
    grants,
    policy,
    () => false,
    async (input) => {
      await Promise.resolve();
      input.assertActive();
      calls.push(input.plan.method);
      expect(input.credential).toEqual(credential);
      if (input.plan.method === "GET") {
        expect(input.plan.url).toBe(issueUrl);
        expect(input.plan.body).toBeUndefined();
        if (calls.length === 2 && options.failFirstRead) {
          if (options.failFirstRead === "network") throw Error("GET disconnected");
          return { status: 503, body: issue };
        }
        return {
          status: 200,
          body: {
            ...(options.readBody ?? issue),
            extra: "unrelated-private-note"
          }
        };
      }
      expect(input.plan.method).toBe(method);
      expect(input.plan.url).toBe(method === "POST" ? baseUrl + "/issues" : issueUrl);
      expect(JSON.parse(input.plan.body!)).toEqual(options.alternative ? second : body);
      if (options.writeOutcome === "lost") throw Error("POST response lost");
      return {
        status: options.writeOutcome === "pending" ? 202 : method === "POST" ? 201 : 200,
        body: options.writeBody ?? issue
      };
    }
  );
  const handoff = new CustomConnectorHandoff(modes, execution, () => {
    throw Error("unexpected stars");
  });
  registerCustomConnectorModeRoutes(
    server,
    {
      projects,
      origin,
      ownerActive: () => true,
      identityFor: () => ({
        actor_kind: "owner",
        actor_id: ownerId,
        owner_id: ownerId,
        session_id: "fixture",
        authenticated_at: now,
        expires_at: "9999-12-31T23:59:59.999Z",
        assurance: "multi_factor"
      })
    },
    modes,
    handoff
  );
  const url = `/api/v1/projects/${projectId}/integrations/custom-mode/proposals/${mode.generation}/${id}`;
  const review = async () => (await server.inject({ method: "GET", url })).json<unknown>();
  const post = async (route: string, digest?: string) => {
    const response = await server.inject({
      method: "POST",
      url: url + "/" + route,
      headers: { origin, "x-kosmora-integration-consent": "explicit" },
      payload: {
        ...(options.alternative && (route === "execute" || route === "execution-preview")
          ? { variant: "alternative" }
          : {}),
        grant_generation: grant.generation,
        reviewed_plan_sha256: digest
      }
    });
    expect(response.body).not.toContain(credential.value);
    expect(response.body).not.toContain("unrelated-private-note");
    if (route === "readback") expect(response.body).not.toContain(body.title);
    return response;
  };
  const approve = async (route: "execute" | "readback", digest: string) => {
    const before = [...calls];
    const submit = () => post(route, digest);
    const waiting = await submit();
    expect(waiting.json()).toMatchObject({ status: "WAITING_CONFIRMATION" });
    const pending = policy.listConfirmations(projectId, "PENDING");
    expect(pending).toHaveLength(1);
    const item = pending[0]!;
    expect(waiting.json()).toMatchObject({
      confirmation_id: item.confirmation_id
    });
    if (route === "readback")
      expect(await review()).toMatchObject({
        readback: { status: "WAITING_CONFIRMATION", confirmation_id: item.confirmation_id }
      });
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
    if (route === "readback")
      expect(await review()).toMatchObject({ readback: { status: "READY" } });
    expect(calls).toEqual(before);
    return submit;
  };
  const initial = await review();
  expect(initial).toMatchObject({ readback_operation_id: read });
  if (method === "POST") {
    expect(initial).not.toHaveProperty("snapshot");
    expect((await post("snapshot-preview")).statusCode).toBe(409);
  }
  const writeDigest = (await post("execution-preview")).json<Preview>().reviewed_plan_sha256;
  const send = await approve("execute", writeDigest);
  expect((await post("readback-preview")).statusCode).toBe(409);
  expect(calls).toEqual([]);
  const result = (await send()).json<unknown>();
  expect(JSON.stringify(result)).not.toContain("sealed_issue");
  if (options.writeOutcome === "lost")
    expect(result).toMatchObject({ status: "RECOVERY_REQUIRED" });
  else
    expect(result).toMatchObject({
      status: "EXECUTED",
      receipt: {
        http_status: options.writeOutcome === "pending" ? 202 : method === "POST" ? 201 : 200
      }
    });
  expect(calls).toEqual([method]);
  const preview = async () => {
    const response = await post("readback-preview");
    expect(response.json()).toMatchObject({
      plan: { method: "GET", url: issueUrl, operation_id: read },
      network_dispatched: false,
      confirmation_required: true
    });
    const { reviewed_plan_sha256 } = response.json<Preview>();
    expect(reviewed_plan_sha256).toMatch(/^[a-f0-9]{64}$/u);
    return reviewed_plan_sha256;
  };
  const verify = async () => {
    const submit = await approve("readback", await preview());
    return (await submit()).json<{
      response_comparison: { missing: string[]; different: string[] };
    }>();
  };
  return {
    calls,
    result,
    post,
    review,
    send,
    writeDigest,
    reconnect: () => {
      grants.revoke(scope, connectorId, grant.generation);
      return grants.connect(scope, connectorId, {
        ...settings,
        credential,
        operations: [write, read],
        max_calls: 3
      }).grant!;
    },
    approve,
    preview,
    verify,
    revoke: () => grants.revoke(scope, connectorId, grant.generation),
    admitted: () => grants.status(scope, connectorId).grant!.calls_admitted
  };
}

it.each(["lost", "pending"] as const)(
  "never guesses a number or resubmits after a %s POST",
  async (writeOutcome) => {
    const { post, send, calls, review, result } = await fixture({ writeOutcome });
    expect(result).not.toHaveProperty("github_issue_number");
    expect(await review()).not.toHaveProperty("decision.github_issue_number");
    expect((await post("readback-preview")).statusCode).toBe(409);
    expect((await send()).json()).toMatchObject(
      writeOutcome === "lost"
        ? { status: "RECOVERY_REQUIRED" }
        : { status: "EXECUTED", replayed: true }
    );
    expect(calls).toEqual(["POST"]);
  }
);

it("checks only the chosen alternative even after reloading the saved issue", async () => {
  const selected = { ...issue, assignees: [{ login: "Bob" }] };
  const { verify, review, calls } = await fixture({
    alternative: true,
    writeBody: selected,
    readBody: selected
  });
  expect(await review()).toMatchObject({
    decision: { variant: "alternative", github_issue_number: 42 }
  });
  expect(await verify()).toMatchObject({ receipt: { readback: { state: "matching" } } });
  expect(calls).toEqual(["POST", "GET"]);
});

it("does not dispatch another GET when two tabs resume the same approved retry", async () => {
  const { verify, preview, approve, calls, admitted } = await fixture({ failFirstRead: "network" });
  await verify();
  const submit = await approve("readback", await preview());
  const tabs = await Promise.all([submit(), submit()]);
  expect(tabs.map((t) => t.json<unknown>())).toContainEqual(
    expect.objectContaining({ status: "EXECUTED", replayed: false })
  );
  expect(calls).toEqual(["POST", "GET", "GET"]);
  expect(admitted()).toBe(3);
});

it.each(["/0042", "/42?x=1", "/-1", "/42/", "/x"])(
  "never falls back to generic success for a malformed issue route %s",
  (suffix) => {
    expect(
      compareReturnedFields(
        '{"title":"same"}',
        200,
        { title: "same", number: 43 },
        baseUrl + "/issues" + suffix
      )
    ).toEqual({ state: "unavailable" });
  }
);

it("keeps historical decisions but fences the issue number and result after reconnect", async () => {
  const { verify, review, reconnect, post, calls } = await fixture();
  await verify();
  reconnect();
  const card = await review();
  expect(card).toMatchObject({ decision: { status: "SUCCEEDED" } });
  expect(card).not.toHaveProperty("readback");
  expect(card).not.toHaveProperty("decision.github_issue_number");
  expect((await post("readback-preview")).statusCode).toBe(409);
  expect(calls).toEqual(["POST", "GET"]);
});

it("blocks a new GET at quota while retaining the last unavailable receipt", async () => {
  const { verify, review, post, calls } = await fixture({ maxCalls: 2, failFirstRead: "network" });
  await verify();
  expect((await post("readback-preview")).json()).toMatchObject({
    error: { code: "CUSTOM_GRANT_LIMIT" }
  });
  expect(await review()).toMatchObject({
    readback: { receipt: { readback: { state: "unavailable" } } }
  });
  expect(calls).toEqual(["POST", "GET"]);
});

it.each(["POST", "PATCH"] as const)(
  "checks the exact issue after %s and replays receipts without another request",
  async (method) => {
    const { calls, result, post, review, send, writeDigest, approve, preview, admitted } =
      await fixture({ method, maxCalls: 2 });
    if (method === "POST") {
      expect(result).toMatchObject({ github_issue_number: 42 });
      expect(await review()).toMatchObject({
        decision: { github_issue_number: 42 }
      });
    }
    const digest = await preview();
    expect((await post("readback", writeDigest)).statusCode).toBe(409);
    const submit = await approve("readback", digest);
    expect(calls).toEqual([method]);
    const receipt = {
      http_status: 200,
      readback: { state: "matching", missing: 0, different: 0 }
    };
    expect((await submit()).json()).toMatchObject({
      status: "EXECUTED",
      response_comparison: { state: "matching", missing: [], different: [] },
      receipt
    });
    expect(await review()).toMatchObject({ readback: { receipt } });
    expect((await submit()).json()).toMatchObject({ replayed: true, receipt });
    expect((await send()).json()).toMatchObject({
      replayed: true,
      response_available: false
    });
    expect(calls).toEqual([method, "GET"]);
    expect(admitted()).toBe(2);
  }
);

it.each(["empty", "omitted"] as const)(
  "reports a partial change for %s assignees despite a successful write echo",
  async (scenario) => {
    const readBody: Record<string, unknown> = { ...issue, assignees: [] };
    if (scenario === "omitted") delete readBody.assignees;
    const { verify, calls } = await fixture({ readBody });
    const result = await verify();
    expect(result).toMatchObject({
      response_comparison: { state: "partial" },
      receipt: { readback: { state: "partial" } }
    });
    const { missing, different } = result.response_comparison;
    expect([...missing, ...different]).toEqual(["assignees"]);
    expect(calls).toEqual(["POST", "GET"]);
  }
);

it.each([
  { number: 0 },
  { number: "42" },
  { number: 42.5 },
  { number: Number.MAX_SAFE_INTEGER + 1 },
  { number: undefined },
  { repository_url: "https://api.github.com/repos/acme/other" },
  { url: "https://other.example.com/issues/42" },
  { url: baseUrl + "/issues/43" },
  { html_url: "https://github.com/acme/other/issues/42" },
  { pull_request: { url: baseUrl + "/pulls/42" } }
])("never offers a GET for an invalid creation receipt %j", async (fields) => {
  const { post, result, review, calls } = await fixture({
    writeBody: { ...issue, ...fields }
  });
  expect(result).not.toHaveProperty("github_issue_number");
  expect(await review()).not.toHaveProperty("decision.github_issue_number");
  expect((await post("readback-preview")).statusCode).toBe(409);
  expect(calls).toEqual(["POST"]);
});

it.each([
  { number: 43 },
  { repository_url: "https://api.github.com/repos/acme/other" },
  { pull_request: { url: baseUrl + "/pulls/42" } }
])("rejects a matching body for the wrong issue %j", async (fields) => {
  const { verify, calls } = await fixture({
    readBody: { ...issue, ...fields }
  });
  expect(await verify()).toMatchObject({
    response_comparison: { state: "unavailable" },
    receipt: { http_status: 200, readback: { state: "unavailable" } }
  });
  expect(calls).toEqual(["POST", "GET"]);
});

it("requires a GET grant and rechecks it after approval", async () => {
  const ungranted = await fixture({ writeOnly: true });
  expect((await ungranted.post("readback-preview")).statusCode).toBe(409);
  expect(ungranted.admitted()).toBe(1);
  expect(ungranted.calls).toEqual(["POST"]);
  const { approve, preview, revoke, calls } = await fixture();
  const submit = await approve("readback", await preview());
  revoke();
  expect((await submit()).statusCode).toBe(409);
  expect(calls).toEqual(["POST"]);
});

it.each(["network", 503] as const)(
  "requires a fresh review and owner confirmation for a failed GET (%s)",
  async (failFirstRead) => {
    const { approve, preview, review, send, calls, admitted } = await fixture({
      failFirstRead
    });
    const first = await preview();
    const submit = await approve("readback", first);
    const receipt = {
      http_status: failFirstRead === "network" ? null : 503,
      readback: { state: "unavailable" }
    };
    expect((await submit()).json()).toMatchObject({
      status: "EXECUTED",
      receipt
    });
    expect(await review()).toMatchObject({ readback: { receipt } });
    const retry = await preview();
    expect(retry).not.toBe(first);
    expect(await preview()).toBe(retry);
    expect((await submit()).statusCode).toBe(409);
    const confirm = await approve("readback", retry);
    expect((await submit()).statusCode).toBe(409);
    expect(calls).toEqual(["POST", "GET"]);
    expect((await confirm()).json()).toMatchObject({
      receipt: { readback: { state: "matching" } }
    });
    expect((await send()).json()).toMatchObject({ replayed: true });
    expect(calls).toEqual(["POST", "GET", "GET"]);
    expect(admitted()).toBe(3);
  }
);
