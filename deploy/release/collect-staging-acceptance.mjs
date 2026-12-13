import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { assessTechnicalSnapshot } from "./staging-technical-acceptance.mjs";

const root = "/repos/RLM-Company/Nexus-OS/actions/runs/";
const validId = (id) => Number.isSafeInteger(id) && id > 0;
const validCommit = (sha) => typeof sha === "string" && /^[a-f0-9]{40}$/u.test(sha);
const fields = (object, keys) => Object.fromEntries(keys.map((key) => [key, object[key]]));
const runFields = ["id", "run_attempt", "workflow_id", "event", "head_sha", "status", "conclusion"];
const jobFields = ["id", "name", "head_sha", "run_id", "run_attempt", "status", "conclusion"];

function readRun(raw, id, commit) {
  if (
    raw?.id !== id ||
    raw.repository?.full_name !== "RLM-Company/Nexus-OS" ||
    raw.head_sha !== commit ||
    !validId(raw.workflow_id) ||
    !validId(raw.run_attempt)
  )
    throw Error("COLLECTION_RUN_IDENTITY_INVALID");
  return { ...fields(raw, runFields), repository: { full_name: raw.repository.full_name } };
}

// The read function receives only fixed repository-relative GET paths.
// No credentials, source logs, actor details or arbitrary metadata enter the snapshot.
export async function collectSnapshot(commit, ids, read) {
  if (
    !validCommit(commit) ||
    !Array.isArray(ids) ||
    ids.length !== 11 ||
    !ids.every(validId) ||
    new Set(ids).size !== ids.length ||
    typeof read !== "function"
  )
    throw Error("COLLECTION_INPUT_INVALID");
  const workflows = [];
  for (const id of ids) {
    const run = readRun(await read(root + id), id, commit);
    const page = await read(root + id + "/attempts/" + run.run_attempt + "/jobs?per_page=100");
    if (
      !Array.isArray(page?.jobs) ||
      page.jobs.length > 100 ||
      page.total_count !== page.jobs.length
    )
      throw Error("COLLECTION_INCOMPLETE_JOB_PAGE");
    const jobs = page.jobs.map((job) => {
      if (
        !validId(job?.id) ||
        job.run_id !== id ||
        job.run_attempt !== run.run_attempt ||
        job.head_sha !== commit ||
        typeof job.name !== "string"
      )
        throw Error("COLLECTION_JOB_IDENTITY_INVALID");
      if (job.steps !== undefined && (!Array.isArray(job.steps) || job.steps.length > 200))
        throw Error("COLLECTION_STEP_LIST_INVALID");
      return {
        ...fields(job, jobFields),
        ...(job.steps === undefined
          ? {}
          : { steps: job.steps.map((step) => fields(step, ["name", "status", "conclusion"])) })
      };
    });
    workflows.push({ run, total_count: page.total_count, jobs });
  }
  // Detect a new attempt or status change during collection. This is not a
  // lock on Actions; the operator must check again before using the evidence.
  for (const entry of workflows) {
    const latest = readRun(await read(root + entry.run.id), entry.run.id, commit);
    if (JSON.stringify(latest) !== JSON.stringify(entry.run))
      throw Error("COLLECTION_RUN_CHANGED");
  }
  return { format: "kosmora.staging-ci-snapshot.v2", commit, workflows };
}

function readGitHub(path) {
  try {
    return JSON.parse(
      execFileSync("gh", ["api", "--hostname", "github.com", "--method", "GET", path], {
        encoding: "utf8",
        timeout: 30000,
        maxBuffer: 8 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"]
      })
    );
  } catch {
    throw Error("COLLECTION_GITHUB_READ_FAILED");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [file, commit, ...rawIds] = process.argv.slice(2);
    if (!file || !rawIds.every((id) => /^[1-9][0-9]*$/u.test(id)))
      throw Error("COLLECTION_INPUT_INVALID");
    const input = await collectSnapshot(commit, rawIds.map(Number), readGitHub);
    const bytes = Buffer.from(JSON.stringify(input, null, 2) + "\n");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const assessment = assessTechnicalSnapshot(bytes, commit, sha256);
    writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
    process.stdout.write(JSON.stringify({ sha256, assessment }, null, 2) + "\n");
    if (!assessment.technical_snapshot_passed) process.exitCode = 2;
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    process.stderr.write(
      (/^(?:COLLECTION|ACCEPTANCE)_[A-Z0-9_]+$/u.test(code) ? code : "COLLECTION_FAILED") +
        "\n"
    );
    process.exitCode = 1;
  }
}
