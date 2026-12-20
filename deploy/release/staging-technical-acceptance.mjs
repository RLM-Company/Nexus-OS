import { createHash } from "node:crypto";
import { readFileSync, lstatSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const repository = "RLM-Company/Nexus-OS";
const basicRequired = [
  {
    key: "core",
    workflow: 338876331,
    event: "pull_request",
    jobs: [
      "Verify monorepo",
      "Browser acceptance",
      "Code sandbox isolation",
      "Studio image HTTP recovery (synthetic)"
    ]
  },
  {
    key: "identity",
    workflow: 398118272,
    event: "pull_request",
    jobs: ["identity-tests"]
  },
  {
    key: "integrations",
    workflow: 451564821,
    event: "push",
    jobs: ["verify"]
  },
  {
    key: "rehearsal",
    workflow: 437907622,
    event: "pull_request",
    jobs: ["Verify the two-build rollback and archive synthetic results"]
  }
];
const browserChecks = {
  "Browser acceptance": ["Require every browser shard"],
  ...Object.fromEntries(
    [1, 2, 3, 4, 5, 6].map((n) => [
      "Browser scenarios " + n,
      ["Run all browser scenarios with local fixtures"]
    ])
  ),
  "Browser scenarios dedicated": [
    "Run dedicated browser suites",
    "Verify offline PDF text and Russian-English scan recognition",
    "Verify Koswork browser CDP engine and native-window UI assets"
  ]
};
const completeRequired = [
  ...basicRequired.map((rule) =>
    rule.key === "core"
      ? {
          ...rule,
          jobs: [...new Set([...rule.jobs, ...Object.keys(browserChecks)])],
          steps: browserChecks
        }
      : rule.key === "integrations"
        ? {
            ...rule,
            steps: {
              verify: [
                "Compiler, owner boundary and existing connector regressions",
                "Stars preview migration safety",
                "Stars combined schema and canvas",
                "Web builder typecheck and lint",
                "Exact candidate snapshot regressions"
              ]
            }
          }
        : rule
  ),
  {
    key: "performance",
    workflow: 450905520,
    event: "push",
    jobs: ["benchmark"],
    steps: { benchmark: ["Compare exact baseline and candidate"] }
  },
  {
    key: "economics",
    workflow: 450949913,
    event: "push",
    jobs: ["verify"],
    steps: { verify: ["Economics regression tests"] }
  },
  {
    key: "deployment",
    workflow: 451338394,
    event: "push",
    jobs: ["verify"],
    steps: { verify: ["Validate resolved standalone Compose (no start)"] }
  },
  {
    key: "portable_product",
    workflow: 451544466,
    event: "push",
    jobs: [
      "Build exact source and export a portable archive",
      "Verify transport on a separate clean Docker runner",
      "Restore mock application state and boot it on a third clean runner"
    ],
    steps: {
      "Build exact source and export a portable archive": [
        "Verify application recovery fixture fences",
        "Build from exact tracked source",
        "Export pinned image and bind transport receipt"
      ],
      "Verify transport on a separate clean Docker runner": [
        "Verify archive before load and verify restored image identity",
        "Prove loaded runtime health and zero-usage persistence across restart",
        "Capture actual mock application state after all writers stop",
        "Preserve synthetic product backup on the artifact service"
      ],
      "Restore mock application state and boot it on a third clean runner": [
        "Reverify image archive and backup anchors before restoring",
        "Restore authenticated bundle into a fresh isolated volume",
        "Boot restored product and verify API, Web, Stars canvas, artifact and restart",
        "Preserve synthetic application restore receipts"
      ]
    }
  },
  {
    key: "recovery",
    workflow: 451555634,
    event: "push",
    jobs: [
      "Capture a synthetic SQLite and artifact bundle",
      "Restore on another runner and verify local incident monitoring",
      "Check changed-file formatting"
    ]
  },
  {
    key: "inventory",
    workflow: 451559205,
    event: "push",
    jobs: ["verify"]
  },
  {
    key: "windows",
    workflow: 372567323,
    event: "pull_request",
    jobs: ["Test, build and lifecycle-test NSIS installer"],
    skippedJobs: ["Live server acceptance smoke"],
    steps: {
      "Test, build and lifecycle-test NSIS installer": [
        "Verify fresh installer lifecycle and packaged GUI",
        "Verify upgrade and uninstall preserve user data",
        "Verify installer artifact",
        "Upload installer"
      ]
    }
  }
];
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const sha = (s) => typeof s === "string" && /^[a-f0-9]{40}$/u.test(s);
const digest = (s) => typeof s === "string" && /^[a-f0-9]{64}$/u.test(s);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const success = (item) => item?.status === "completed" && item.conclusion === "success";

/**
 * Validate an independently collected, pinned GitHub Actions snapshot.
 * This is a conservative evidence inventory, not attestation of GitHub data,
 * a staging check, or authorization to deploy.
 */
export function assessTechnicalSnapshot(bytes, expectedCommit, expectedDigest) {
  if (
    !Buffer.isBuffer(bytes) ||
    bytes.length < 1 ||
    bytes.length > 1024 * 1024 ||
    !sha(expectedCommit) ||
    !digest(expectedDigest) ||
    hash(bytes) !== expectedDigest
  )
    throw Error("ACCEPTANCE_SNAPSHOT_ANCHOR_INVALID");
  const input = JSON.parse(bytes.toString("utf8"));
  const complete = input?.format === "kosmora.staging-ci-snapshot.v2";
  const required = complete ? completeRequired : basicRequired;
  if (
    (!complete && input?.format !== "kosmora.staging-ci-snapshot.v1") ||
    input.commit !== expectedCommit ||
    !Array.isArray(input.workflows) ||
    input.workflows.length > required.length
  )
    throw Error("ACCEPTANCE_SNAPSHOT_INVALID");
  const ids = new Set();
  const workflowIds = new Set();
  const allJobIds = new Set();
  const byWorkflow = new Map();
  for (const entry of input.workflows) {
    const run = entry?.run;
    if (
      !positive(run?.id) ||
      !positive(run.run_attempt) ||
      ids.has(run.id) ||
      workflowIds.has(run.workflow_id) ||
      !required.some((item) => item.workflow === run.workflow_id) ||
      run.repository?.full_name !== repository ||
      run.head_sha !== expectedCommit ||
      !Array.isArray(entry.jobs) ||
      entry.jobs.length > 100 ||
      entry.total_count !== entry.jobs.length
    )
      throw Error("ACCEPTANCE_RUN_IDENTITY_INVALID");
    ids.add(run.id);
    workflowIds.add(run.workflow_id);
    const jobIds = new Set();
    for (const job of entry.jobs) {
      if (
        !positive(job?.id) ||
        jobIds.has(job.id) ||
        (complete && allJobIds.has(job.id)) ||
        job.run_id !== run.id ||
        job.run_attempt !== run.run_attempt ||
        job.head_sha !== expectedCommit ||
        typeof job.name !== "string"
      )
        throw Error("ACCEPTANCE_JOB_IDENTITY_INVALID");
      jobIds.add(job.id);
      allJobIds.add(job.id);
    }
    byWorkflow.set(run.workflow_id, entry);
  }
  const gates = required.map((rule) => {
    const entry = byWorkflow.get(rule.workflow);
    if (!entry) return { gate: rule.key, status: "missing" };
    const { run, jobs } = entry;
    if (run.event !== rule.event) throw Error("ACCEPTANCE_EVENT_INVALID");
    const names = new Set(jobs.map((job) => job.name));
    const skipped = rule.skippedJobs ?? [];
    const expected = [...rule.jobs, ...skipped];
    const stepsPassed = (job) => {
      const expectedSteps = rule.steps?.[job.name] ?? [];
      if (!expectedSteps.length) return true;
      if (!Array.isArray(job.steps) || job.steps.length > 200) return false;
      return expectedSteps.every((name) => {
        const matches = job.steps.filter((step) => step?.name === name);
        return matches.length === 1 && success(matches[0]);
      });
    };
    const passed =
      success(run) &&
      names.size === jobs.length &&
      expected.every((name) => names.has(name)) &&
      (!complete || names.size === expected.length) &&
      jobs.every((job) =>
        skipped.includes(job.name)
          ? job.status === "completed" && job.conclusion === "skipped"
          : success(job) && stepsPassed(job)
      );
    return {
      gate: rule.key,
      status: passed ? "snapshot_passed" : "not_passed",
      run_id: run.id,
      run_attempt: run.run_attempt
    };
  });
  return {
    format: complete
      ? "kosmora.staging-technical-assessment.v2"
      : "kosmora.staging-technical-assessment.v1",
    candidate_commit: expectedCommit,
    snapshot_sha256: expectedDigest,
    gates,
    technical_snapshot_passed: gates.every((gate) => gate.status === "snapshot_passed"),
    independent_source_review_required: true,
    final_integrated_candidate_required: true,
    additional_release_gates: [
      ...(!complete ? ["J/K/M and Windows exact-candidate evidence"] : []),
      "OCI identity and isolated staging",
      "Independent security review and migration reconciliation",
      "Off-host backup and application restore",
      "Physical client, live providers, accounting and owner acceptance"
    ],
    live_acceptance_verified: false,
    deployment_authorized: false,
    beta_authorized: false
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [file, commit, anchor, ...extra] = process.argv.slice(2);
    if (!file || extra.length) throw Error("ACCEPTANCE_ARGUMENTS_INVALID");
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024)
      throw Error("ACCEPTANCE_FILE_INVALID");
    const result = assessTechnicalSnapshot(readFileSync(file), commit, anchor);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (!result.technical_snapshot_passed) process.exitCode = 2;
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    process.stderr.write(
      (/^ACCEPTANCE_[A-Z0-9_]+$/u.test(code) ? code : "ACCEPTANCE_SNAPSHOT_FAILED") + "\n"
    );
    process.exitCode = 1;
  }
}
