import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { GeneralChatStore, ProjectStore, openDatabase, runMigrations } from "../../src/index.ts";

// Run from the repository root with the three reviewed commits fetched locally.
const refs = process.argv.slice(2);
assert.equal(refs.length, 4, "Pass BASE_SHA SERVICE_SHA FORK_SHA CANDIDATE_SHA");
assert(
  refs.every((ref) => /^[0-9a-f]{40}$/u.test(ref)),
  "Use full commit SHAs"
);
const root = mkdtempSync(join(tmpdir(), "service-fork-migrations-"));
const migrationsPath = "packages/db/migrations";
const ledger = "meta/_journal.json";
const folder = (name) => join(root, name);
const manifest = (name) => JSON.parse(readFileSync(join(folder(name), ledger), "utf8"));

function extract(name, ref) {
  const paths = execFileSync("git", ["ls-tree", "-r", "--name-only", ref, migrationsPath], {
    encoding: "utf8"
  })
    .trim()
    .split("\n");
  for (const path of paths) {
    const target = join(folder(name), path.slice(migrationsPath.length + 1));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, execFileSync("git", ["show", `${ref}:${path}`]));
  }
}

const owner = "fixture-owner";
function seed(sqlite, state) {
  const { project } = new ProjectStore(sqlite).createProject("Fixture", randomUUID(), owner);
  sqlite
    .prepare(
      "INSERT INTO kosmora_service_accounts(owner_id,project_id,service,grant_ciphertext,updated_at) VALUES (?,?,'gmail','sealed-fixture','2026-12-01')"
    )
    .run(owner, project.id);
  if (state === "service")
    sqlite
      .prepare(
        `INSERT INTO kosmora_service_write_operations
       (id,owner_id,project_id,service,request_id,connection_id,owner_epoch,argument_version,arguments_json,snapshot_json,status,created_at,updated_at)
       VALUES ('fixture-operation',?,?,'gmail','request','connection',1,2,'{}','{}','uncertain','2026-12-01','2026-12-01')`
      )
      .run(owner, project.id);
  if (state === "fork") {
    const chats = new GeneralChatStore(sqlite);
    const parent = chats.createChat("parent", randomUUID(), owner);
    const child = chats.createChat("child", randomUUID(), owner);
    sqlite
      .prepare(
        "INSERT INTO chat_branches(chat_id,parent_chat_id,root_chat_id,source_message_id,kind,request_digest) VALUES(?,?,?,(SELECT id FROM general_chat_messages WHERE chat_id=? LIMIT 1),'fork','fixture')"
      )
      .run(child.chat.id, parent.chat.id, parent.chat.id, parent.chat.id);
  }
}

const features = (sqlite) => [
  Boolean(
    sqlite
      .prepare("SELECT 1 FROM sqlite_schema WHERE name='kosmora_service_write_operations'")
      .get()
  ),
  Boolean(
    sqlite
      .prepare("SELECT 1 FROM sqlite_schema WHERE name='chat_branches' AND sql LIKE '%''fork''%'")
      .get()
  )
];

async function probe(target, start) {
  const db = openDatabase(":memory:");
  try {
    if (start !== "empty") {
      await runMigrations(db, folder(start));
      seed(db.sqlite, start);
    }
    await runMigrations(db, folder(target));
    const first = db.sqlite
      .prepare("SELECT hash,created_at FROM __drizzle_migrations ORDER BY id")
      .all();
    await runMigrations(db, folder(target));
    assert.deepEqual(
      db.sqlite.prepare("SELECT hash,created_at FROM __drizzle_migrations ORDER BY id").all(),
      first
    );
    assert.deepEqual(db.sqlite.prepare("PRAGMA foreign_key_check").all(), []);
    if (start !== "empty")
      assert.equal(
        db.sqlite
          .prepare("SELECT grant_ciphertext FROM kosmora_service_accounts WHERE owner_id=?")
          .get(owner).grant_ciphertext,
        "sealed-fixture"
      );
    if (start === "service")
      assert.equal(
        db.sqlite
          .prepare(
            "SELECT status FROM kosmora_service_write_operations WHERE id='fixture-operation'"
          )
          .get().status,
        "uncertain"
      );
    if (start === "fork")
      assert.equal(
        db.sqlite
          .prepare(
            "SELECT count(*) AS count FROM chat_branches WHERE kind='fork' AND request_digest='fixture'"
          )
          .get().count,
        1
      );
    return features(db.sqlite);
  } finally {
    db.close();
  }
}

try {
  ["base", "service", "fork", "candidate"].forEach((name, index) => extract(name, refs[index]));
  const [service, fork] = ["service", "fork"].map((name) => manifest(name).entries.at(-1));
  assert.equal(service.when, fork.when);
  const canonical = manifest("candidate").entries;
  const canonicalFork = canonical.find((entry) => entry.tag === "0087_chat_branch_fork");
  const canonicalService = canonical.find((entry) => entry.tag === "0088_service_write_operations");
  assert(canonicalFork && canonicalService && canonicalFork.when === service.when);
  assert(canonicalService.when > canonicalFork.when);
  assert.equal(
    createHash("sha256")
      .update(readFileSync(join(folder("service"), service.tag + ".sql")))
      .digest("hex"),
    createHash("sha256")
      .update(readFileSync(join(folder("candidate"), canonicalService.tag + ".sql")))
      .digest("hex")
  );
  for (const start of ["empty", "base", "service", "fork", "candidate"]) {
    assert.deepEqual(await probe("candidate", start), [true, true]);
    process.stdout.write(`PASS canonical upgrade and replay from ${start}\n`);
  }
} finally {
  rmSync(root, { force: true, recursive: true });
}
