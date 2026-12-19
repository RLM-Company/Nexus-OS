import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  constants,
  copyFileSync,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from "node:fs";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { verifyBackup } from "./sqlite-backup.mjs";

const root = resolve(import.meta.dirname, "../..");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const inside = (parent, child) => {
  const rel = relative(parent, child);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
};
const readDatabase = (file, operation, immutable = false) => {
  const uri = pathToFileURL(file);
  if (immutable) uri.searchParams.set("immutable", "1");
  const db = new DatabaseSync(immutable ? uri.href : file, { readOnly: true, timeout: 5000 });
  try {
    return operation(db);
  } finally {
    db.close();
  }
};

export function recoveryEnvironment(database, port, directory, inherited = process.env) {
  const system = Object.fromEntries(
    ["PATH", "SystemRoot", "WINDIR", "ComSpec", "TMP", "TEMP", "TMPDIR"].flatMap((key) =>
      inherited[key] ? [[key, inherited[key]]] : []
    )
  );
  return {
    ...system,
    NODE_ENV: "production",
    DATABASE_URL: `file:${database}`,
    API_HOST: "127.0.0.1",
    API_PORT: String(port),
    WEB_ORIGIN: `http://127.0.0.1:${port}`,
    MODEL_PROVIDER: "mock",
    MODEL_PROVIDER_ID: "mock",
    MOCK_PROVIDER_MODE: "success",
    RUNTIME_EMERGENCY_STOP: "true",
    KOSMORA_AUTOMATION_TICK_MS: "0",
    KOSMORA_MEDIA_PAID_ENABLED: "false",
    KOSMORA_MEDIA_DIR: join(directory, "media"),
    LOG_LEVEL: "error",
    NODE_OPTIONS: "--max-old-space-size=384"
  };
}

export async function prepareRecoveryCopy(manifestPath, output) {
  const manifest = resolve(manifestPath);
  if (!lstatSync(manifest).isFile()) throw Error("RECOVERY_MANIFEST_NOT_REGULAR");
  const verified = await verifyBackup(manifest);
  const parent = realpathSync(dirname(resolve(output)));
  const destination = join(parent, resolve(output).split(/[\\/]/).at(-1));
  if (
    inside(realpathSync(dirname(manifest)), destination) ||
    inside(destination, realpathSync(dirname(manifest)))
  )
    throw Error("RECOVERY_PATHS_OVERLAP");
  if (existsSync(destination)) throw Error("RECOVERY_OUTPUT_EXISTS");
  readDatabase(
    verified.file,
    (db) => {
      if (db.prepare("PRAGMA foreign_key_check").all().length)
        throw Error("RECOVERY_FOREIGN_KEYS_INVALID");
    },
    true
  );
  mkdirSync(destination, { mode: 0o700 });
  const database = join(destination, "cosmora.db");
  copyFileSync(verified.file, database, constants.COPYFILE_EXCL);
  assert.equal(hash(readFileSync(database)), verified.sha256, "RECOVERY_COPY_HASH_MISMATCH");
  return {
    directory: destination,
    database,
    snapshot: { bytes: verified.bytes, sha256: verified.sha256, created_at: verified.created_at },
    original: verified.file
  };
}

