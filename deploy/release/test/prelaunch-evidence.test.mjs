import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inspectPrelaunchIndex, prepareFeedback, verifyInstaller } from "../prelaunch-evidence.mjs";

const commit = "a".repeat(40);
const anchor = "b".repeat(64);

test("feedback contains only predefined fields and escalates safety or economic incidents", () => {
  const input = {
    commit,
    surface: "integrations",
    category: "duplicate_effect",
    impact: "minor",
    reproducibility: "once"
  };
  assert.equal(prepareFeedback(input).triage, "stop_and_review");
  assert.equal(prepareFeedback(input).automatic_submission, false);
  assert.throws(() => prepareFeedback({ ...input, details: "private-fixture" }));
  assert.throws(() => prepareFeedback({ ...input, surface: "private-fixture" }));
  assert.equal(
    prepareFeedback({ ...input, category: "unavailable", impact: "blocked" }).triage,
    "priority_review"
  );
});

test("incomplete or contradictory evidence never authorizes release", () => {
  const input = {
    format: "kosmora.prelaunch-index.v1",
    commit,
    evidence: [{ gate: "technical_ci", commit, sha256: anchor, result: "pass_reported" }]
  };
  const report = inspectPrelaunchIndex(input, commit);
  assert.equal(report.evidence_index_complete, false);
  assert.equal(report.beta_authorized, false);
  assert.equal(report.gates.find((row) => row.gate === "operator_approval").status, "missing");
  assert.throws(() => inspectPrelaunchIndex(input, "c".repeat(40)));
  assert.throws(() =>
    inspectPrelaunchIndex({ ...input, evidence: [...input.evidence, ...input.evidence] }, commit)
  );
  const filled = {
    ...input,
    evidence: report.gates.map(({ gate }) => ({
      gate,
      commit,
      sha256: anchor,
      result: "pass_reported"
    }))
  };
  const indexed = inspectPrelaunchIndex(filled, commit);
  assert.equal(indexed.evidence_index_complete, true);
  assert.equal(indexed.evidence_contents_verified, false);
  assert.equal(indexed.public_release_authorized, false);
});

test("installer verifies exact bytes, refuses a changed file or symlink", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "kosmora-prelaunch-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "fixture.exe");
  const bytes = Buffer.from([1, 2, 255, 0]);
  writeFileSync(file, bytes);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const receipt = await verifyInstaller(file, hash);
  assert.equal(receipt.content_hash_verified, true);
  assert.equal(receipt.publisher_signature_verified, false);
  if (process.platform !== "win32") {
    const alias = join(root, "alias.exe");
    symlinkSync(file, alias);
    await assert.rejects(verifyInstaller(alias, hash));
  }
  writeFileSync(file, Buffer.from([1, 2, 255, 1]));
  await assert.rejects(verifyInstaller(file, hash), /PRELAUNCH_INSTALLER_MISMATCH/u);
});
