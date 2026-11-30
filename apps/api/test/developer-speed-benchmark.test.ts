import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelGateway } from "@cosmora/model-gateway";
import {
  openDatabase,
  runMigrations,
  DeveloperApiStore,
  EmergencyStopStore,
  ProjectStore
} from "@cosmora/db";
import { loadServerConfig } from "@cosmora/config";
import { buildApp } from "../src/app.js";
import { StaticIdentityResolver } from "../src/identity.js";
import { createDeveloperIdentityResolver } from "../src/developer-api/developer-key-resolver.js";
import { buildModelRuntime } from "../src/model-runtime.js";
import { AccountStore } from "../src/account-settings/account-store.js";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

describe("benchmark against the Developer API HTTP surface", () => {
  let db: ReturnType<typeof openDatabase>;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let store: DeveloperApiStore;
  let gateway: ModelGateway;

  beforeEach(async () => {
    db = openDatabase(":memory:");
    await runMigrations(db);
    store = new DeveloperApiStore(db.sqlite);
    const config = loadServerConfig({ NODE_ENV: "test", MOCK_PROVIDER_MODE: "success" });
    const runtime = await buildModelRuntime(config);
    gateway = runtime.gateway;
    app = buildApp({
      config,
      database: db,
      projectStore: new ProjectStore(db.sqlite),
      emergencyStopStore: new EmergencyStopStore(db.sqlite),
      accountStore: new AccountStore(db.sqlite),
      modelGateway: runtime.gateway,
      chat: runtime.chat,
      developerApiStore: store,
      identityResolver: createDeveloperIdentityResolver(
        store,
        new StaticIdentityResolver({
          owner_id: "owner-a",
          actor_id: "owner-actor-a",
          actor_kind: "owner",
          session_id: "owner-session",
          assurance: "local",
          authenticated_at: "2026-11-27T00:00:00.000Z",
          expires_at: "9999-12-31T23:59:59.999Z"
        })
      )
    });
  });
  afterEach(async () => {
    await app.close();
    db.close();
  });

  it("pairs baseline and fast across the actual streaming HTTP route", async () => {
    const key = store.issue("owner-a", ["chat.write"], 60_000);
    const objectives: Array<string | undefined> = [];
    const seen = new Set<string>();
    const fallback = gateway.stream.bind(gateway);
    const spy = vi.spyOn(gateway, "stream").mockImplementation(async function* (request, signal) {
      objectives.push(request.routing.optimize_for);
      seen.add(request.request_id);
      const prompt = String(request.messages[0]?.content);
      const text = prompt.includes("40+2")
        ? "42"
        : prompt.includes("A3")
          ? '{"action":"A3","allowed":false}'
          : prompt.includes("Alpha")
            ? "Gamma"
            : prompt.includes("measure")
              ? "run,verify,measure"
              : null;
      if (text === null) throw new Error("unexpected benchmark case");
      // Retain the actual gateway's terminal identity, timing, route and usage.
      // Replace its canned text only so the benchmark can grade synthetic prompts.
      for await (const event of fallback(request, signal)) {
        if (event.type === "text.delta") continue;
        if (event.type === "response.completed") yield { type: "text.delta", delta: text };
        yield event;
      }
    });
    try {
      const origin = await app.listen({ host: "127.0.0.1", port: 0 });
      const runner = fileURLToPath(
        new URL("../../../examples/kosmora-speed-bench.mjs", import.meta.url)
      );
      const { stdout } = await promisify(execFile)(process.execPath, [runner, "--live"], {
        env: {
          BENCH_KIND: "kosmora",
          BENCH_BASE_URL: origin,
          BENCH_API_KEY: key.token,
          BENCH_RUNS: "1",
          BENCH_TIMEOUT_MS: "2500"
        },
        timeout: 8000
      });
      const report = JSON.parse(stdout) as {
        rows: Array<{
          model: string;
          server_first_ms: number;
          server_total_ms: number;
          first_text_ms: number;
          total_ms: number;
        }>;
        results: Array<{ correct_complete: number }>;
        same_observed_model: boolean;
        paired_deltas: { paired_successes: number };
      };
      expect(report.rows).toHaveLength(8);
      expect(report.results.map((arm) => arm.correct_complete)).toEqual([4, 4]);
      expect(report.same_observed_model).toBe(true);
      expect(report.paired_deltas.paired_successes).toBe(4);
      expect(objectives).toEqual([
        "balanced",
        "latency",
        "latency",
        "balanced",
        "balanced",
        "latency",
        "latency",
        "balanced"
      ]);
      expect(seen.size).toBe(8);
      for (const row of report.rows) {
        expect(row.model).toBeTruthy();
        expect(row.server_first_ms).toBeGreaterThanOrEqual(0);
        expect(row.server_total_ms).toBeGreaterThanOrEqual(row.server_first_ms);
        expect(row.total_ms).toBeGreaterThanOrEqual(row.first_text_ms);
      }
    } finally {
      spy.mockRestore();
    }
  }, 12000);
});
