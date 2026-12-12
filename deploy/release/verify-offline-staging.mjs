import assert from "node:assert/strict";

/** Validate the resolved standalone staging Compose model before any up command.
 * This is a structural guard, not a Docker or production attestation.
 */
export function verifyOfflineStaging(config, image, project) {
  assert.match(image, /^sha256:[a-f0-9]{64}$/u);
  assert.match(project, /^kosmora-staging-[a-z0-9]{8,32}$/u);
  assert.equal(config.name, project);
  assert.deepEqual(Object.keys(config.services).sort(), ["api", "web"]);
  assert.deepEqual(Object.keys(config.networks), ["offline"]);
  assert.deepEqual(Object.keys(config.volumes), ["staging_data"]);
  assert.equal(config.networks.offline.internal, true);
  assert.equal(config.networks.offline.name, project + "_offline");
  assert.equal(config.volumes.staging_data.name, project + "_staging_data");
  for (const resource of [config.networks.offline, config.volumes.staging_data]) {
    assert.ok(!resource.external && !resource.driver_opts);
  }
  for (const service of Object.values(config.services)) {
    assert.equal(service.image, image);
    assert.equal(service.pull_policy, "never");
    assert.equal(service.restart, "no");
    for (const key of [
      "ports",
      "env_file",
      "secrets",
      "configs",
      "devices",
      "privileged",
      "build",
      "container_name",
      "extra_hosts",
      "volumes_from",
      "pid",
      "ipc"
    ])
      assert.ok(!service[key], "STAGING_FORBIDDEN_" + key.toUpperCase());
  }
  const { api, web } = config.services;
  assert.ok(!api.network_mode);
  assert.deepEqual(Object.keys(api.networks), ["offline"]);
  assert.equal(web.network_mode, "service:api");
  assert.ok(!web.networks && !web.volumes);
  assert.equal(api.volumes.length, 1);
  const mount = api.volumes[0];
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
