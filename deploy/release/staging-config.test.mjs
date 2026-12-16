import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { verifyOfflineStaging } from "./verify-offline-staging.mjs";

const project = "kosmora-staging-fixture01";
const image = "sha256:" + "a".repeat(64);
const file = fileURLToPath(new URL("./compose.offline-staging.yaml", import.meta.url));

test("resolved Compose isolates volumes, networks, mock runtime and all credentials", () => {
  // Runs only in the dedicated Linux CI step. No image pull, daemon mutation or start.
  const config = JSON.parse(
    execFileSync("docker", ["compose", "-p", project, "-f", file, "config", "--format", "json"], {
      encoding: "utf8",
      env: { ...process.env, KOSMORA_STAGING_IMAGE: image }
    })
  );
  assert.equal(verifyOfflineStaging(config, image, project).deployment_authorized, false);
  for (const modify of [
    (x) => (x.services.api.environment.MODEL_API_KEY = "fixture"),
    (x) => (x.services.api.environment.KOSMORA_MEDIA_DIR = "/tmp/outside-volume"),
    (x) => (x.services.api.network_mode = "host"),
    (x) => (x.services.api.ports = [{ target: 3100, published: "3100" }]),
    (x) => (x.volumes.staging_data.name = "production"),
    (x) => (x.networks.offline.internal = false),
    (x) => (x.services.api.environment.RUNTIME_EMERGENCY_STOP = "false"),
    (x) => (x.services.api.entrypoint = ["sh", "-c", "exit 0"]),
    (x) => (x.services.api.cap_add = ["SYS_ADMIN"]),
    (x) => (x.services.web.security_opt = ["seccomp:unconfined"]),
    (x) => (x.services.web.healthcheck.test = ["CMD", "true"]),
    (x) => (x.networks.offline.driver = "host"),
    (x) => (x.volumes.staging_data.driver = "other"),
    (x) => (x.services.api.networks.offline = { aliases: ["other"] }),
    (x) => (x.services.api.volumes[0].volume = { subpath: "other" })
  ]) {
    const changed = structuredClone(config);
    modify(changed);
    assert.throws(() => verifyOfflineStaging(changed, image, project));
  }
});
