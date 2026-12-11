import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const check = (condition, code) => {
  if (!condition) throw new Error(code);
};

// No execution is armed here. Only synthetic accounts and a persisted draft graph.
export async function runStarsPreflight({
  origin,
  token,
  collaboratorToken,
  collaborator,
  evidence,
  project
}) {
  const url = new URL(origin);
  check(url.protocol === "http:" && url.hostname === "127.0.0.1", "LOOPBACK_REQUIRED");
  check(token && collaboratorToken && token !== collaboratorToken, "TWO_SESSIONS_REQUIRED");
  check(/^[a-f0-9-]{36}$/.test(project ?? ""), "ACTIVE_FIXTURE_REQUIRED");
  const report = { scenario: "I03-stars-preflight", max_model_requests: 0, checks: [], ok: false };
  const save = () =>
    writeFileSync(join(evidence, "stars-preflight.json"), JSON.stringify(report, null, 2), {
      mode: 0o600
    });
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
        if (typeof code === "string" && /^[A-Z0-9_]{1,80}$/.test(code))
          report.failure.code = code;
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
    const at = new Date().toISOString();
    const node = (id, role, manager_id, responsibility_zones, project_ids) => ({
      id,
      role,
      manager_id,
      responsibility_zones,
      project_ids,
      effective_from: at
    });
    await post(
      "/api/v1/stars/org/" + scope,
      token,
      {
        nodes: [
          node("owner", "owner", null, [], []),
          node("chief", "chief", "owner", ["plan", "review"], []),
          node("sub", "submanager", "chief", ["research", "delivery"], [project]),
          node("a", "executor", "sub", ["research"], []),
          node("b", "executor", "sub", ["delivery"], [])
        ]
      },
      201
    );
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
    report.ok = true;
  } finally {
    save();
  }
}
