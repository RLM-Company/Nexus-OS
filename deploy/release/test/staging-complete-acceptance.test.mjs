import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { assessTechnicalSnapshot } from "../staging-technical-acceptance.mjs";

const commit = "a".repeat(40);
const windows = "Test, build and lifecycle-test NSIS installer";
const build = "Build exact source and export a portable archive";
const load = "Verify transport on a separate clean Docker runner";
const restore = "Restore mock application state and boot it on a third clean runner";

const fixture = () => ({
  format: "kosmora.staging-ci-snapshot.v2",
  commit,
  workflows: [
    [
      338876331,
      "pull_request",
      {
        "Verify monorepo": [],
        "Browser acceptance": ["Require every browser shard"],
        "Browser scenarios 1": ["Run all browser scenarios with local fixtures"],
        "Browser scenarios 2": ["Run all browser scenarios with local fixtures"],
        "Browser scenarios 3": ["Run all browser scenarios with local fixtures"],
        "Browser scenarios 4": ["Run all browser scenarios with local fixtures"],
        "Browser scenarios 5": ["Run all browser scenarios with local fixtures"],
        "Browser scenarios 6": ["Run all browser scenarios with local fixtures"],
        "Browser scenarios dedicated": [
          "Run dedicated browser suites",
          "Verify offline PDF text and Russian-English scan recognition",
          "Verify Koswork browser CDP engine and native-window UI assets"
        ],
        "Code sandbox isolation": [],
        "Studio image HTTP recovery (synthetic)": []
      }
    ],
    [398118272, "pull_request", { "identity-tests": [] }],
    [
      451564821,
      "push",
      {
        verify: [
          "Compiler, owner boundary and existing connector regressions",
          "Stars preview migration safety",
          "Stars combined schema and canvas",
          "Web builder typecheck and lint",
          "Exact candidate snapshot regressions"
        ]
      }
    ],
    [
      437907622,
      "pull_request",
      { "Verify the two-build rollback and archive synthetic results": [] }
    ],
    [450905520, "push", { benchmark: ["Compare exact baseline and candidate"] }],
    [450949913, "push", { verify: ["Economics regression tests"] }],
    [451338394, "push", { verify: ["Validate resolved standalone Compose (no start)"] }],
    [
      451544466,
      "push",
      {
        [build]: [
          "Verify application recovery fixture fences",
          "Build from exact tracked source",
          "Export pinned image and bind transport receipt"
        ],
        [load]: [
          "Verify archive before load and verify restored image identity",
          "Prove loaded runtime health and zero-usage persistence across restart",
          "Capture actual mock application state after all writers stop",
          "Preserve synthetic product backup on the artifact service"
        ],
        [restore]: [
          "Reverify image archive and backup anchors before restoring",
          "Restore authenticated bundle into a fresh isolated volume",
          "Boot restored product and verify API, Web, Stars canvas, artifact and restart",
          "Preserve synthetic application restore receipts"
        ]
      }
    ],
    [
      451555634,
      "push",
      {
        "Capture a synthetic SQLite and artifact bundle": [],
        "Restore on another runner and verify local incident monitoring": [],
        "Check changed-file formatting": []
      }
    ],
    [451559205, "push", { verify: [] }],
    [
      372567323,
      "pull_request",
      {
        [windows]: [
          "Verify fresh installer lifecycle and packaged GUI",
          "Verify upgrade and uninstall preserve user data",
          "Verify installer artifact",
          "Upload installer"
        ],
        "Live server acceptance smoke": []
      }
    ]
  ].map(([workflow_id, event, jobs], i) => ({
    run: {
      id: i + 1,
      run_attempt: 1,
      workflow_id,
      event,
      repository: { full_name: "RLM-Company/Nexus-OS" },
      head_sha: commit,
      status: "completed",
      conclusion: "success"
    },
    total_count: Object.keys(jobs).length,
    jobs: Object.entries(jobs).map(([name, steps], j) => ({
      id: i * 100 + j + 1,
      name,
      head_sha: commit,
      run_id: i + 1,
      run_attempt: 1,
      status: "completed",
      conclusion: name === "Live server acceptance smoke" ? "skipped" : "success",
      steps: steps.map((name) => ({ name, status: "completed", conclusion: "success" }))
    }))
  }))
});
const assess = (input) => {
  const bytes = Buffer.from(JSON.stringify(input));
  return assessTechnicalSnapshot(bytes, commit, createHash("sha256").update(bytes).digest("hex"));
};
const gate = (input, id) => input.workflows.find((entry) => entry.run.workflow_id === id);
const job = (input, id, name) => gate(input, id).jobs.find((item) => item.name === name);

