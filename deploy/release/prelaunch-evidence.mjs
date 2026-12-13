import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { verifyTransfer } from "./staging-image-transfer.mjs";

const sha = (s) => typeof s === "string" && /^[a-f0-9]{64}$/u.test(s);
const commitSha = (s) => typeof s === "string" && /^[a-f0-9]{40}$/u.test(s);
const allowed = (value, values) => values.includes(value);
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const record = (value) => !!value && typeof value === "object" && !Array.isArray(value);
const gates = Object.freeze([
  "technical_ci",
  "final_design",
  "independent_review",
  "migration_reconciliation",
  "private_staging",
  "offhost_recovery",
  "commercial_configuration",
  "administrator_access",
  "provider_live_receipts",
  "invoice_reconciliation",
  "legal_review",
  "distribution_review",
  "feedback_channel",
  "beta_scope",
  "operator_approval"
]);

/** Content-minimized report for manual submission. No raw logs, URLs, paths,
 * usernames, screenshots, prompts, arbitrary error text or automatic upload. */
export function prepareFeedback(input) {
  if (
    !record(input) ||
    Object.keys(input).some(
      (key) => !["commit", "surface", "category", "impact", "reproducibility"].includes(key)
    ) ||
    !commitSha(input.commit) ||
    !allowed(input.surface, [
      "chat",
      "work",
      "koscode",
      "stars",
      "studio",
      "search",
      "integrations",
      "windows",
      "account",
      "billing",
      "other"
    ]) ||
    !allowed(input.category, [
      "incorrect_result",
      "unavailable",
      "performance",
      "access",
      "data_loss",
      "duplicate_effect",
      "unexpected_charge",
      "privacy",
      "other"
    ]) ||
    !allowed(input.impact, ["blocked", "degraded", "minor"]) ||
    !allowed(input.reproducibility, ["always", "sometimes", "once", "unknown"])
  )
    throw Error("PRELAUNCH_FEEDBACK_INVALID");
  const incident = ["data_loss", "duplicate_effect", "unexpected_charge", "privacy"].includes(
    input.category
  );
  return {
    format: "kosmora.beta-feedback.v1",
    commit: input.commit,
    surface: input.surface,
    category: input.category,
    impact: input.impact,
    reproducibility: input.reproducibility,
    triage: incident
      ? "stop_and_review"
      : input.impact === "blocked"
        ? "priority_review"
        : "normal_review",
    automatic_submission: false
  };
}

/** A pinned receipt index, not independent review or a launch authorization.
 * One receipt must identify one gate and the same exact candidate. */
export function inspectPrelaunchIndex(input, expectedCommit) {
  if (
    !commitSha(expectedCommit) ||
    !record(input) ||
    Object.keys(input).length !== 3 ||
    input.format !== "kosmora.prelaunch-index.v1" ||
    input.commit !== expectedCommit ||
    !Array.isArray(input.evidence) ||
    input.evidence.length > gates.length
  )
    throw Error("PRELAUNCH_INDEX_INVALID");
  const byGate = new Map();
  for (const row of input.evidence) {
    if (
      !record(row) ||
      Object.keys(row).length !== 4 ||
      !allowed(row.gate, gates) ||
      byGate.has(row.gate) ||
      row.commit !== expectedCommit ||
      !sha(row.sha256) ||
      !allowed(row.result, ["pass_reported", "blocked"])
    )
      throw Error("PRELAUNCH_EVIDENCE_INVALID");
    byGate.set(row.gate, row);
  }
  const status = gates.map((gate) => ({
    gate,
    status: byGate.get(gate)?.result ?? "missing"
  }));
  return {
    format: "kosmora.prelaunch-index-review.v1",
    commit: expectedCommit,
    gates: status,
    evidence_index_complete: status.every((row) => row.status === "pass_reported"),
    evidence_contents_verified: false,
    independent_review_verified: false,
    deployment_authorized: false,
    beta_authorized: false,
    public_release_authorized: false
  };
}

/** Verify the downloaded installer, not the surrounding Actions ZIP.
 * Hash is an independent operator anchor, not a publisher signature. */
export async function verifyInstaller(file, expectedSha256) {
  if (!sha(expectedSha256)) throw Error("PRELAUNCH_INSTALLER_ANCHOR_INVALID");
  const fingerprint = (stat) =>
    [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
  const before = lstatSync(file, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || before.size <= 0n || before.size > 314572800n)
    throw Error("PRELAUNCH_INSTALLER_FILE_INVALID");
  const checksum = createHash("sha256");
  for await (const chunk of createReadStream(file)) checksum.update(chunk);
  const after = lstatSync(file, { bigint: true });
  if (fingerprint(before) !== fingerprint(after) || checksum.digest("hex") !== expectedSha256)
    throw Error("PRELAUNCH_INSTALLER_MISMATCH");
  return {
    bytes: Number(before.size),
    sha256: expectedSha256,
    content_hash_verified: true,
    publisher_signature_verified: false,
    install_authorized: false
  };
}

export async function verifyReleaseFiles(directory, installer, commit, receiptSha, installerSha) {
  const linux = await verifyTransfer(directory, commit, receiptSha);
  const windows = await verifyInstaller(installer, installerSha);
  return {
    commit,
    linux,
    windows,
    same_candidate_origin_independently_verified: false,
    deployment_authorized: false
  };
}

const readSmall = (file) => {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || !positive(stat.size) || stat.size > 65536)
    throw Error("PRELAUNCH_FILE_INVALID");
  return JSON.parse(readFileSync(file, "utf8"));
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [action, ...args] = process.argv.slice(2);
    let result;
    if (action === "feedback" && args.length === 1) result = prepareFeedback(readSmall(args[0]));
    else if (action === "index" && args.length === 2) {
      result = inspectPrelaunchIndex(readSmall(args[0]), args[1]);
      if (!result.evidence_index_complete) process.exitCode = 2;
    } else if (action === "artifacts" && args.length === 5)
      result = await verifyReleaseFiles(...args);
    else throw Error("PRELAUNCH_ARGUMENTS_INVALID");
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch {
    process.stderr.write("PRELAUNCH_CHECK_FAILED\n");
    process.exitCode = 1;
  }
}
