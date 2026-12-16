import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  getStagingDaemonIdentity,
  inspectStagingTarget,
  parseAvailableMemory
} from "../staging-target-preflight.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const MiB = 1024 * 1024;
const project = "kosmora-staging-test0001";
const image = "sha256:" + "a".repeat(64);
const commit = "b".repeat(40);
const anchor = "c".repeat(64);
const resolved = () => ({
  name: project,
  networks: { offline: { name: project + "_offline", internal: true } },
  volumes: { staging_data: { name: project + "_staging_data" } },
  services: {
    api: {
      image,
      pull_policy: "never",
      restart: "no",
      command: ["node", "apps/api/dist/server.js"],
      environment: {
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
      },
      healthcheck: {
        test: ["CMD", "node", "deploy/alpha/healthcheck.mjs", "api"],
        interval: "10s",
        timeout: "5s",
        retries: 5,
        start_period: "30s"
      },
      networks: { offline: null },
      volumes: [{ type: "volume", source: "staging_data", target: "/var/lib/cosmora" }]
    },
    web: {
      image,
      pull_policy: "never",
      restart: "no",
      working_dir: "/app/apps/web",
      command: ["node", "node_modules/next/dist/bin/next", "start", "-H", "0.0.0.0", "-p", "3000"],
      network_mode: "service:api",
      depends_on: { api: { condition: "service_healthy" } },
      environment: { NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" },
      healthcheck: {
        test: ["CMD", "node", "/app/deploy/alpha/healthcheck.mjs", "web"],
        interval: "10s",
        timeout: "5s",
        retries: 5,
        start_period: "30s"
      }
    }
  }
});
const fixture = (t) => {
  const directory = mkdtempSync(join(tmpdir(), "kosmora-target-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let now = Date.parse("2026-12-12T21:00:00Z");
  const state = {
    id: "synthetic-staging-id",
    names: "",
    labels: "",
    available: 4096 * MiB,
    config: resolved(),
    calls: [],
    transferCalls: 0
  };
  const input = {
    project,
    transferDirectory: directory,
    commit,
    receiptSha256: anchor,
    productionDaemonFingerprint: hash("synthetic-production-id"),
    approvedTargetDaemonFingerprint: hash(state.id),
    isolatedTargetDeclared: true
  };
  const deps = {
    docker: (args, value) => {
      state.calls.push(args);
      if (args[0] === "info")
        return [state.id, "linux", "x86_64", 4, "/private/fixture/docker"]
          .map(JSON.stringify)
          .join("\n");
      if (args[0] === "compose") {
        assert.equal(value, image);
        assert.ok(args.includes("/dev/null"));
        assert.deepEqual(args.slice(-3), ["config", "--format", "json"]);
        return JSON.stringify(state.config);
      }
      assert.ok(["ps", "volume", "network"].includes(args[0]));
      assert.ok(args.includes("--filter") || args.includes("--format"));
      return args.includes("--filter") ? state.labels : state.names;
    },
    transfer: async (dir, sha, receipt) => {
      state.transferCalls++;
      assert.equal(dir, directory);
      assert.equal(sha, commit);
      assert.equal(receipt, anchor);
      return { image_id: image, image_bytes: 762_407_178, archive_bytes: 200 * MiB };
    },
    host: (daemon) => ({
      platform: daemon.platform,
      cpu_count: daemon.cpus,
      available_memory_bytes: state.available,
      docker_free_bytes: 11 * 1024 * MiB,
      archive_free_bytes: 11 * 1024 * MiB
    }),
    clock: () => now,
    wait: async (ms) => {
      now += ms;
    }
  };
  return { state, input, deps };
};

test("preflight observes distinct daemon, three samples and a safe resolved plan without writes", async (t) => {
  const { state, input, deps } = fixture(t);
  const identity = getStagingDaemonIdentity(deps.docker);
  assert.deepEqual(identity, {
    daemon_fingerprint: input.approvedTargetDaemonFingerprint,
    platform: "linux/amd64",
    cpu_count: 4
  });
  const result = await inspectStagingTarget(input, deps);
  assert.equal(result.readiness_inputs_passed, true);
  assert.equal(result.samples.length, 3);
  assert.equal(result.samples[2].at_ms - result.samples[0].at_ms, 60_000);
  assert.equal(result.image_loaded, false);
  assert.equal(result.deployment_authorized, false);
  assert.equal(result.physical_isolation_independently_verified, false);
  assert.ok(!JSON.stringify(result).includes("/private/"));
  assert.equal(state.transferCalls, 1);
});

test("production daemon and unexpected daemon refuse before archive or Compose access", async (t) => {
  const { state, input, deps } = fixture(t);
  state.id = "synthetic-production-id";
  await assert.rejects(inspectStagingTarget(input, deps), /STAGING_PRODUCTION_DAEMON_REFUSED/u);
  state.id = "other-daemon";
  await assert.rejects(inspectStagingTarget(input, deps), /STAGING_TARGET_DAEMON_MISMATCH/u);
  assert.equal(state.transferCalls, 0);
  assert.ok(state.calls.every((args) => args[0] === "info"));
});

test("refuses existing named or labelled project resources without deleting them", async (t) => {
  const { state, input, deps } = fixture(t);
  state.names = project + "_staging_data";
  await assert.rejects(inspectStagingTarget(input, deps), /STAGING_PROJECT_ALREADY_EXISTS/u);
  state.names = "";
  state.labels = "synthetic-existing-id";
  await assert.rejects(inspectStagingTarget(input, deps), /STAGING_PROJECT_ALREADY_EXISTS/u);
  assert.equal(state.transferCalls, 0);
});

test("daemon replacement during sampling prevents acceptance", async (t) => {
  const { state, input, deps } = fixture(t);
  const wait = deps.wait;
  deps.wait = async (ms) => {
    await wait(ms);
    state.id = "other-daemon";
  };
  await assert.rejects(inspectStagingTarget(input, deps), /STAGING_TARGET_DAEMON_MISMATCH/u);
});

test("low memory is a blocker; exposed port or external mount cannot pass", async (t) => {
  const { state, input, deps } = fixture(t);
  state.available = 1063 * MiB;
  const report = await inspectStagingTarget(input, deps);
  assert.deepEqual(report.capacity.blockers, ["LOW_MEMORY"]);
  assert.equal(report.readiness_inputs_passed, false);
  state.config.services.api.ports = [{ target: 3100, published: "3100" }];
  await assert.rejects(inspectStagingTarget(input, deps), /STAGING_UNEXPECTED_FIELD_PORTS/u);
});

test("preflight rejects missing media persistence or a path outside the approved volume", async (t) => {
  const { state, input, deps } = fixture(t);
  delete state.config.services.api.environment.KOSMORA_MEDIA_DIR;
  await assert.rejects(inspectStagingTarget(input, deps));
  state.config.services.api.environment.KOSMORA_MEDIA_DIR = "/tmp/outside-volume";
  await assert.rejects(inspectStagingTarget(input, deps));
});

test("memory parser uses MemAvailable, not total memory or swap", () => {
  assert.equal(
    parseAvailableMemory("MemTotal: 9000000 kB\nMemAvailable: 1000 kB\nSwapFree: 100000 kB\n"),
    1024000
  );
  assert.throws(() => parseAvailableMemory("MemFree: 1000 kB\n"), /STAGING_MEMORY_SAMPLE_INVALID/u);
  assert.throws(
    () => parseAvailableMemory("MemAvailable: 1 kB\nMemAvailable: 2 kB\n"),
    /STAGING_MEMORY_SAMPLE_INVALID/u
  );
});

test("refuses a project that appears while Compose resolves its plan", async (t) => {
  const { state, input, deps } = fixture(t);
  const docker = deps.docker;
  deps.docker = (args, ...rest) => {
    const value = docker(args, ...rest);
    if (args[0] === "compose") state.labels = "created-while-resolving";
    return value;
  };
  await assert.rejects(inspectStagingTarget(input, deps), /STAGING_PROJECT_ALREADY_EXISTS/u);
});
