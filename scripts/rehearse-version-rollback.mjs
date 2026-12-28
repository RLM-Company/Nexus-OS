import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync
} from "node:fs";
import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const candidateRoot = resolve(import.meta.dirname, "..");
// --import resolves ESM specifiers. A Windows drive letter is not a URL scheme.
export const rollbackPreload = new URL("rehearsal-api-attestation.mjs", import.meta.url).href;
const owner = "rehearsal-owner";
const editor = "rehearsal-editor";
const outsider = "rehearsal-outsider";
const csv = "supplier-comparison.csv";
const journal = "packages/db/migrations/meta/_journal.json";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fileHash = (file) => hash(readFileSync(file));
const tokens = new Map();

async function reserve(port) {
  const listener = createServer().listen(port, "127.0.0.1");
  await once(listener, "listening");
  const actual = listener.address().port;
  await new Promise((done, fail) => listener.close((error) => (error ? fail(error) : done())));
  return actual;
}

function readDb(file, operation, readOnly = true) {
  const db = new DatabaseSync(file, { readOnly });
  try {
    return operation(db);
  } finally {
    db.close();
  }
}

function inspect(file) {
  assert.ok(existsSync(file), "SQLite copy is missing");
  return readDb(file, (db) => {
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    return db.prepare("SELECT hash, created_at FROM __drizzle_migrations ORDER BY id").all();
  });
}

function snapshot(source, target) {
  assert.ok(!existsSync(target), "SQLite snapshot already exists");
  readDb(source, (db) => db.prepare("VACUUM INTO ?").run(target), false);
  return { file: target, sha256: fileHash(target), migrations: inspect(target) };
}

function build(root) {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  assert.equal(
    git("status", "--porcelain", "--untracked-files=no", "--", "apps/api", "packages"),
    ""
  );
  const entries = JSON.parse(readFileSync(join(root, journal), "utf8")).entries;
  const dist = join(root, "apps/api/dist");
  const files = readdirSync(dist, { recursive: true })
    .filter((file) => file.endsWith(".js"))
    .sort();
  assert.ok(files.includes("server.js"), "Build the API in both worktrees first");
  return {
    root,
    sha: git("rev-parse", "HEAD"),
    dist_sha256: hash(JSON.stringify(files.map((file) => [file, fileHash(join(dist, file))]))),
    migration_count: entries.length,
    expected_ledger: entries.map(({ tag, when }) => ({
      hash: fileHash(join(root, "packages/db/migrations", tag + ".sql")),
      created_at: when
    })),
    last_migration: entries.at(-1).tag
  };
}

function controlledEnv(file, port, output) {
  // Start without provider secrets, registries, persistent media or other inherited configuration.
  const inherited = Object.fromEntries(
    ["PATH", "SystemRoot", "WINDIR", "ComSpec", "TMP", "TEMP", "TMPDIR"].flatMap((key) =>
      process.env[key] ? [[key, process.env[key]]] : []
    )
  );
  return {
    ...inherited,
    NODE_ENV: "production",
    DATABASE_URL: `file:${file}`,
    API_HOST: "127.0.0.1",
    API_PORT: String(port),
    WEB_ORIGIN: "http://127.0.0.1:3181",
    MODEL_PROVIDER: "mock",
    MODEL_PROVIDER_ID: "mock",
    KOSMORA_MEDIA_PAID_ENABLED: "false",
    KOSMORA_MEDIA_DIR: join(output, "media")
  };
}

function migrate(version, env) {
  execFileSync(process.execPath, ["packages/db/dist/migrate.js"], {
    cwd: version.root,
    env,
    stdio: "pipe",
    timeout: 30_000
  });
}

