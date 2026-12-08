/**
 * Working Stars external API client example (two independent clients).
 *
 * Prerequisites: a running Kosmora API with an owner session cookie for each
 * account, and two projects owned by those accounts. This example NEVER
 * publishes or contacts a third-party service; it only uses the local API.
 *
 *   KOSMORA_API_URL=http://127.0.0.1:3000 \
 *   KOSMORA_OWNER_A_COOKIE='...' KOSMORA_PROJECT_A='...' \
 *   KOSMORA_OWNER_B_COOKIE='...' KOSMORA_PROJECT_B='...' \
 *   node examples/developer-stars-client.mjs
 */
import { randomUUID } from "node:crypto";

const api = process.env.KOSMORA_API_URL ?? "http://127.0.0.1:3000";

async function request(path, { token, cookie, method = "GET", body } = {}) {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { cookie } : {}),
      ...(body ? { "content-type": "application/json" } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const value = await response.json().catch(() => ({}));
  return { status: response.status, value };
}

async function issueKey(cookie, scopes) {
  const { status, value } = await request("/api/v1/developer/v1/keys", {
    cookie,
    method: "POST",
    body: { scopes, ttl_seconds: 3600 }
  });
  if (status !== 201) throw new Error(`key issue failed: ${status} ${JSON.stringify(value)}`);
  return value.token;
}

async function main() {
  const cookieA = process.env.KOSMORA_OWNER_A_COOKIE;
  const cookieB = process.env.KOSMORA_OWNER_B_COOKIE;
  const projectA = process.env.KOSMORA_PROJECT_A;
  const projectB = process.env.KOSMORA_PROJECT_B;
  if (!cookieA || !cookieB || !projectA || !projectB)
    throw new Error("Set both owner cookies and both project ids");

  const keyA = await issueKey(cookieA, ["stars.read", "stars.write"]);
  const keyB = await issueKey(cookieB, ["stars.read"]);

  // Client A creates a mission in its own project.
  const created = await request("/api/v1/developer/v1/stars/missions", {
    token: keyA,
    method: "POST",
    body: { client_request_id: randomUUID(), project_id: projectA, goal: "Подготовить отчёт" }
  });
  console.log("created:", created.status, created.value.id);

  // Replay with the same id is idempotent: no second mission.
  const replay = await request("/api/v1/developer/v1/stars/missions", {
    token: keyA,
    method: "POST",
    body: {
      client_request_id: created.value.client_request_id ?? "",
      project_id: projectA,
      goal: "Подготовить отчёт"
    }
  });
  console.log("replay:", replay.status, replay.value.id === created.value.id);

  // Client B cannot see A's mission by a direct URL.
  const foreign = await request(`/api/v1/developer/v1/stars/missions/${created.value.id}`, {
    token: keyB
  });
  console.log("foreign mission blocked:", foreign.status >= 400);

  // A client key cannot perform a human-authority action.
  const denied = await request(`/api/v1/developer/v1/stars/missions/${created.value.id}/events`, {
    token: keyA,
    method: "POST",
    body: { type: "accept", expected_version: created.value.version }
  });
  console.log("client key cannot accept:", denied.status >= 400);

  await request("/api/v1/developer/v1/keys", { cookie: cookieA, method: "DELETE" }).catch(
    () => undefined
  );
  console.log("done");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
