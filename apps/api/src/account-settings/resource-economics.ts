import type { DatabaseSync } from "node:sqlite";

type Currency = "RUB" | "USD";
const counter = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const money = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const currency = (value: unknown): value is Currency => value === "RUB" || value === "USD";
function add(a: number, b: number) {
  const result = a + b;
  if (!Number.isFinite(result) || result > Number.MAX_SAFE_INTEGER)
    throw Error("RESOURCE_COST_OVERFLOW");
  return result;
}
function snapshot<T>(sqlite: DatabaseSync, read: () => T): T {
  sqlite.exec("SAVEPOINT resource_cost_snapshot");
  try {
    const result = read();
    sqlite.exec("RELEASE resource_cost_snapshot");
    return result;
  } catch (error) {
    sqlite.exec("ROLLBACK TO resource_cost_snapshot; RELEASE resource_cost_snapshot");
    throw error;
  }
}

/** Retained graph attribution only. Checkpoints identify model runs, not prices.
 * Canonical usage supplies token and calculated cost evidence. This cannot
 * reconstruct deleted history, external tools or unrelated organization stages. */
export function graphModelEconomics(sqlite: DatabaseSync, owner: string, graphId: string) {
  return snapshot(sqlite, () => {
    const graph = sqlite
      .prepare(
        `SELECT d.project_id FROM work_dags d JOIN projects p ON p.id=d.project_id
          WHERE d.id=? AND d.owner_id=? AND p.owner_id=?`
      )
      .get(graphId, owner, owner) as { project_id: string } | undefined;
    if (!graph) return null;
    const rows = sqlite
      .prepare(
        `WITH linked AS (
          SELECT DISTINCT json_extract(c.state_json,'$.inflight_run_id') AS run_id
          FROM work_checkpoints c JOIN manager_work w ON w.id=c.work_id
          WHERE w.project_id=? AND w.owner_id=?
            AND json_extract(w.state_json,'$.dag_binding.graph_id')=?
            AND json_extract(w.state_json,'$.dag_binding.bound')=1
            AND json_extract(c.state_json,'$.inflight_run_id') IS NOT NULL
        )
        SELECT l.run_id,r.id AS verified_run_id,u.usage_id,u.status,
          u.actual_input_tokens,u.actual_output_tokens,u.calculated_cost_amount,u.currency
        FROM linked l LEFT JOIN runs r ON r.id=l.run_id AND r.project_id=?
        LEFT JOIN model_usage_ledger u ON u.run_id=r.id AND u.project_id=r.project_id`
      )
      .iterate(graph.project_id, owner, graphId, graph.project_id);
    const runs = new Set<string>();
    const totals = new Map<Currency, number>();
    let attempts = 0;
    let committed = 0;
    let input = 0;
    let output = 0;
    let unknownUsage = 0;
    let unknownCost = 0;
    let runsWithoutLedger = 0;
    let unresolvedRunReferences = 0;
    for (const raw of rows) {
      const row = raw as {
        run_id: string;
        verified_run_id: string | null;
        usage_id: string | null;
        status: string | null;
        actual_input_tokens: number | null;
        actual_output_tokens: number | null;
        calculated_cost_amount: number | null;
        currency: string | null;
      };
      // Missing runs and cross-project references are evidence gaps, not
      // zero-cost runs. Do not read or attribute another project's ledger.
      if (row.verified_run_id === null) {
        unresolvedRunReferences++;
        continue;
      }
      runs.add(row.run_id);
      if (row.usage_id === null) {
        runsWithoutLedger++;
        continue;
      }
      attempts++;
      if (row.status !== "committed") {
        unknownCost++;
        continue;
      }
      committed++;
      if (counter(row.actual_input_tokens) && counter(row.actual_output_tokens)) {
        input = add(input, row.actual_input_tokens);
        output = add(output, row.actual_output_tokens);
        if (money(row.calculated_cost_amount) && currency(row.currency))
          totals.set(row.currency, add(totals.get(row.currency) ?? 0, row.calculated_cost_amount));
        else unknownCost++;
      } else {
        unknownUsage++;
        unknownCost++;
      }
    }
    return {
      basis: "retained_bound_work_checkpoints" as const,
      complete_mission_coverage: false as const,
      provider_invoice_reconciled: false as const,
      linked_runs: runs.size,
      unresolved_run_references: unresolvedRunReferences,
      linked_runs_without_ledger: runsWithoutLedger,
      attempts,
      committed_attempts: committed,
      actual_input_tokens: input,
      actual_output_tokens: output,
      unknown_committed_usage: unknownUsage,
      attempts_without_confirmed_calculated_cost: unknownCost,
      known_calculated_costs: [...totals]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([currency, amount]) => ({ currency, amount }))
    };
  });
}

