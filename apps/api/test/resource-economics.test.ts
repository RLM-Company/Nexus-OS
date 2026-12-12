import { expect, it } from "vitest";
import { ManagerWorkStore, openDatabase, ProjectStore, runMigrations } from "@cosmora/db";
import { AccountStore } from "../src/account-settings/account-store.js";
import { parseSpendPolicy } from "../src/account-settings/spend-policy.js";
import { AccountMediaBudget } from "../src/media/account-media-budget.js";
import {
  estimateCloudResources,
  graphModelEconomics,
  studioMediaEconomics
} from "../src/account-settings/resource-economics.js";

it("attributes each retained graph run once and excludes project chat and other owners", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const projects = new ProjectStore(db.sqlite);
    const work = new ManagerWorkStore(db.sqlite);
    const project = projects.createProject("Fixture", "p", "a");
    const graph = work.dag.create(project.project.id, "a", "a", {
      client_request_id: "graph",
      title: "Graph",
      nodes: [{ id: "n", title: "Node", goal: "Result", depends_on: [] }]
    });
    const child = work.create(
      project.project.id,
      "a",
      "a",
      {
        client_request_id: "child",
        goal: "Result",
        worker_role: "analyst",
        max_model_requests: 3,
        max_input_tokens: 32000,
        max_output_tokens: 6000
      },
      false,
      { graph_id: graph.id, node_id: "n", attempt: 1, bound: true }
    )!;
    const running = work.claim(child)!;
    const runId = work.createModelRun(running);
    const route = {
      attempt: 0,
      registry_version: "fixture",
      provider_id: "provider",
      model_id: "model",
      estimated_input_tokens: 20,
      max_output_tokens: 80,
      estimated_cost: { amount: 1, currency: "USD" as const }
    };
    for (const id of [runId, project.run.id]) {
      projects.reserveModelUsage(id, route, "a");
      projects.completeRun(
        id,
        "provider",
        "model",
        { inputTokens: 4, outputTokens: 5 },
        { attempt: 0, calculatedCost: { amount: 1, currency: "USD" } }
      );
    }
    const checkpoint = work.get(child.id, "a")!;
    work.save(checkpoint);
    expect(graphModelEconomics(db.sqlite, "a", graph.id)).toMatchObject({
      linked_runs: 1,
      attempts: 1,
      committed_attempts: 1,
      actual_input_tokens: 4,
      actual_output_tokens: 5,
      known_calculated_costs: [{ currency: "USD", amount: 1 }],
      complete_mission_coverage: false
    });
    // Historical or corrupt checkpoint references must not disappear as
    // apparently free work, and must never pull in another project's costs.
    const foreign = projects.createProject("Other", "foreign", "b");
    projects.reserveModelUsage(foreign.run.id, route, "b");
    projects.completeRun(
      foreign.run.id,
      "provider",
      "model",
      { inputTokens: 9, outputTokens: 10 },
      { attempt: 0, calculatedCost: { amount: 99, currency: "USD" } }
    );
    const insert = db.sqlite.prepare(
      "INSERT INTO work_checkpoints(work_id,version,state_json) VALUES(?,?,?)"
    );
    for (const [version, reference] of [
      [9001, "missing-run"],
      [9002, foreign.run.id],
      [9003, foreign.run.id]
    ] as const)
      insert.run(child.id, version, JSON.stringify({ ...checkpoint, inflight_run_id: reference }));
    expect(graphModelEconomics(db.sqlite, "a", graph.id)).toMatchObject({
      linked_runs: 1,
      unresolved_run_references: 2,
      linked_runs_without_ledger: 0,
      attempts: 1,
      known_calculated_costs: [{ currency: "USD", amount: 1 }]
    });
    expect(graphModelEconomics(db.sqlite, "b", graph.id)).toBeNull();
    expect(graphModelEconomics(db.sqlite, "a", "missing")).toBeNull();
  } finally {
    db.close();
  }
});

it("reports media operation quotes separately from actual costs and respects owner scope", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const policy = parseSpendPolicy(
      JSON.stringify({
        currency: "RUB",
        global_limit_micros: 10000,
        owner_limit_micros: 1000,
        run_limit_micros: 100,
        rates: [
          {
            provider: "fixture",
            model: "image",
            meter: "media:image",
            rate_micros: 25,
            verified_at: "2020-01-01T00:00:00Z",
            valid_until: "2099-01-01T00:00:00Z",
            reference: "synthetic"
          }
        ]
      })
    );
    const account = new AccountStore(db.sqlite, null, policy);
    account.migrate();
    const media = new AccountMediaBudget(account, "fixture");
    for (const [ownerId, operationId] of [
      ["a", "one"],
      ["a", "two"],
      ["b", "three"]
    ] as const)
      await media.reserve({ ownerId, operationId, kind: "image", model: "image" });
    await media.uncertain({
      ownerId: "a",
      operationId: "one",
      reason: "RESERVED_BEFORE_DISPATCH"
    });
    expect(studioMediaEconomics(db.sqlite, "a")).toMatchObject({
      actual_cost_micros: null,
      kinds: [
        {
          kind: "image",
          operations: 2,
          reserved: 1,
          cancelled: 1,
          admitted_quotes: [{ currency: "RUB", ceiling_micros: 50 }]
        }
      ]
    });
    expect(studioMediaEconomics(db.sqlite, "b").kinds[0]?.operations).toBe(1);
    expect(studioMediaEconomics(db.sqlite, "none").kinds).toEqual([]);
  } finally {
    db.close();
  }
});

it("keeps hypothetical cloud costs unknown without supplied rates", () => {
  expect(
    estimateCloudResources("RUB", [
      { meter: "vcpu_seconds", units: 60, rate_micros_per_unit: 3 },
      { meter: "memory_gib_seconds", units: 120, rate_micros_per_unit: null }
    ])
  ).toMatchObject({
    known_subtotal_micros: 180,
    unknown_rows: 1,
    total_micros: null,
    measured_runtime: false
  });
  expect(
    estimateCloudResources("USD", [
      { meter: "storage_gib_hours", units: 20, rate_micros_per_unit: 2 }
    ]).total_micros
  ).toBe(40);
  expect(() =>
    estimateCloudResources("RUB", [{ meter: "vcpu_seconds", units: -1, rate_micros_per_unit: 1 }])
  ).toThrow("INVALID_CLOUD_SCENARIO");
});
