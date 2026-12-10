import test from "node:test";
import assert from "node:assert/strict";
import { readerContainerArgs } from "./runner.mjs";

test("document containers use immutable images, no mounts, network or privileges", () => {
  const args = readerContainerArgs(
    "sha256:" + "a".repeat(64),
    "kosmora-doc-reader-12345678-1234-1234-1234-123456789abc",
    "page",
    4,
    "b".repeat(64)
  );
  for (const required of [
    "--pull=never",
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--user=65534:65534",
    "--log-driver=none"
  ])
    assert.ok(args.includes(required));
  assert.ok(
    !args.some(
      (arg) =>
        arg.includes("/var/run/docker.sock") ||
        arg === "--privileged" ||
        arg === "--volume" ||
        arg === "--mount"
    )
  );
  assert.throws(() => readerContainerArgs("latest", "bad", "page", 1, "b".repeat(64)));
});
