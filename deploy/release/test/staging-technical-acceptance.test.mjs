import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { assessTechnicalSnapshot } from "../staging-technical-acceptance.mjs";

const commit = "a".repeat(40);
const fixture = () => ({
  format: "kosmora.staging-ci-snapshot.v1",
  commit,
  workflows: [
    [
      338876331,
      "pull_request",
      [
        "Verify monorepo",
        "Browser acceptance",
        "Code sandbox isolation",
        "Studio image HTTP recovery (synthetic)"
      ]
    ],
    [398118272, "pull_request", ["identity-tests"]],
    [451564821, "push", ["verify"]],
    [437907622, "pull_request", ["Verify the two-build rollback and archive synthetic results"]]
  ].map(([workflow_id, event, names], i) => ({
    run: {
      id: i + 1,
      run_attempt: 2,
      workflow_id,
      event,
      repository: { full_name: "RLM-Company/Nexus-OS" },
      head_sha: commit,
      status: "completed",
      conclusion: "success"
    },
    total_count: names.length,
    jobs: names.map((name, j) => ({
      id: i * 10 + j + 1,
      name,
      head_sha: commit,
      run_id: i + 1,
      run_attempt: 2,
      status: "completed",
      conclusion: "success"
    }))
  }))
});
const bytes = (input) => Buffer.from(JSON.stringify(input));
const pin = (value) => createHash("sha256").update(value).digest("hex");
const assess = (input) => {
  const value = bytes(input);
  return assessTechnicalSnapshot(value, commit, pin(value));
};

test("successful exact-candidate snapshot does not authorize release or live use", () => {
  const result = assess(fixture());
  assert.equal(result.technical_snapshot_passed, true);
  assert.equal(result.gates.length, 4);
  assert.equal(result.independent_source_review_required, true);
  assert.equal(result.deployment_authorized, false);
  assert.equal(result.beta_authorized, false);
  assert.equal(result.live_acceptance_verified, false);
});

test("rejects stale commits, wrong repositories and wrong event", () => {
  for (const mutate of [
    (value) => (value.workflows[0].run.head_sha = "b".repeat(40)),
    (value) => (value.workflows[0].run.repository.full_name = "other/project"),
    (value) => (value.workflows[0].run.event = "push"),
    (value) => (value.workflows[0].jobs[0].head_sha = "b".repeat(40))
  ]) {
    const input = fixture();
    mutate(input);
    assert.throws(() => assess(input), /ACCEPTANCE_/u);
  }
});

test("rejects bad pins, duplicate runs, duplicate job IDs and mixed attempts", () => {
  const raw = bytes(fixture());
  assert.throws(
    () => assessTechnicalSnapshot(raw, commit, "0".repeat(64)),
    /ACCEPTANCE_SNAPSHOT_ANCHOR_INVALID/u
  );
  for (const mutate of [
    (value) => (value.workflows[1] = value.workflows[0]),
    (value) => (value.workflows[0].jobs[1].id = value.workflows[0].jobs[0].id),
    (value) => (value.workflows[0].jobs[0].run_attempt = 1),
    (value) => (value.workflows[0].jobs[0].run_id = 4),
    (value) => (value.workflows[0].total_count += 1)
  ]) {
    const input = fixture();
    mutate(input);
    assert.throws(() => assess(input), /ACCEPTANCE_/u);
  }
});

test("missing gates and missing required jobs cannot pass", () => {
  const input = fixture();
  input.workflows.pop();
  assert.equal(assess(input).technical_snapshot_passed, false);
  input.workflows[0].jobs.pop();
  input.workflows[0].total_count--;
  assert.equal(assess(input).gates[0].status, "not_passed");
});

test("skipped, cancelled, failed and running work never passes", () => {
  for (const conclusion of ["skipped", "cancelled", "failure", null]) {
    const input = fixture();
    input.workflows[0].jobs[0].conclusion = conclusion;
    assert.equal(assess(input).technical_snapshot_passed, false);
    input.workflows[0].run.conclusion = conclusion;
    assert.equal(assess(input).technical_snapshot_passed, false);
  }
  const input = fixture();
  input.workflows[0].run.status = "in_progress";
  assert.equal(assess(input).technical_snapshot_passed, false);
});

test("duplicate required job names cannot stand in for a different check", () => {
  const input = fixture();
  input.workflows[0].jobs[1].name = input.workflows[0].jobs[0].name;
  assert.equal(assess(input).technical_snapshot_passed, false);
});

test("report cannot echo arbitrary job metadata or source secrets", () => {
  const input = fixture();
  input.workflows[0].jobs[0].private_data = "fixture-secret";
  assert.ok(!JSON.stringify(assess(input)).includes("fixture-secret"));
});