export function recoveryReference(file, excludedOwner = null) {
  return readDatabase(file, (db) => {
    const workFiles = db
      .prepare(
        "SELECT w.id, w.project_id, w.owner_id, f.name, f.content FROM manager_work w JOIN manager_work_files f ON f.execution_id=w.id WHERE json_extract(w.state_json,'$.status')='completed' ORDER BY w.id,f.name LIMIT 100"
      )
      .all()
      .map(({ content, ...item }) => ({
        ...item,
        bytes: Buffer.byteLength(content),
        sha256: hash(content)
      }));
    const chats = db
      .prepare(
        "SELECT id,owner_id FROM general_chats WHERE id IN (SELECT chat_id FROM general_chat_messages WHERE role='assistant' AND status='completed') ORDER BY id LIMIT 20"
      )
      .all()
      .map((chat) => ({
        ...chat,
        messages: db
          .prepare(
            "SELECT id,role,content FROM general_chat_messages WHERE chat_id=? ORDER BY created_at,id"
          )
          .all(chat.id)
          .map(({ content, ...item }) => ({ ...item, sha256: hash(content) }))
      }));
    const missions = db
      .prepare(
        "SELECT mission_id,owner_id,state_json FROM stars_missions ORDER BY mission_id LIMIT 20"
      )
      .all()
      .map(({ state_json, ...item }) => ({ ...item, state: JSON.parse(state_json) }))
      .filter((item) => item.state.execution_acceptance && item.state.execution)
      .map((item) => {
        const row = db
          .prepare("SELECT state_json FROM work_dags WHERE id=?")
          .get(item.state.execution.graph_id);
        if (!row) throw Error("RECOVERY_STARS_GRAPH_MISSING");
        const graph = JSON.parse(row.state_json);
        return {
          ...item,
          artifacts: graph.nodes
            .filter((node) => node.status === "completed")
            .flatMap((node) => node.artifacts)
        };
      });
    const stableTables = [
      "manager_work",
      "manager_work_files",
      "general_chat_messages",
      "general_chat_runs",
      "general_chat_model_usage",
      "work_dags",
      "stars_missions"
    ];
    const stable = Object.fromEntries(
      stableTables.map((table) => {
        const filter =
          excludedOwner && table === "general_chat_messages"
            ? " WHERE owner_id<>?"
            : excludedOwner && ["general_chat_runs", "general_chat_model_usage"].includes(table)
              ? " WHERE chat_id NOT IN (SELECT id FROM general_chats WHERE owner_id=?)"
              : "";
        const rows = db
          .prepare(`SELECT * FROM ${table}${filter} ORDER BY rowid`)
          .all(...(filter ? [excludedOwner] : []));
        return [table, { rows: rows.length, sha256: hash(JSON.stringify(rows)) }];
      })
    );
    return { workFiles, chats, missions, stable };
  });
}

export function seedInterruptedChats(database, owner) {
  const timestamp = new Date().toISOString();
  const cases = ["running", "queued"].map((status) => ({
    status,
    chat: randomUUID(),
    run: randomUUID()
  }));
  const db = new DatabaseSync(database);
  try {
    db.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;");
    for (const item of cases) {
      db.prepare(
        "INSERT INTO general_chats(id,owner_id,title,created_at,updated_at) VALUES(?,?,?,?,?)"
      ).run(item.chat, owner, "Synthetic recovery queue probe", timestamp, timestamp);
      db.prepare(
        "INSERT INTO general_chat_runs(id,chat_id,status,created_at,updated_at) VALUES(?,?,?,?,?)"
      ).run(item.run, item.chat, item.status, timestamp, timestamp);
      // The runtime creates an assistant only after claiming a queued user turn.
      for (const role of item.status === "running" ? ["user", "assistant"] : ["user"]) {
        db.prepare(
          "INSERT INTO general_chat_messages(id,chat_id,owner_id,role,content_type,content,status,run_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)"
        ).run(
          randomUUID(),
          item.chat,
          owner,
          role,
          "text",
          role === "user" ? "Synthetic rehearsal; never execute" : "",
          role === "user" ? "completed" : item.status === "running" ? "streaming" : "pending",
          item.run,
          timestamp,
          timestamp
        );
      }
    }
    db.exec("COMMIT;");
  } catch (error) {
    db.exec("ROLLBACK;");
    throw error;
  } finally {
    db.close();
  }
  return cases;
}

export function checkInterruptedChats(database, cases) {
  return readDatabase(database, (db) => {
    for (const item of cases) {
      const run = db.prepare("SELECT status FROM general_chat_runs WHERE id=?").get(item.run);
      assert.ok(
        run &&
          (item.status === "running"
            ? run.status === "failed"
            : ["queued", "failed", "cancelled"].includes(run.status)),
        "RECOVERY_QUEUE_REPLAYED"
      );
      const messages = db
        .prepare("SELECT role,content,status,error_code FROM general_chat_messages WHERE run_id=?")
        .all(item.run);
      assert.equal(
        messages.filter((message) => message.role === "user").length,
        1,
        "RECOVERY_DUPLICATE_USER"
      );
      const assistants = messages.filter((message) => message.role === "assistant");
      const expectedAssistants = run.status === "queued" ? 0 : 1;
      assert.equal(assistants.length, expectedAssistants, "RECOVERY_DUPLICATE_ASSISTANT");
      if (assistants.length)
        assert.equal(assistants[0].content, "", "RECOVERY_QUEUE_GENERATED_CONTENT");
      if (item.status === "running")
        assert.equal(
          assistants[0].error_code,
          "INTERRUPTED_BY_RESTART",
          "RECOVERY_INTERRUPTION_LOST"
        );
      assert.equal(
        db.prepare("SELECT count(*) n FROM general_chat_model_usage WHERE run_id=?").get(item.run)
          .n,
        0,
        "RECOVERY_QUEUE_MODEL_USAGE_CREATED"
      );
    }
    return {
      synthetic_cases: cases.length,
      interrupted_preserved: true,
      automatic_replay: false,
      new_model_usage_rows: 0
    };
  });
}

