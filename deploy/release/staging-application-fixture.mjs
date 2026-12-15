import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const teamName = "Synthetic staging recovery team";
const fixtureBytes = Buffer.from([0, 255, 17, 128, 42, 0, 99]);
const fixtureFolder = "staging-restore-fixture";
const base = "/api/v1/stars/organizations";
const canvas = {
  nodes: [
    { participant_id: "a", x: 200, y: 300, color: "blue", satellite_of: null },
    { participant_id: "b", x: 300, y: 400, color: "ice", satellite_of: "a" }
  ],
  edges: [{ id: "edge", from: "a", to: "b", kind: "chat", label: "Synthetic recovery" }],
  viewport: { zoom: 1.2, x: 12, y: -18 }
};
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function readFixtureProof(mediaDirectory) {
  const folder = join(mediaDirectory, fixtureFolder);
  const proof = JSON.parse(readFileSync(join(folder, "proof.json"), "utf8"));
  assert.equal(proof.format, "kosmora.synthetic-staging-recovery-fixture.v1");
  assert.match(proof.team_scope, /^org-draft-v1:[a-f0-9]{64}$/u);
  const actual = readFileSync(join(folder, "fixture.bin"));
  assert.deepEqual(actual, fixtureBytes);
  assert.equal(proof.artifact_sha256, hash(actual));
  return proof;
}

export function inspectFixtureDatabase(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    // A live mock worker may hold a short write lock. Read one consistent snapshot.
    db.exec("PRAGMA busy_timeout = 5000; BEGIN");
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(
      db.prepare("SELECT active FROM emergency_stops WHERE scope_key='process'").get()?.active,
      1
    );
    for (const table of ["model_usage_ledger", "general_chat_model_usage"])
      assert.equal(db.prepare("SELECT COUNT(*) n FROM " + table).get().n, 0);
  } finally {
    db.close();
  }
}

function requireOfflineRuntime(env) {
  assert.equal(env.NODE_ENV, "test");
  assert.equal(env.MODEL_PROVIDER, "mock");
  assert.equal(env.MODEL_FALLBACK_TO_MOCK, "false");
  assert.equal(env.RUNTIME_EMERGENCY_STOP, "true");
  assert.equal(env.DATABASE_URL, "file:/var/lib/cosmora/staging.db");
  assert.equal(env.KOSMORA_MEDIA_DIR, "/var/lib/cosmora/media");
}

async function request(port, path, status = 200, method = "GET", body) {
  const response = await fetch("http://127.0.0.1:" + port + path, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: {
      Origin: "http://127.0.0.1:3000",
      ...(body === undefined ? {} : { "content-type": "application/json" })
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  assert.equal(response.status, status, "Unexpected synthetic fixture HTTP status");
  return response.json();
}

async function verifyRuntime() {
  for (const port of [3100, 3000]) {
    const health = await request(port, "/api/v1/health");
    assert.equal(health.status, "ok");
    assert.equal(health.database, "ok");
  }
  assert.equal((await request(3100, "/api/v1/model-runtime")).mode, "mock");
  const custom = await request(3100, "/api/v1/integrations/custom-readiness");
  assert.equal(custom.format, "kosmora.custom-connector-readiness.v1");
  assert.equal(custom.wiring.http, false);
  assert.equal(custom.wiring.oauth, false);
  assert.equal(custom.wiring.mcp, false);
  assert.equal(custom.wiring.catalog, false);
  assert.equal(custom.live_verified, false);
  assert.equal(custom.network_dispatched, false);
  inspectFixtureDatabase("/var/lib/cosmora/staging.db");
}

async function verify() {
  await verifyRuntime();
  const proof = readFixtureProof("/var/lib/cosmora/media");
  const path = base + "/" + encodeURIComponent(proof.team_scope);
  for (const port of [3100, 3000]) {
    const organization = await request(port, path);
    assert.equal(organization.team_scope, proof.team_scope);
    assert.equal(organization.configuration.name, teamName);
    assert.equal(organization.version, 1);
    assert.equal(organization.execution_enabled, false);
    const saved = await request(port, path + "/canvas");
    assert.equal(saved.version, 1);
    assert.equal(saved.organization_version, 1);
    assert.deepEqual(saved.canvas, canvas);
  }
  return {
    api_web_fixture_verified: true,
    stars_canvas_verified: true,
    fixture_artifact_sha256: proof.artifact_sha256,
    database_integrity_verified: true,
    process_stop_observed: true,
    model_usage_rows: 0,
    production_deployed: false
  };
}

async function seed() {
  await verifyRuntime();
  const folder = join("/var/lib/cosmora/media", fixtureFolder);
  mkdirSync("/var/lib/cosmora/media", { recursive: true, mode: 0o700 });
  mkdirSync(folder, { mode: 0o700 });
  const configuration = {
    name: teamName,
    autonomy: "A2",
    departments: [{ id: "dept", name: "Team", parent_id: null, autonomy: "A2" }],
    participants: ["a", "b"].map((id) => ({ id, name: id, kind: "agent", autonomy: "A2" })),
    assignments: ["a", "b"].map((id) => ({
      id: "job-" + id,
      participant_id: id,
      department_id: "dept",
      title: id,
      manager_assignment_id: null,
      role: "executor",
      autonomy: "A2"
    }))
  };
  const organization = await request(3100, base, 201, "POST", {
    client_request_id: "staging-recovery-fixture",
    configuration
  });
  const scope = organization.team_scope;
  assert.match(scope, /^org-draft-v1:[a-f0-9]{64}$/u);
  await request(3100, base + "/" + encodeURIComponent(scope) + "/canvas", 200, "PUT", {
    expected_version: 0,
    expected_organization_version: 1,
    canvas
  });
  writeFileSync(join(folder, "fixture.bin"), fixtureBytes, { flag: "wx", mode: 0o600 });
  writeFileSync(
    join(folder, "proof.json"),
    JSON.stringify({
      format: "kosmora.synthetic-staging-recovery-fixture.v1",
      team_scope: scope,
      artifact_sha256: hash(fixtureBytes)
    }) + "\n",
    { flag: "wx", mode: 0o600 }
  );
  return verify();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  requireOfflineRuntime(process.env);
  const [action, ...extra] = process.argv.slice(2);
  assert.equal(extra.length, 0);
  assert.ok(["seed", "verify"].includes(action));
  process.stdout.write(JSON.stringify(await (action === "seed" ? seed() : verify())) + "\n");
}
