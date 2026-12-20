import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const check = (condition, code) => {
  if (!condition) throw new Error(code);
};

export function acceptanceRoster(project) {
  const at = new Date().toISOString();
  const node = (id, role, manager_id, responsibility_zones, project_ids) => ({
    id,
    role,
    manager_id,
    responsibility_zones,
    project_ids,
    effective_from: at
  });
  return [
    node("owner", "owner", null, ["research", "delivery"], [project]),
    node("chief", "chief", "owner", ["plan", "review", "research", "delivery"], [project]),
    node("sub", "submanager", "chief", ["research", "delivery"], [project]),
    node("a", "executor", "sub", ["research"], []),
    node("b", "executor", "sub", ["delivery"], [])
  ];
}

// Default is zero-generation preflight. Live execution requires a separate explicit opt-in.
export async function runStarsPreflight({
  origin,
  token,
  collaboratorToken,
  collaborator,
  evidence,
  project,
  liveApproval
}) {
  const url = new URL(origin);
  check(url.protocol === "http:" && url.hostname === "127.0.0.1", "LOOPBACK_REQUIRED");
  check(token && collaboratorToken && token !== collaboratorToken, "TWO_SESSIONS_REQUIRED");
  check(/^[a-f0-9-]{36}$/.test(project ?? ""), "ACTIVE_FIXTURE_REQUIRED");
  const live = liveApproval === "RUN_SIX_BOUNDED_STARS_REQUESTS";
  check(liveApproval === undefined || live, "STARS_LIVE_OPT_IN_REQUIRED");
  const report = {
    scenario: live ? "I03-stars-live" : "I03-stars-preflight",
    max_model_requests: live ? 6 : 0,
    checks: [],
    ok: false
  };
  const save = () =>
    writeFileSync(
      join(evidence, live ? "stars-live.json" : "stars-preflight.json"),
      JSON.stringify(report, null, 2),
      {
        mode: 0o600
      }
    );
  const phase = (name) => {
    report.checks.push(name);
    save();
  };
  const request = async (route, auth, method = "GET", body, status = 200) => {
    check(route.startsWith("/api/v1/"), "ROUTE_REQUIRED");
    const response = await fetch(origin + route, {
      method,
      redirect: "error",
      headers: {
        Authorization: "Bearer " + auth,
        ...(body === undefined ? {} : { "content-type": "application/json" })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10000)
    });
    if (response.status !== status) {
      report.failure = { route, method, expected_status: status, actual_status: response.status };
      try {
        const body = await response.json();
        const code = typeof body.error === "string" ? body.error : body.error?.code;
        if (typeof code === "string" && /^[A-Z0-9_]{1,80}$/.test(code)) report.failure.code = code;
      } catch {
        // Never preserve raw response bodies.
      }
      save();
      throw new Error(report.failure.code ?? "STARS_HTTP_" + method + "_" + response.status);
    }
    return response.json();
  };
  const post = (route, auth, body, status = 200) => request(route, auth, "POST", body, status);
  save();
  try {
    const detail = await request("/api/v1/projects/" + project, token);
    check(detail.project?.status === "ACTIVE", "ACTIVE_FIXTURE_REQUIRED");
    phase("active_synthetic_project");
    const members = "/api/v1/projects/" + project + "/members";
    await request(members, collaboratorToken, "GET", undefined, 404);
    await post(members + "/invite", token, { account_id: collaborator, role: "viewer" });
    await request(members, collaboratorToken, "GET", undefined, 404);
    const joined = await post(members + "/accept", collaboratorToken, {});
    const viewer = joined.members.find((member) => member.account_id === collaborator);
    check(viewer?.role === "viewer" && viewer.status === "active", "VIEWER_NOT_ACTIVE");
    await post(
      members + "/" + collaborator + "/role",
      collaboratorToken,
      { expected_token: viewer.accepted_at, role: "editor", reason: "Synthetic denied change" },
      404
    );
    const changed = await post(members + "/" + collaborator + "/role", token, {
      expected_token: viewer.accepted_at,
      role: "editor",
      reason: "Synthetic role transition"
    });
    check(changed.status === "invited" && changed.accepted_at === null, "REACCEPT_REQUIRED");
    await request(members, collaboratorToken, "GET", undefined, 404);
    const accepted = await post(members + "/accept", collaboratorToken, {});
    check(
      accepted.members.some((m) => m.account_id === collaborator && m.role === "editor"),
      "EDITOR_NOT_ACTIVE"
    );
    phase("independent_bearer_sessions_invite_accept_role_change");

    const scope = "stars-i03-" + randomUUID();
    await post("/api/v1/stars/org/" + scope, token, { nodes: acceptanceRoster(project) }, 201);
    phase("hierarchy_created");
    const created = await post("/api/v1/stars/missions", token, {
      client_request_id: randomUUID(),
      team_scope: scope,
      goal: "Prepare two dependent synthetic results"
    });
    const mission = "/api/v1/stars/missions/" + created.id;
    const brief = await post(mission + "/events", token, {
      type: "brief",
      goal: "Prepare two dependent synthetic results",
      expected_version: created.version
    });
    await post(mission + "/events", token, {
      type: "plan",
      agents: [
        { id: "chief", role: "manager", task: "Coordinate", context_scopes: [scope] },
        { id: "a", role: "executor", task: "Extract number 42", context_scopes: [scope] },
        { id: "b", role: "executor", task: "Verify number 42", context_scopes: [scope] }
      ],
      dependencies: { b: ["a"] },
      expected_version: brief.version
    });
    phase("mission_plan_created");
    const body = { project_id: project, zones: { a: "research", b: "delivery" } };
    const delegated = await post(mission + "/delegation", token, body);
    const graph = delegated.graph;
    check(graph.nodes.length === 2, "TWO_NODES_REQUIRED");
    check(graph.nodes.find((n) => n.id === "b")?.depends_on.includes("a"), "DEPENDENCY_REQUIRED");
    check(
      graph.nodes.every((n) => n.attempts.length === 0),
      "UNEXPECTED_EXECUTION"
    );
    phase("dependent_graph_created_without_execution");
    const replay = await post(mission + "/delegation", token, body);
    check(replay.graph.id === graph.id, "DELEGATION_REPLAY_DUPLICATED");
    await request(mission, collaboratorToken, "GET", undefined, 404);
    await post(
      mission + "/events",
      collaboratorToken,
      { type: "pause", expected_version: delegated.mission_version },
      404
    );
    phase("hierarchy_delegation_dependency_replay_and_private_mission_isolation");

    await request(members + "/" + collaborator, token, "DELETE");
    await request(members, collaboratorToken, "GET", undefined, 404);
    phase("membership_revocation");
    const usage = await request("/api/v1/personal-settings/usage", token);
    check(Array.isArray(usage.rows) && usage.rows.length === 0, "UNEXPECTED_MODEL_USAGE");
    phase("zero_model_usage");
    if (live)
      await executeStars({ request, post, token, project, mission, delegated, phase, report });
    report.ok = true;
  } finally {
    save();
  }
}