async function unusedPort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((done, reject) => server.close((error) => (error ? reject(error) : done())));
  return port;
}

async function stop(runtime, crash = false) {
  if (!runtime || runtime.child.exitCode !== null || runtime.child.signalCode !== null) return;
  const timer = setTimeout(() => runtime.child.kill("SIGKILL"), 5000);
  try {
    runtime.child.kill(crash ? "SIGKILL" : "SIGTERM");
    await runtime.exited;
  } finally {
    clearTimeout(timer);
  }
}

async function start(copy, port, token, onStart) {
  const challenge = randomUUID();
  const log = createWriteStream(join(copy.directory, "api-private.log"), {
    flags: "a",
    mode: 0o600
  });
  const child = spawn(
    process.execPath,
    [
      "--import",
      join(root, "scripts/rehearsal-api-attestation.mjs"),
      join(root, "apps/api/dist/server.js")
    ],
    {
      cwd: root,
      env: {
        ...recoveryEnvironment(copy.database, port, copy.directory),
        KOSMORA_REHEARSAL_CHALLENGE: challenge
      },
      stdio: ["ignore", "pipe", "pipe"]
    }
  );
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  child.once("close", () => log.end());
  const runtime = { child, exited: once(child, "exit"), origin: `http://127.0.0.1:${port}` };
  onStart(runtime);
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw Error("RECOVERY_API_EXIT_BEFORE_HEALTH");
    const response = await fetch(runtime.origin + "/api/v1/health", {
      headers: { authorization: `Bearer ${token}`, "x-kosmora-rehearsal-challenge": challenge },
      signal: AbortSignal.timeout(1000),
      redirect: "error"
    }).catch(() => null);
    if (response?.ok) {
      assert.equal(
        response.headers.get("x-kosmora-rehearsal-process"),
        `${child.pid}:${challenge}`,
        "RECOVERY_FOREIGN_HEALTH_RESPONSE"
      );
      assert.equal((await response.json()).database, "ok", "RECOVERY_DATABASE_UNHEALTHY");
      return runtime;
    }
    await delay(100);
  }
  throw Error("RECOVERY_HEALTH_TIMEOUT");
}