test("all eleven complete offline gates pass without authorizing live use", () => {
  const result = assess(fixture());
  assert.equal(result.format, "kosmora.staging-technical-assessment.v2");
  assert.equal(result.gates.length, 11);
  assert.equal(result.technical_snapshot_passed, true);
  assert.equal(result.live_acceptance_verified, false);
  assert.equal(result.beta_authorized, false);
  assert.equal(result.deployment_authorized, false);
});

test("each missing workflow blocks the complete snapshot", () => {
  for (let i = 0; i < 11; i++) {
    const input = fixture();
    input.workflows.splice(i, 1);
    assert.equal(assess(input).technical_snapshot_passed, false);
  }
});

test("portable image delivery without application restore is not sufficient", () => {
  const input = fixture();
  const entry = gate(input, 451544466);
  entry.jobs.pop();
  entry.total_count--;
  assert.equal(assess(input).technical_snapshot_passed, false);
});

test("a successful job cannot hide skipped, absent or duplicated restore steps", () => {
  for (const mutate of [
    (item) => (item.steps[1].conclusion = "skipped"),
    (item) => item.steps.splice(1, 1),
    (item) => item.steps.push(item.steps[1])
  ]) {
    const input = fixture();
    mutate(job(input, 451544466, restore));
    assert.equal(assess(input).technical_snapshot_passed, false);
  }
});

test("only the known live Windows job may be skipped in the offline profile", () => {
  for (const conclusion of ["success", "failure", "cancelled"]) {
    const input = fixture();
    job(input, 372567323, "Live server acceptance smoke").conclusion = conclusion;
    assert.equal(assess(input).technical_snapshot_passed, false);
  }
  const input = fixture();
  job(input, 372567323, windows).steps[1].conclusion = "skipped";
  assert.equal(assess(input).technical_snapshot_passed, false);
});

test("the combined Stars acceptance step cannot be bypassed", () => {
  const input = fixture();
  job(input, 451564821, "verify").steps[2].conclusion = "skipped";
  assert.equal(assess(input).technical_snapshot_passed, false);
});

test("rejects cross-workflow job reuse and mixed commits", () => {
  const input = fixture();
  input.workflows[1].jobs[0].id = input.workflows[0].jobs[0].id;
  assert.throws(() => assess(input), /ACCEPTANCE_JOB_IDENTITY_INVALID/u);
  const stale = fixture();
  stale.workflows[7].jobs[2].head_sha = "b".repeat(40);
  assert.throws(() => assess(stale), /ACCEPTANCE_JOB_IDENTITY_INVALID/u);
});

test("unexpected jobs cannot silently expand the accepted profile", () => {
  const input = fixture();
  const entry = gate(input, 451544466);
  entry.jobs.push({ ...entry.jobs[0], id: 9999, name: "unreviewed job" });
  entry.total_count++;
  assert.equal(assess(input).technical_snapshot_passed, false);
});

test("the aggregate browser result never substitutes for every shard and dedicated suite", () => {
  for (const name of ["1", "2", "3", "4", "5", "6", "dedicated"]) {
    const input = fixture();
    const core = gate(input, 338876331);
    core.jobs = core.jobs.filter((item) => item.name !== "Browser scenarios " + name);
    core.total_count = core.jobs.length;
    assert.equal(assess(input).technical_snapshot_passed, false);
  }
  const input = fixture();
  job(input, 338876331, "Browser scenarios dedicated").steps[1].conclusion = "skipped";
  assert.equal(assess(input).technical_snapshot_passed, false);
});

test("a green integrations job cannot cover a skipped Stars schema and canvas check", () => {
  const input = fixture();
  const integration = job(input, 451564821, "verify");
  integration.steps.find((step) => step.name === "Stars combined schema and canvas").conclusion =
    "skipped";
  const result = assess(input);
  assert.equal(result.technical_snapshot_passed, false);
  assert.equal(result.gates.find((entry) => entry.gate === "integrations").status, "not_passed");
});
