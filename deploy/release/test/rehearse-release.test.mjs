import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { rollbackPreload } from "../../../scripts/rehearse-version-rollback.mjs";

test("the rollback child loads the attestation module by file URL from another working directory", () => {
  assert.equal(new URL(rollbackPreload).protocol, "file:");
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      rollbackPreload,
      "--input-type=module",
      "--eval",
      `import { hasSubscribers } from "node:diagnostics_channel";
       import assert from "node:assert/strict";
       assert.ok(hasSubscribers("http.server.request.start"));`
    ],
    { cwd: tmpdir(), encoding: "utf8", timeout: 10_000 }
  );
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
});

test("rehearsal rejects a wrong SHA before creating its evidence directory", () => {
  const script = fileURLToPath(new URL("../../../scripts/rehearse-release.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script, "--expected-sha", "0".repeat(40)], {
    encoding: "utf8",
    timeout: 10_000
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /checkout does not match expected SHA/u);
  assert.equal(result.stdout, "");
});

test("release rehearsal refuses a previously occupied loopback port before migration", async (t) => {
  const report = mkdtempSync(join(tmpdir(), "kosmora-rehearsal-guard-"));
  t.after(() => rmSync(report, { force: true, recursive: true }));
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");

  try {
    const { port } = listener.address();
    const script = fileURLToPath(new URL("../../../scripts/rehearse-release.mjs", import.meta.url));
    const result = spawnSync(
      process.execPath,
      [script, "--api-port", String(port), "--web-port", "0", "--report-dir", report],
      { encoding: "utf8", timeout: 10_000 }
    );
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1, result.stderr);
    const receipt = JSON.parse(readFileSync(join(report, "rehearsal.json"), "utf8"));
    assert.equal(receipt.status, "error");
    assert.equal(receipt.failed_stage, "prepare");
    assert.match(receipt.error, /EADDRINUSE/u);
    assert.deepEqual(
      receipt.stages.map(({ stage, state }) => ({ stage, state })),
      [{ stage: "prepare", state: "start" }]
    );
    assert.equal(listener.listening, true);
  } finally {
    listener.close();
    await once(listener, "close");
  }
});
