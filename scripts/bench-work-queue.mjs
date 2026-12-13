// Local synthetic SQLite only. Compare the exact pending SQL with and without
// the additive migration; do not touch an installed application's database.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";

const output = process.argv[2];
assert.ok(output, "Report path required");
const source = readFileSync("packages/db/src/manager-work-store.ts", "utf8");
const query = source.match(
  /\x60(SELECT w\.rowid AS queue_rowid, w\.state_json FROM manager_work w\n[\s\S]*?ORDER BY w\.rowid LIMIT 50)\x60/
)?.[1];
assert.ok(query, "Pending query not found");
const migration = readFileSync("packages/db/migrations/0122_work_queue_indexes.sql", "utf8");
function fixture(indexed, count) {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE manager_work(id TEXT PRIMARY KEY, project_id TEXT, owner_id TEXT, state_json TEXT);
    CREATE TABLE work_owner_fences(owner_id TEXT PRIMARY KEY, fenced INTEGER);
    CREATE TABLE kosmora_owner_data_lifecycle(owner_id TEXT PRIMARY KEY, state TEXT);
    CREATE TABLE work_project_controls(project_id TEXT PRIMARY KEY, owner_id TEXT, mode TEXT);
    CREATE TABLE work_dags(id TEXT PRIMARY KEY, project_id TEXT, owner_id TEXT, state_json TEXT);
    CREATE INDEX manager_work_project_fixture ON manager_work(project_id, owner_id);
    INSERT INTO work_owner_fences VALUES('fenced',1);
  `);
  const insert = db.prepare("INSERT INTO manager_work VALUES(?,?,?,?)");
  db.exec("BEGIN");
  for (let i = 0; i < count; i++) {
    const status = i % 100 === 0 ? "queued" : i % 100 === 1 ? "running" : "completed";
    const owner = i % 500 === 0 ? "fenced" : "owner";
    insert.run("w" + i, "p" + (i % 31), owner, JSON.stringify({ id: "w" + i, status }));
  }
  db.exec("COMMIT");
  if (indexed) db.exec(migration);
  return db;
}
const p = (values, fraction) => {
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(4));
};
const rows = [];
for (const count of [1000, 10000, 50000]) {
  const dbs = [fixture(false, count), fixture(true, count)];
  try {
    const statements = dbs.map((db) => db.prepare(query));
    const expected = statements[0].all(0, 2);
    assert.deepEqual(statements[1].all(0, 2), expected);
    const samples = [[], []];
    for (let round = -2; round < 12; round++) {
      for (const arm of round % 2 === 0 ? [0, 1] : [1, 0]) {
        const start = performance.now();
        for (let i = 0; i < 20; i++) statements[arm].all(0, 2);
        if (round >= 0) samples[arm].push((performance.now() - start) / 20);
      }
    }
    rows.push({
      records: count,
      matching_fifo_rows: expected.length,
      identical_rows: true,
      baseline: { p50_ms: p(samples[0], 0.5), p95_ms: p(samples[0], 0.95) },
      indexed: { p50_ms: p(samples[1], 0.5), p95_ms: p(samples[1], 0.95) },
      plans: dbs.map((db) =>
        db
          .prepare("EXPLAIN QUERY PLAN " + query)
          .all(0, 2)
          .map((row) => row.detail)
      )
    });
  } finally {
    for (const db of dbs) db.close();
  }
}
writeFileSync(
  output,
  JSON.stringify(
    {
      schema: "kosmora.queue-benchmark.v1",
      candidate_sha: process.env.GITHUB_SHA ?? null,
      synthetic: true,
      model_calls: 0,
      external_requests: 0,
      samples_per_arm: 12,
      scope:
        "In-memory first pending page SQL only, not owner-cap filtering, production load or write overhead",
      rows
    },
    null,
    2
  ) + "\n"
);
