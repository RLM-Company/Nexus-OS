import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readFixtureProof } from "../staging-application-fixture.mjs";
import { requireEmptyDirectory } from "../staging-application-recovery.mjs";

test("requires a fresh target and rejects a preexisting data directory", () => {
  const root = mkdtempSync(join(tmpdir(), "kosmora-recovery-test-"));
  try {
    requireEmptyDirectory(root);
    writeFileSync(join(root, "existing.db"), "not a disposable target");
    assert.throws(() => requireEmptyDirectory(root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects changed artifact bytes and an invalid synthetic fixture identity", () => {
  const root = mkdtempSync(join(tmpdir(), "kosmora-recovery-test-"));
  try {
    const folder = join(root, "staging-restore-fixture");
    mkdirSync(folder);
    const bytes = Buffer.from([0, 255, 17, 128, 42, 0, 99]);
    const proof = {
      format: "kosmora.synthetic-staging-recovery-fixture.v1",
      team_scope: "org-draft-v1:" + "a".repeat(64),
      artifact_sha256: createHash("sha256").update(bytes).digest("hex")
    };
    writeFileSync(join(folder, "fixture.bin"), bytes);
    writeFileSync(join(folder, "proof.json"), JSON.stringify(proof));
    assert.deepEqual(readFixtureProof(root), proof);
    writeFileSync(join(folder, "fixture.bin"), "corrupted");
    assert.throws(() => readFixtureProof(root));
    writeFileSync(join(folder, "fixture.bin"), bytes);
    writeFileSync(join(folder, "proof.json"), JSON.stringify({ ...proof, team_scope: "wrong" }));
    assert.throws(() => readFixtureProof(root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