export async function rehearseSnapshot({ manifest, output }) {
  if (!existsSync(join(root, "apps/api/dist/server.js"))) throw Error("RECOVERY_BUILD_API_FIRST");
  const copy = await prepareRecoveryCopy(manifest, output);
  const reference = recoveryReference(copy.database);
  if (!reference.workFiles.length) throw Error("RECOVERY_NO_COMPLETED_WORK_TO_VERIFY");
  const owners = [
    ...new Set(
      [...reference.workFiles, ...reference.chats, ...reference.missions].map(
        (item) => item.owner_id
      )
    )
  ];
  const { IdentityStore } = await import(pathToFileURL(join(root, "packages/db/dist/index.js")));
  const tokens = new Map();
  const outsider = `recovery-outsider-${randomUUID()}`;
  const db = new DatabaseSync(copy.database);
  try {
    const identity = new IdentityStore(db);
    for (const owner of [...owners, outsider]) {
      identity.revokeAllOwnerSessions(owner, "system:restore-rehearsal", "isolated-copy-only");
      identity.registerActor(owner, owner, "owner");
      tokens.set(
        owner,
        identity.issueSession({ ownerId: owner, actorId: owner, assurance: "mfa", ttlMs: 600000 })
          .token
      );
    }
  } finally {
    db.close();
  }
  const interrupted = seedInterruptedChats(copy.database, outsider);
  const report = {
    format: "kosmora.snapshot-restore-rehearsal.v1",
    status: "running",
    scope: "sqlite-backed-product-results",
    external_files_and_external_keys:
      "not included; use a continuity bundle and restore configuration separately",
    snapshot: copy.snapshot,
    model_provider: "mock",
    runtime_emergency_stop: true,
    automation_timer: false,
    phases: []
  };
  const persist = () =>
    writeFileSync(
      join(copy.directory, "recovery-report.json"),
      JSON.stringify(report, null, 2) + "\n",
      { mode: 0o600 }
    );
  let runtime;
  try {
    const port = await unusedPort();
    for (const phase of ["restored-start", "after-sigkill", "after-graceful-restart"]) {
      report.stage = phase + ":start";
      runtime = await start(copy, port, tokens.get(owners[0]), (value) => {
        runtime = value;
      });
      const get = async (path, owner, status = 200) => {
        const response = await fetch(runtime.origin + "/api/v1" + path, {
          headers: { authorization: `Bearer ${tokens.get(owner)}` },
          signal: AbortSignal.timeout(8000),
          redirect: "error"
        });
        assert.equal(response.status, status, "RECOVERY_HTTP_STATUS_MISMATCH");
        return response;
      };
      const counts = {
        work_files: 0,
        chats: 0,
        chat_messages: 0,
        stars_missions: 0,
        stars_zips: 0,
        outsider_denials: 0
      };
      for (const item of reference.workFiles) {
        report.stage = phase + ":work-files";
        const route = `/projects/${encodeURIComponent(item.project_id)}/work/${encodeURIComponent(item.id)}/files/${encodeURIComponent(item.name)}`;
        const response = await get(route, item.owner_id);
        const bytes = Buffer.from(await response.arrayBuffer());
        assert.equal(bytes.length, item.bytes, "RECOVERY_WORK_SIZE_CHANGED");
        assert.equal(hash(bytes), item.sha256, "RECOVERY_WORK_CONTENT_CHANGED");
        await get(route, outsider, 404);
        counts.work_files++;
        counts.outsider_denials++;
      }
      for (const item of reference.chats) {
        report.stage = phase + ":chats";
        const route = `/chats/${encodeURIComponent(item.id)}`;
        const value = await (await get(route, item.owner_id)).json();
        const messages = value.messages
          .map(({ id, role, content }) => ({ id, role, sha256: hash(content) }))
          .sort((a, b) => a.id.localeCompare(b.id));
        assert.deepEqual(
          messages,
          [...item.messages].sort((a, b) => a.id.localeCompare(b.id)),
          "RECOVERY_CHAT_CHANGED"
        );
        await get(route, outsider, 404);
        counts.chats++;
        counts.chat_messages += messages.length;
        counts.outsider_denials++;
      }
      for (const item of reference.missions) {
        report.stage = phase + ":stars";
        const route = `/stars/missions/${encodeURIComponent(item.mission_id)}`;
        const value = await (await get(route, item.owner_id)).json();
        assert.deepEqual(
          value.execution_acceptance,
          item.state.execution_acceptance,
          "RECOVERY_STARS_ACCEPTANCE_CHANGED"
        );
        const zipRoute = `/projects/${encodeURIComponent(item.state.execution.project_id)}/work-dags/${encodeURIComponent(item.state.execution.graph_id)}/results.zip`;
        const zip = await get(zipRoute, item.owner_id);
        const bytes = Buffer.from(await zip.arrayBuffer());
        assert.equal(
          zip.headers.get("content-type"),
          "application/zip",
          "RECOVERY_ZIP_TYPE_CHANGED"
        );
        assert.ok(
          bytes.length > 22 && bytes.readUInt32LE(0) === 0x04034b50,
          "RECOVERY_INVALID_ZIP"
        );
        assert.ok(bytes.length <= 4_000_000, "RECOVERY_ZIP_TOO_LARGE");
        const require = createRequire(import.meta.url);
        const { unzipSync } = require(join(root, "apps/web/node_modules/fflate"));
        const unpacked = unzipSync(bytes, { filter: (file) => file.originalSize <= 4_000_000 });
        const manifest = JSON.parse(Buffer.from(unpacked["manifest.json"]).toString("utf8"));
        assert.equal(manifest.files.length, item.artifacts.length, "RECOVERY_ZIP_FILES_CHANGED");
        for (const artifact of item.artifacts) {
          const entry = manifest.files.find((file) => file.artifact_id === artifact.id);
          assert.ok(entry && unpacked[entry.path], "RECOVERY_ZIP_FILE_MISSING");
          const content = Buffer.from(unpacked[entry.path]);
          assert.equal(hash(content), artifact.sha256, "RECOVERY_ZIP_FILE_CHANGED");
          assert.equal(content.length, artifact.bytes, "RECOVERY_ZIP_FILE_SIZE_CHANGED");
        }
        await get(zipRoute, outsider, 404);
        counts.stars_missions++;
        counts.stars_zips++;
        counts.outsider_denials++;
      }
      if (phase === "after-graceful-restart") {
        report.stage = phase + ":bounded-read-load";
        const latencies = [];
        let next = 0,
          failed = false;
        const started = performance.now();
        const workers = await Promise.allSettled(
          Array.from({ length: 4 }, async () => {
            while (!failed && next < 100) {
              const index = next++;
              const item = reference.workFiles[index % reference.workFiles.length];
              const begin = performance.now();
              try {
                const route = `/projects/${encodeURIComponent(item.project_id)}/work/${encodeURIComponent(item.id)}/files/${encodeURIComponent(item.name)}`;
                const response = await get(route, item.owner_id);
                const bytes = Buffer.from(await response.arrayBuffer());
                assert.equal(hash(bytes), item.sha256, "RECOVERY_LOAD_FILE_CHANGED");
                latencies.push(performance.now() - begin);
              } catch {
                failed = true;
                throw Error("RECOVERY_READ_LOAD_FAILED");
              }
            }
          })
        );
        assert.ok(
          workers.every((worker) => worker.status === "fulfilled") && latencies.length === 100,
          "RECOVERY_READ_LOAD_FAILED"
        );
        latencies.sort((a, b) => a - b);
        report.read_load = {
          target: "isolated-loopback-restored-api",
          requests: 100,
          concurrency: 4,
          errors: 0,
          elapsed_ms: Math.round(performance.now() - started),
          p50_ms: Math.round(latencies[49]),
          p95_ms: Math.round(latencies[94]),
          max_ms: Math.round(latencies[99]),
          file_hashes_verified: true,
          paid_generation_capacity_tested: false
        };
      }
      report.stage = phase + ":queue";
      const queue = checkInterruptedChats(copy.database, interrupted);
      await stop(runtime, phase === "restored-start");
      runtime = null;
      report.stage = phase + ":stable-state";
      assert.deepEqual(
        recoveryReference(copy.database, outsider).stable,
        reference.stable,
        "RECOVERY_PRODUCT_STATE_CHANGED"
      );
      report.phases.push({
        phase,
        ...counts,
        stable_product_tables: true,
        queue,
        process_stop: phase === "restored-start" ? "SIGKILL" : "SIGTERM"
      });
      persist();
    }
    assert.equal(
      hash(readFileSync(copy.original)),
      copy.snapshot.sha256,
      "RECOVERY_SOURCE_BACKUP_MODIFIED"
    );
    readDatabase(copy.database, (database) => {
      assert.equal(database.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
      assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
    });
    report.status = "passed";
    report.source_backup_unchanged = true;
  } catch (error) {
    report.status = "failed";
    const code = error instanceof Error ? error.message.split("\n")[0] : "";
    report.error_code = /^RECOVERY_[A-Z_]+$/.test(code) ? code : "RECOVERY_UNEXPECTED_FAILURE";
    report.error = "RECOVERY_REHEARSAL_FAILED; inspect the private API log and rerun on a new copy";
    throw Error(report.error);
  } finally {
    await stop(runtime);
    tokens.clear();
    persist();
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== "--manifest" || args[2] !== "--output")
    throw Error(
      "Use restore-rehearsal.mjs --manifest <verified-sqlite-manifest> --output <new-private-directory>"
    );
  const result = await rehearseSnapshot({ manifest: args[1], output: args[3] });
  console.log(JSON.stringify(result));
}
