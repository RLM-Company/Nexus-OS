import { createHash } from "node:crypto";
import { readFileSync, lstatSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const repository = "RLM-Company/Nexus-OS";
const required = [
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
  if (
    input?.format !== "kosmora.staging-ci-snapshot.v1" ||
    input.commit !== expectedCommit ||
    !Array.isArray(input.workflows) ||
    input.workflows.length > required.length
  )
    throw Error("ACCEPTANCE_SNAPSHOT_INVALID");
  const ids = new Set();
  const workflowIds = new Set();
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
        job.run_id !== run.id ||
        job.run_attempt !== run.run_attempt ||
        job.head_sha !== expectedCommit ||
        typeof job.name !== "string"
      )
        throw Error("ACCEPTANCE_JOB_IDENTITY_INVALID");
      jobIds.add(job.id);
    }
    byWorkflow.set(run.workflow_id, entry);
  }
  const gates = required.map((rule) => {
    const entry = byWorkflow.get(rule.workflow);
    if (!entry) return { gate: rule.key, status: "missing" };
    const { run, jobs } = entry;
    if (run.event !== rule.event) throw Error("ACCEPTANCE_EVENT_INVALID");
    const names = new Set(jobs.map((job) => job.name));
    const passed =
      success(run) &&
      names.size === jobs.length &&
      rule.jobs.every((name) => names.has(name)) &&
      jobs.every(success);
    return {
      gate: rule.key,
      status: passed ? "snapshot_passed" : "not_passed",
      run_id: run.id,
      run_attempt: run.run_attempt
    };
  });
  return {
    format: "kosmora.staging-technical-assessment.v1",
    candidate_commit: expectedCommit,
    snapshot_sha256: expectedDigest,
    gates,
    technical_snapshot_passed: gates.every((gate) => gate.status === "snapshot_passed"),
    independent_source_review_required: true,
    final_integrated_candidate_required: true,
    additional_release_gates: [
      "J/K/M and Windows exact-candidate evidence",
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