async function start(version, file, port, output, saveChild) {
  await reserve(port);
  assert.deepEqual(
    inspect(file).map((row) => ({ ...row })),
    version.expected_ledger
  );
  const challenge = randomUUID();
  const child = spawn(process.execPath, ["--import", rollbackPreload, "apps/api/dist/server.js"], {
    cwd: version.root,
    env: { ...controlledEnv(file, port, output), KOSMORA_REHEARSAL_CHALLENGE: challenge },
    stdio: "ignore"
  });
  const exited = once(child, "exit");
  saveChild({ child, exited });
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 18000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw Error(`API_EXIT_BEFORE_HEALTH: ${child.exitCode ?? child.signalCode}`);
    const response = await fetch(url + "/api/v1/health", {
      headers: { "x-kosmora-rehearsal-challenge": challenge },
      signal: AbortSignal.timeout(1000),
      redirect: "error"
    }).catch(() => null);
    if (response?.ok) {
      assert.equal(
        response.headers.get("x-kosmora-rehearsal-process"),
        `${child.pid}:${challenge}`
      );
      const health = await response.json();
      assert.equal(health.database, "ok");
      return { url, pid: child.pid, sha: version.sha, build_sha256: version.dist_sha256 };
    }
    await delay(150);
  }
  throw Error("API_HEALTH_TIMEOUT");
}

async function stop(process) {
  if (!process) return;
  const { child, exited } = process;
  const force = setTimeout(() => child.kill("SIGKILL"), 3000);
  try {
    child.kill("SIGTERM");
    await exited;
  } finally {
    clearTimeout(force);
  }
}

