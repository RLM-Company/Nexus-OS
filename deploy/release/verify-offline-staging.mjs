import assert from "node:assert/strict";

const onlyKeys = (value, allowed) => {
  for (const key of Object.keys(value))
    assert.ok(
      allowed.includes(key) || value[key] === null,
      "STAGING_UNEXPECTED_FIELD_" + key.toUpperCase()
    );
};

/** Validate the resolved standalone staging Compose model before any up command.
 * This is a structural guard, not a Docker or production attestation.
 */
export function verifyOfflineStaging(config, image, project) {
  assert.match(image, /^sha256:[a-f0-9]{64}$/u);
  assert.match(project, /^kosmora-staging-[a-z0-9]{8,32}$/u);
  onlyKeys(config, ["name", "services", "networks", "volumes"]);
  assert.equal(config.name, project);
  assert.deepEqual(Object.keys(config.services).sort(), ["api", "web"]);
  assert.deepEqual(Object.keys(config.networks), ["offline"]);
  assert.deepEqual(Object.keys(config.volumes), ["staging_data"]);
  assert.equal(config.networks.offline.internal, true);
  assert.equal(config.networks.offline.name, project + "_offline");
  assert.equal(config.volumes.staging_data.name, project + "_staging_data");
  onlyKeys(config.networks.offline, ["name", "internal", "driver", "external", "ipam"]);
  onlyKeys(config.volumes.staging_data, ["name", "driver", "external"]);
  onlyKeys(config.networks.offline.ipam ?? {}, []);
  assert.ok(!config.networks.offline.external && !config.volumes.staging_data.external);
  assert.ok(!config.networks.offline.driver || config.networks.offline.driver === "bridge");
  assert.ok(!config.volumes.staging_data.driver || config.volumes.staging_data.driver === "local");
  const common = ["image", "pull_policy", "restart", "command", "environment", "healthcheck"];
  const { api, web } = config.services;
  onlyKeys(api, [...common, "volumes", "networks"]);
  onlyKeys(web, [...common, "working_dir", "network_mode", "depends_on"]);
  for (const service of [api, web]) {
    assert.equal(service.image, image);
    assert.equal(service.pull_policy, "never");
    assert.equal(service.restart, "no");
    onlyKeys(service.healthcheck, ["test", "interval", "timeout", "retries", "start_period"]);
    assert.equal(service.healthcheck.interval, "10s");
    assert.equal(service.healthcheck.timeout, "5s");
    assert.equal(service.healthcheck.retries, 5);
    assert.equal(service.healthcheck.start_period, "30s");
  }
  assert.deepEqual(api.healthcheck.test, ["CMD", "node", "deploy/alpha/healthcheck.mjs", "api"]);
  assert.deepEqual(web.healthcheck.test, [
    "CMD",
    "node",
    "/app/deploy/alpha/healthcheck.mjs",
    "web"
  ]);
  assert.deepEqual(Object.keys(web.depends_on), ["api"]);
  onlyKeys(web.depends_on.api, ["condition", "required", "restart"]);
  assert.equal(web.depends_on.api.condition, "service_healthy");
  assert.notEqual(web.depends_on.api.required, false);
  assert.ok(!web.depends_on.api.restart);
  assert.ok(!api.network_mode);
  assert.deepEqual(Object.keys(api.networks), ["offline"]);
  onlyKeys(api.networks.offline ?? {}, []);
  assert.equal(web.network_mode, "service:api");
  assert.ok(!web.networks && !web.volumes);
  assert.equal(api.volumes.length, 1);
  const mount = api.volumes[0];
  onlyKeys(mount, ["type", "source", "target", "read_only", "volume"]);
  onlyKeys(mount.volume ?? {}, ["nocopy"]);
  assert.ok(!mount.volume?.nocopy);
  assert.equal(mount.type, "volume");
  assert.equal(mount.source, "staging_data");
  assert.equal(mount.target, "/var/lib/cosmora");
  assert.ok(!mount.bind && !mount.tmpfs && !mount.volume?.subpath);
  assert.ok(!mount.read_only);
  assert.deepEqual(api.environment, {
    NODE_ENV: "test",
    API_HOST: "0.0.0.0",
    API_PORT: "3100",
    WEB_ORIGIN: "http://127.0.0.1:3000",
    DATABASE_URL: "file:/var/lib/cosmora/staging.db",
    KOSMORA_MEDIA_DIR: "/var/lib/cosmora/media",
    MODEL_PROVIDER: "mock",
    MODEL_PROVIDER_ID: "mock",
    MODEL_FALLBACK_TO_MOCK: "false",
    RUNTIME_EMERGENCY_STOP: "true",
    NEXT_TELEMETRY_DISABLED: "1"
  });
  assert.deepEqual(web.environment, { NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" });
  assert.deepEqual(api.command, ["node", "apps/api/dist/server.js"]);
  assert.deepEqual(web.command, [
    "node",
    "node_modules/next/dist/bin/next",
    "start",
    "-H",
    "0.0.0.0",
    "-p",
    "3000"
  ]);
  assert.equal(web.working_dir, "/app/apps/web");
  return {
    structure_verified: true,
    production_deployed: false,
    live_provider_tested: false,
    deployment_authorized: false
  };
}