async function executeStars({ request, post, token, project, mission, delegated, phase, report }) {
  const base = "/api/v1/projects/" + project;
  const graphPath = base + "/work-dags/" + delegated.graph.id;
  const marker = "STARS_" + randomUUID().replaceAll("-", "");
  const policy = await request(base + "/autonomy-profile", token);
  // Only the disposable project gets A2. Never change server-wide policy.
  check(policy.profile.overrides.length === 0, "UNEXPECTED_POLICY_OVERRIDE");
  await request(base + "/autonomy-profile", token, "PUT", {
    base_level: "A2",
    expected_version: policy.profile.version,
    overrides: []
  });
  const graph = await request(graphPath, token);
  check(
    graph.nodes.length === 2 && graph.nodes.every((n) => n.attempts.length === 0),
    "STARS_GRAPH_NOT_FRESH"
  );
  const nodes = graph.nodes.map((n) => ({
    id: n.id,
    title: n.title,
    depends_on: n.depends_on,
    requires_critic: true,
    goal:
      n.id === "a"
        ? "Create only a.json, containing JSON with marker " + marker + " and sum 42."
        : "Read the verified dependency artifact a.json. Create only b.json with its exact marker and sum. Do not invent missing values."
  }));
  const edited = await request(graphPath, token, "PUT", { version: graph.version, nodes });
  check(
    edited.nodes.every((n) => n.requires_critic),
    "CRITIC_REQUIRED"
  );
  phase("owner_scoped_policy_and_critic_plan");
  const armed = await post(mission + "/delegation/execute", token, {
    expected_version: delegated.mission_version,
    max_model_requests: 6
  });
  check(
    armed.graph.execution?.max_model_requests === 6 && !armed.graph.execution.auto_repair,
    "STARS_BUDGET_REQUIRED"
  );
  phase("bounded_graph_armed");
  const until = Date.now() + 180000;
  let state;
  while (Date.now() < until) {
    state = await request(graphPath, token);
    report.node_state = state.nodes.map((n) => ({
      id: n.id,
      status: n.status,
      reason: n.blocked_reason,
      attempts: n.attempts.length
    }));
    check(
      state.nodes.every((n) => n.attempts.length <= 1),
      "UNEXPECTED_RETRY"
    );
    if (state.nodes.every((n) => n.status === "completed")) break;
    check(
      !state.nodes.some((n) => ["failed", "cancelled"].includes(n.status)),
      "STARS_NODE_FAILED"
    );
    check(state.execution?.status !== "stopped", "STARS_PLAN_STOPPED");
    await delay(500);
  }
  check(
    state?.nodes.every((n) => n.status === "completed"),
    "STARS_WAIT_TIMEOUT"
  );
  check(
    state.nodes.every((n) => n.result?.review?.verdict === "PASS"),
    "STARS_CRITIC_FAILED"
  );
  const first = state.nodes.find((n) => n.id === "a");
  const second = state.nodes.find((n) => n.id === "b");
  check(first.artifacts.length === 1 && second.artifacts.length === 1, "STARS_ARTIFACT_COUNT");
  check(
    second.attempts[0].source_artifact_ids.includes(first.artifacts[0].id),
    "STARS_DEPENDENCY_NOT_PINNED"
  );
  const bundle = await request(graphPath + "/results", token);
  const receipts = [];
  for (const id of ["a", "b"]) {
    const file = bundle.files.find((f) => f.node_id === id && f.name === id + ".json");
    check(file, "STARS_ARTIFACT_MISSING");
    let parsed;
    try {
      parsed = JSON.parse(file.content);
    } catch {
      throw new Error("STARS_ARTIFACT_INVALID_JSON");
    }
    check(parsed.marker === marker && parsed.sum === 42, "STARS_ARTIFACT_CONTENT_MISMATCH");
    const sha256 = createHash("sha256").update(file.content).digest("hex");
    check(sha256 === file.sha256, "STARS_ARTIFACT_HASH_MISMATCH");
    receipts.push({ node: id, artifact_id: file.id, sha256 });
  }
  report.artifacts = receipts;
  phase("two_real_workers_critics_and_verified_dependency");
  let current = await request(mission, token);
  const event = async (body) => {
    current = await post(mission + "/events", token, {
      ...body,
      expected_version: current.version
    });
  };
  for (const receipt of receipts) {
    await event({
      type: "result",
      agent_id: receipt.node,
      summary: "Synthetic artifact verified by readback",
      artifact_ref: "work:" + state.id + ":" + receipt.artifact_id
    });
    await event({
      type: "verify",
      agent_id: receipt.node,
      verdict: "verified",
      verified_by: "chief"
    });
  }
  await event({ type: "combine", summary: "Both synthetic results verified" });
  check(current.stage === "completed", "STARS_COMBINE_FAILED");
  await event({ type: "accept", actor: "isolated-acceptance-owner" });
  check(current.accepted_by_human === "isolated-acceptance-owner", "STARS_ACCEPT_FAILED");
  phase("mission_combined_and_operator_acceptance_recorded");
  const usage = await request("/api/v1/personal-settings/usage", token);
  check(
    usage.rows.length === 6 &&
      usage.rows.every(
        (r) =>
          r.status === "committed" &&
          Number.isInteger(r.input_tokens) &&
          Number.isInteger(r.output_tokens)
      ),
    "STARS_USAGE_INCOMPLETE"
  );
  report.usage = {
    requests: usage.rows.length,
    input_tokens: usage.rows.reduce((n, r) => n + r.input_tokens, 0),
    output_tokens: usage.rows.reduce((n, r) => n + r.output_tokens, 0)
  };
  check(report.usage.output_tokens <= 7200, "STARS_OUTPUT_BUDGET_EXCEEDED");
  phase("six_canonical_usage_records");
}