async function request(api, method, path, { actor = owner, body, status = 200 } = {}) {
  const response = await fetch(api.url + "/api/v1" + path, {
    method,
    headers: {
      authorization: `Bearer ${tokens.get(actor)}`,
      ...(body === undefined ? {} : { "content-type": "application/json" })
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
    redirect: "error"
  });
  assert.equal(response.status, status, `${method} ${path}`);
  return response;
}
const json = async (...input) => (await request(...input)).json();

async function createWork(api, projectPath, label) {
  const item = { itemId: "00123", label, quantity: 1, unit: "шт" };
  const chat = await json(api, "POST", "/chats", {
    status: 201,
    body: {
      initial_message: JSON.stringify({
        requirements: [item],
        offers: ["Альфа", "Бета"].map((supplier, index) => ({
          supplier,
          currency: "RUB",
          lines: [{ itemId: item.itemId, quantity: 1, unit: "шт", unitPrice: 19700 + index }]
        }))
      }),
      client_message_id: randomUUID()
    }
  });
  const source = `/chats/${chat.chat.id}`;
  const message = chat.user_message.id;
  const work = await json(api, "POST", projectPath + "/work/supplier-handoff", {
    status: 201,
    body: {
      client_request_id: randomUUID(),
      chat_id: chat.chat.id,
      message_id: message,
      attachment_indexes: [],
      materials_version: 0
    }
  });
  const workPath = projectPath + "/work/" + work.id;
  for (let i = 0; i < 80; i++) {
    const current = await json(api, "GET", workPath);
    if (current.status === "completed") return { source, message, workPath, id: work.id };
    if (["blocked", "failed", "cancelled", "awaiting_approval"].includes(current.status))
      throw Error(`WORK_${current.status}: ${current.error_code ?? "NO_ERROR_CODE"}`);
    await delay(150);
  }
  throw Error("WORK_COMPLETION_TIMEOUT");
}

async function readProduct(api, meta, actor = editor) {
  const delivery = meta.workPath + "/supplier-delivery";
  const receipt = await json(api, "GET", delivery, { actor });
  assert.equal(receipt.can_accept, true);
  assert.ok(receipt.accepted_at);
  const bytes = Buffer.from(
    await (await request(api, "GET", delivery + "/files/" + csv, { actor })).arrayBuffer()
  );
  await request(api, "GET", delivery + "/files/" + csv, { actor: outsider, status: 404 });
  const chat = await json(api, "GET", meta.source);
  assert.ok(chat.messages.some((message) => message.id === meta.message));
  return {
    receipt_version: receipt.version,
    accepted_at: receipt.accepted_at,
    csv_sha256: hash(bytes)
  };
}

function readIndependent(file, meta) {
  return readDb(file, (db) => {
    const chat = db
      .prepare("SELECT content FROM general_chat_messages WHERE id=?")
      .get(meta.message);
    const role = db
      .prepare("SELECT role, status FROM project_members WHERE project_id=? AND account_id=?")
      .get(meta.project, editor);
    const work = JSON.parse(
      db.prepare("SELECT state_json FROM manager_work WHERE id=?").get(meta.id).state_json
    );
    const data = db
      .prepare("SELECT content FROM manager_work_files WHERE execution_id=? AND name=?")
      .get(meta.id, csv);
    const research = db
      .prepare("SELECT status, payload_json FROM research_v1_runs WHERE id=?")
      .get(meta.research);
    const integration = db
      .prepare(
        "SELECT service, revision, connection_id, status FROM kosmora_service_accounts WHERE project_id=?"
      )
      .get(meta.project);
    assert.deepEqual({ ...role }, { role: "editor", status: "active" });
    assert.equal(work.result_accepted_by, editor);
    assert.equal(work.status, "completed");
    assert.equal(research.status, "completed");
    assert.equal(integration.status, "connected");
    return {
      chat,
      role,
      work: { id: work.id, version: work.version, accepted_by: work.result_accepted_by },
      csv_sha256: hash(data.content),
      research,
      integration
    };
  });
}

export async function rehearseVersionRollback({ previousRoot, reportDir, requestedPort = 0 }) {
  assert.ok(Number.isInteger(requestedPort) && requestedPort >= 0 && requestedPort <= 65535);
  const output = reportDir
    ? resolve(reportDir)
    : mkdtempSync(join(tmpdir(), "kosmora-version-rollback-"));
  mkdirSync(output, { recursive: true });
  assert.equal(readdirSync(output).length, 0, "Use a new report directory");
  const report = { format: "kosmora-version-rollback-v1", status: "running", stages: [] };
  const manifest = join(output, "rollback.json");
  const persist = () => writeFileSync(manifest, JSON.stringify(report, null, 2) + "\n");
  const step = (stage, detail = {}) => {
    report.stages.push({ stage, ...detail });
    persist();
  };
  let running;
  const launch = async (version, file, port) => {
    const { url, ...proven } = await start(
      version,
      file,
      port,
      output,
      (child) => (running = child)
    );
    step("health-proven", proven);
    return { url, ...proven };
  };
  const halt = async () => {
    await stop(running);
    running = undefined;
  };
  try {
    step("prepare");
    const port = await reserve(requestedPort);
    const previous = build(resolve(previousRoot));
    const candidate = build(candidateRoot);
    assert.notEqual(previous.sha, candidate.sha, "Two different source commits are required");
    assert.notEqual(
      previous.dist_sha256,
      candidate.dist_sha256,
      "Two different API builds are required"
    );
    const buildEvidence = ({ expected_ledger: _expected, ...version }) => version;
    report.builds = { previous: buildEvidence(previous), candidate: buildEvidence(candidate) };
    const installed = join(output, "baseline-work.sqlite");
    const candidateFile = join(output, "candidate-work.sqlite");
    const restored = join(output, "restored-work.sqlite");
    const oldSnapshot = join(output, "before-upgrade.sqlite");
    const newSnapshot = join(output, "after-upgrade.sqlite");

    step("seed-previous");
    migrate(previous, controlledEnv(installed, port, output));
    assert.equal(inspect(installed).length, previous.migration_count);
    const { IdentityStore } = await import(
      pathToFileURL(join(previous.root, "packages/db/dist/index.js"))
    );
    readDb(
      installed,
      (db) => {
        const identity = new IdentityStore(db);
        for (const actor of [owner, editor, outsider]) {
          identity.registerActor(actor, actor, "owner");
          const session = identity.issueSession({
            ownerId: actor,
            actorId: actor,
            assurance: "mfa",
            ttlMs: 3600000
          });
          tokens.set(actor, session.token);
        }
      },
      false
    );
    const oldApi = await launch(previous, installed, port);
    const { project } = await json(oldApi, "POST", "/projects/empty", {
      status: 201,
      body: { title: "Синтетическая репетиция", client_project_id: randomUUID() }
    });
    const projectPath = "/projects/" + project.id;
    await json(oldApi, "PUT", projectPath + "/autonomy-profile", {
      body: { base_level: "A2", expected_version: 1, overrides: [] }
    });
    await json(oldApi, "POST", projectPath + "/members/invite", {
      body: { account_id: editor, role: "editor" }
    });
    await json(oldApi, "POST", projectPath + "/members/accept", { actor: editor });
    const old = {
      ...(await createWork(oldApi, projectPath, "До обновления")),
      project: project.id
    };
    const delivery = old.workPath + "/supplier-delivery";
    const receipt = await json(oldApi, "GET", delivery, { actor: editor });
    await json(oldApi, "POST", delivery + "/accept", {
      actor: editor,
      body: { expected_version: receipt.version }
    });
    const reference = await readProduct(oldApi, old);
    const bytes = Buffer.from(
      await (
        await request(oldApi, "GET", delivery + "/files/" + csv, { actor: editor })
      ).arrayBuffer()
    );
    writeFileSync(join(output, "before-upgrade.csv"), bytes);
    await halt();

    const { ResearchStore } = await import(
      pathToFileURL(join(previous.root, "apps/api/dist/research/research-store.js"))
    );
    old.research = readDb(
      installed,
      (db) => {
        const store = new ResearchStore(db);
        const run = store.create(owner, owner, project.id, "Синтетический отчёт");
        store.update(run.id, owner, ["queued"], (record) => {
          record.status = "completed";
          record.stage = "Синтетический результат сохранён";
          record.answer = {
            summary: [{ text: "Синтетический вывод для сверки выгрузки.", citations: [] }],
            disagreements: [],
            gaps: ["Исходники намеренно синтетические."]
          };
        });
        db.prepare(
          `INSERT INTO kosmora_service_accounts
          (owner_id,project_id,service,revision,connection_id,grant_version,status,updated_at)
          VALUES (?,?,'gmail',1,'rehearsal-integration',1,'connected',?)`
        ).run(owner, project.id, new Date().toISOString());
        return run.id;
      },
      false
    );
    const state = readIndependent(installed, old);
    const { researchMarkdown } = await import(
      pathToFileURL(join(previous.root, "packages/core/dist/index.js"))
    );
    const researchExport = researchMarkdown(JSON.parse(state.research.payload_json));
    const researchSha = hash(researchExport);
    writeFileSync(join(output, "before-upgrade-research.md"), researchExport);
    const checkResearch = async (api, versionRoot) => {
      const route = "/research/" + old.research;
      assert.equal((await json(api, "GET", route)).id, old.research);
      // Export formatting may evolve between builds (for example citation anchors).
      // Stored research bytes are independently compared above; each API must render
      // that unchanged payload with its own versioned exporter.
      const { researchMarkdown: exportMarkdown } = await import(
        pathToFileURL(join(versionRoot, "packages/core/dist/index.js"))
      );
      assert.equal(
        hash(await (await request(api, "GET", route + "/export/md")).text()),
        hash(exportMarkdown(JSON.parse(state.research.payload_json)))
      );
      await request(api, "GET", route, { actor: outsider, status: 404 });
    };
    report.baseline = {
      ...old,
      ...reference,
      research_sha256: researchSha,
      snapshot: snapshot(installed, oldSnapshot)
    };
    assert.equal(state.csv_sha256, reference.csv_sha256);

    step("upgrade-copy");
    copyFileSync(oldSnapshot, candidateFile);
    migrate(candidate, controlledEnv(candidateFile, port, output));
    const migrated = inspect(candidateFile);
    migrate(candidate, controlledEnv(candidateFile, port, output));
    assert.deepEqual(inspect(candidateFile), migrated);
    assert.deepEqual(readIndependent(candidateFile, old), state);
    const newApi = await launch(candidate, candidateFile, port);
    assert.notEqual(newApi.pid, oldApi.pid);
    assert.deepEqual(await readProduct(newApi, old), reference);
    await checkResearch(newApi, candidate.root);
    const added = await createWork(newApi, projectPath, "После обновления");
    const addedRoute = added.workPath + "/supplier-delivery";
    const addedReceipt = await json(newApi, "GET", addedRoute, { actor: editor });
    await json(newApi, "POST", addedRoute + "/accept", {
      actor: editor,
      body: { expected_version: addedReceipt.version }
    });
    const addedMetadata = await readProduct(newApi, added);
    assert.notEqual(addedMetadata.csv_sha256, reference.csv_sha256);
    writeFileSync(
      join(output, "after-upgrade.csv"),
      Buffer.from(
        await (
          await request(newApi, "GET", addedRoute + "/files/" + csv, { actor: editor })
        ).arrayBuffer()
      )
    );
    await halt();
    report.new_records = {
      ...added,
      ...addedMetadata,
      snapshot: snapshot(candidateFile, newSnapshot)
    };
    assert.equal(
      readDb(
        newSnapshot,
        (db) =>
          db.prepare("SELECT count(*) AS total FROM manager_work WHERE id=?").get(added.id).total
      ),
      1
    );

    step("restore-compatible-copy");
    copyFileSync(oldSnapshot, restored);
    assert.equal(fileHash(restored), report.baseline.snapshot.sha256);
    assert.deepEqual(inspect(restored), report.baseline.snapshot.migrations);
    const restoredApi = await launch(previous, restored, port);
    assert.notEqual(restoredApi.pid, newApi.pid);
    assert.equal(restoredApi.build_sha256, oldApi.build_sha256);
    assert.deepEqual(await readProduct(restoredApi, old), reference);
    await checkResearch(restoredApi, previous.root);
    await request(restoredApi, "GET", added.workPath, { status: 404 });
    await halt();
    assert.deepEqual(readIndependent(restored, old), state);
    assert.equal(fileHash(newSnapshot), report.new_records.snapshot.sha256);
    report.rollback = { restored_old_records: true, new_records_in_forward_snapshot: true };

    step("refuse-unsafe-starts");
    const corrupt = join(output, "corrupt.sqlite");
    writeFileSync(corrupt, "not a SQLite database");
    await assert.rejects(
      () =>
        start(previous, corrupt, port, output, () => {
          assert.fail("Corrupt copy spawned an API");
        }),
      /not a database/u
    );
    const listener = createHttpServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ status: "ok", database: "ok" }));
    }).listen(port, "127.0.0.1");
    await once(listener, "listening");
    try {
      const foreign = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
      assert.equal(foreign.status, 200);
      assert.equal(foreign.headers.get("x-kosmora-rehearsal-process"), null);
      await foreign.arrayBuffer();
      await assert.rejects(
        () =>
          start(previous, restored, port, output, () => {
            assert.fail("Occupied port spawned an API");
          }),
        { code: "EADDRINUSE" }
      );
    } finally {
      listener.close();
      await once(listener, "close");
    }
    report.guards = { corrupt_copy: "SQLITE_NOTADB", occupied_port: "EADDRINUSE" };
    report.status = "pass";
  } catch (error) {
    report.status = "error";
    report.error = error instanceof Error ? error.message : String(error);
    process.exitCode = 1;
  } finally {
    await halt();
    tokens.clear();
    persist();
    process.stdout.write(
      JSON.stringify({
        status: report.status,
        stage: report.stages.at(-1)?.stage,
        report: manifest,
        error: report.error
      }) + "\n"
    );
  }
}