/** Media operation counts and historical admission quotes are separate from
 * actual billing. A cancelled operation can still have an admitted quote. */
export function studioMediaEconomics(sqlite: DatabaseSync, owner: string) {
  return snapshot(sqlite, () => {
    const rows = sqlite
      .prepare(
        `SELECT m.kind,m.status,s.currency,s.ceiling_micros
          FROM kosmora_media_usage m LEFT JOIN kosmora_spend_admissions s
            ON s.id=m.hold_id AND s.owner_id=m.owner_id
            AND s.run_id='media:'||m.operation_id AND s.attempt=1 AND s.stage='main'
            AND s.provider_id=m.provider_id AND s.model_id=m.model_id
            AND s.meter='media:'||m.kind AND s.units=1
          WHERE m.owner_id=? ORDER BY m.kind`
      )
      .iterate(owner);
    type Group = {
      kind: string;
      operations: number;
      committed: number;
      reserved: number;
      uncertain: number;
      cancelled: number;
      without_admission_quote: number;
      quotes: Map<Currency, number>;
    };
    const groups = new Map<string, Group>();
    for (const raw of rows) {
      const row = raw as {
        kind: string;
        status: "committed" | "reserved" | "uncertain" | "cancelled";
        currency: string | null;
        ceiling_micros: number | null;
      };
      const group = groups.get(row.kind) ?? {
        kind: row.kind,
        operations: 0,
        committed: 0,
        reserved: 0,
        uncertain: 0,
        cancelled: 0,
        without_admission_quote: 0,
        quotes: new Map<Currency, number>()
      };
      group.operations++;
      group[row.status]++;
      if (currency(row.currency) && counter(row.ceiling_micros))
        group.quotes.set(
          row.currency,
          add(group.quotes.get(row.currency) ?? 0, row.ceiling_micros)
        );
      else group.without_admission_quote++;
      groups.set(row.kind, group);
    }
    return {
      basis: "media_operations_and_prospective_quotes" as const,
      provider_invoice_reconciled: false as const,
      actual_cost_micros: null,
      covers_non_media_studio_tasks: false as const,
      kinds: [...groups.values()].map(({ quotes, ...group }) => ({
        ...group,
        admitted_quotes: [...quotes]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([currency, ceiling_micros]) => ({ currency, ceiling_micros }))
      }))
    };
  });
}

/** Hypothetical cloud resource model. Caller supplies every unit and rate.
 * This is not a provisioner, runtime meter, or a quote from a cloud provider. */
export type CloudResourceRow = {
  meter: "vcpu_seconds" | "memory_gib_seconds" | "storage_gib_hours";
  units: number;
  rate_micros_per_unit: number | null;
};
export function estimateCloudResources(
  currencyCode: Currency,
  workload: readonly CloudResourceRow[]
) {
  if (!currency(currencyCode) || workload.length > 32) throw Error("INVALID_CLOUD_SCENARIO");
  let known = 0n;
  let unknown = 0;
  const safe = (value: bigint) => {
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw Error("RESOURCE_COST_OVERFLOW");
    return Number(value);
  };
  const rows = workload.map((row) => {
    if (
      !["vcpu_seconds", "memory_gib_seconds", "storage_gib_hours"].includes(row.meter) ||
      !counter(row.units) ||
      (row.rate_micros_per_unit !== null && !counter(row.rate_micros_per_unit))
    )
      throw Error("INVALID_CLOUD_SCENARIO");
    if (row.rate_micros_per_unit === null && row.units > 0) {
      unknown++;
      return { ...row, estimated_micros: null };
    }
    const estimate = BigInt(row.units) * BigInt(row.rate_micros_per_unit ?? 0);
    known += estimate;
    return { ...row, estimated_micros: safe(estimate) };
  });
  return {
    currency: currencyCode,
    basis: "hypothetical_cloud_resources" as const,
    measured_runtime: false as const,
    invoice_reconciled: false as const,
    known_subtotal_micros: safe(known),
    unknown_rows: unknown,
    total_micros: unknown ? null : safe(known),
    rows
  };
}
