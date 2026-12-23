import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { drizzle, type RemoteCallback, type SqliteRemoteDatabase } from "drizzle-orm/sqlite-proxy";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { migrate, type ProxyMigrator } from "drizzle-orm/sqlite-proxy/migrator";
import * as schema from "./schema.js";
import { upgradeAccountTaskDecomposition } from "./account-profile-upgrade.js";

export type KosmoraDatabase = SqliteRemoteDatabase<typeof schema>;

export interface DatabaseHealth {
  ping(): void;
}

export interface DatabaseHandle extends DatabaseHealth {
  db: KosmoraDatabase;
  sqlite: DatabaseSync;
  close(): void;
}

const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));

const resolveDatabaseFile = (databaseUrl: string): string => {
  if (databaseUrl === ":memory:") {
    return databaseUrl;
  }

  const file = databaseUrl.startsWith("file:") ? databaseUrl.slice("file:".length) : databaseUrl;
  if (!file) {
    throw new Error("DATABASE_URL must point to a SQLite file");
  }

  const absoluteFile = resolve(file);
  mkdirSync(dirname(absoluteFile), { recursive: true });
  return absoluteFile;
};

export const openDatabase = (databaseUrl: string): DatabaseHandle => {
  const sqlite = new DatabaseSync(resolveDatabaseFile(databaseUrl));
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec("PRAGMA busy_timeout = 5000;");

  const execute: RemoteCallback = (query, rawParameters, method) => {
    const statement = sqlite.prepare(query);
    const parameters = rawParameters as SQLInputValue[];

    if (method === "run") {
      statement.run(...parameters);
      return Promise.resolve({ rows: [] });
    }

    statement.setReturnArrays(true);
    if (method === "get") {
      const row = statement.get(...parameters) as unknown[] | undefined;
      return Promise.resolve({ rows: row ?? [] });
    }

    const rows = statement.all(...parameters) as unknown as unknown[][];
    return Promise.resolve({ rows });
  };

  const db = drizzle(execute, { schema });

  return {
    db,
    sqlite,
    ping: () => {
      sqlite.prepare("SELECT 1 AS ok").get();
    },
    close: () => sqlite.close()
  };
};

/** Detect the historical 76e44320 journal hole before Drizzle would skip migration 25. */
export const assertDocumentLibraryUpgradeReady = (sqlite: DatabaseSync): void => {
  const has = (name: string) =>
    Boolean(
      sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name)
    );
  const modern = has("project_memory"); // 0026 was in 76e44320; 0025 was not.
  const original = has("document_library_files"),
    chunks = has("document_library_chunks"),
    fts = has("document_library_fts");
  if (
    (modern && !original) ||
    ([original, chunks, fts].some(Boolean) && ![original, chunks, fts].every(Boolean))
  )
    throw Error(
      "SQLITE_LIBRARY_0025_UPGRADE_REQUIRED: stop API; back up; run scripts/retrofit-document-library.mjs offline"
    );
};
// The published service preview used the timestamp now assigned to the chat fork.
function reconcileServicePreviewMigration(sqlite: DatabaseSync, folder: string): void {
  const forkTimestamp = 1795939200003;
  const serviceTimestamp = 1795939200004;
  const serviceHash = "deb86c1df0d97ff2112cb27e875e2f6cb43d6c871ebef6da726ea12d63ab57f8";
  const forkHash = "b092a50d79282bcaafb8680328c76bd3a7213e55dac36b9071a6c2a6d59154c0";
  if (
    !sqlite
      .prepare("SELECT 1 FROM sqlite_schema WHERE name='__drizzle_migrations' AND type='table'")
      .get()
  )
    return;
  const last = sqlite.prepare(
    "SELECT rowid,hash,created_at FROM __drizzle_migrations ORDER BY created_at DESC,rowid DESC LIMIT 1"
  );
  const previewEntry = () => {
    const row = last.get();
    return row?.hash === serviceHash && row.created_at === forkTimestamp ? row.rowid : undefined;
  };
  if (previewEntry() === undefined) return;
  const migrations = readMigrationFiles({ migrationsFolder: folder });
  const fork = migrations.find(
    (entry) => entry.folderMillis === forkTimestamp && entry.hash === forkHash
  );
  const service = migrations.find(
    (entry) => entry.folderMillis === serviceTimestamp && entry.hash === serviceHash
  );
  if (!fork || !service) return;

  sqlite.exec("BEGIN IMMEDIATE");
  try {
    const rowid = previewEntry();
    if (rowid !== undefined) {
      const installed = sqlite
        .prepare(
          `SELECT name FROM sqlite_schema WHERE name IN
         ('kosmora_service_write_operations','kosmora_service_write_operations_journal','kosmora_mcp_connection_state')`
        )
        .all();
      if (installed.length !== 3) throw Error("SQLITE_SERVICE_PREVIEW_SCHEMA_INCOMPLETE");
      // Rebuild chat branches with the canonical fork SQL. The service tables keep their rows.
      for (const statement of fork.sql) sqlite.exec(statement);
      sqlite.prepare("UPDATE __drizzle_migrations SET hash=? WHERE rowid=?").run(fork.hash, rowid);
      sqlite
        .prepare("INSERT INTO __drizzle_migrations(hash,created_at) VALUES(?,?)")
        .run(service.hash, service.folderMillis);
    }
    sqlite.exec("COMMIT");
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  }
}

// Stars preview 0117 used a timestamp beyond technical migrations 0117–0128.
// Drizzle uses the latest timestamp as a watermark, not a complete hash history.
// Never silently skip the intervening financial/auth/integration migrations.
function assertStarsPreviewUpgradeReady(sqlite: DatabaseSync, folder: string): void {
  if (
    !sqlite
      .prepare("SELECT 1 FROM sqlite_schema WHERE name='__drizzle_migrations' AND type='table'")
      .get() ||
    !sqlite
      .prepare("SELECT 1 FROM __drizzle_migrations WHERE created_at=? LIMIT 1")
      .get(1796947200000)
  )
    return;
  if (
    readMigrationFiles({ migrationsFolder: folder }).some(
      (entry) => entry.folderMillis === 1796649600027
    )
  )
    throw Error(
      "SQLITE_STARS_PREVIEW_UPGRADE_REQUIRED: stop API; preserve backup; review migration history offline"
    );
}

export const runMigrations = (
  database: Pick<DatabaseHandle, "db" | "sqlite">,
  folder = migrationsFolder
): Promise<void> => {
  const applyQueries: ProxyMigrator = (queries) => {
    database.sqlite.exec("BEGIN IMMEDIATE;");
    try {
      for (const query of queries) {
        database.sqlite.exec(query);
      }
      database.sqlite.exec("COMMIT;");
      return Promise.resolve();
    } catch (error) {
      database.sqlite.exec("ROLLBACK;");
      const migrationError =
        error instanceof Error ? error : new Error("SQLite migration failed", { cause: error });
      return Promise.reject(migrationError);
    }
  };

  // Some previous unshipped integration snapshots contained the old 0030 table without
  // a run_id retention key; that schema cannot prove deduplicated owner quota after deletion.
  const retained = database.sqlite
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='kosmora_retained_accounting'"
    )
    .get();
  if (
    retained &&
    !(
      database.sqlite.prepare("PRAGMA table_info(kosmora_retained_accounting)").all() as Array<{
        name: string;
      }>
    ).some((row) => row.name === "run_id")
  )
    throw Error(
      "SQLITE_RETAINED_USAGE_SCHEMA_UPGRADE_REQUIRED: offline schema recovery needed before startup"
    );
  assertDocumentLibraryUpgradeReady(database.sqlite);
  assertStarsPreviewUpgradeReady(database.sqlite, folder);
  reconcileServicePreviewMigration(database.sqlite, folder);
  return migrate(database.db, applyQueries, { migrationsFolder: folder }).then(() => {
    if (folder === migrationsFolder) upgradeAccountTaskDecomposition(database.sqlite);
  });
};

export { schema };
export * from "./agent-blueprint-store.js";
export * from "./agent-instance-store.js";
export * from "./agent-team-store.js";
export * from "./agent-team-run-store.js";
export * from "./agent-studio-mutation-store.js";
export * from "./emergency-stop-store.js";
export * from "./general-chat-store.js";
export * from "./identity-store.js";
export * from "./manager-demo-store.js";
export * from "./manager-work-store.js";
export * from "./stars-mission-store.js";
export * from "./stars-org-store.js";
export * from "./meeting-store.js";
export * from "./pattern-library-store.js";
export * from "./policy-store.js";
export * from "./project-store.js";
export * from "./intelligence-graph-workspace-store.js";
export * from "./step-up-proof-store.js";
export * from "./usage-store.js";
export * from "./project-memory-store.js";
export * from "./work-runtime-store.js";
export * from "./work-dag-store.js";
export * from "./workflow-store.js";
export * from "./automation-store.js";
export * from "./document-library-store.js";
export * from "./canvas-artifact-store.js";
export * from "./document-answer-store.js";
export * from "./chat-history-search-store.js";
export * from "./context-memory-store.js";
export * from "./project-source-store.js";
export * from "./project-membership-store.js";
export * from "./stars-collaboration-store.js";
export * from "./developer-api-store.js";
export * from "./semantic-memory-types.js";
export * from "./semantic-index-store.js";
export * from "./presentation-store.js";
export * from "./presentation-render-store.js";
export * from "./presentation-manifest-store.js";
export * from "./presentation-reference-store.js";
export * from "./presentation-reference-analysis.js";
export * from "./presentation-design.js";
export * from "./presentation-plan.js";
export * from "./presentation-critic.js";
export * from "./image-studio-store.js";
export * from "./notification-store.js";
export * from "./owner-skill-store.js";

export * from "./chat-workspace-store.js";
export * from "./chat-skill-store.js";
export * from "./work-skill-store.js";
export * from "./project-automation-store.js";
export * from "./project-correction-rule-store.js";
export * from "./scheduled-dispatch-store.js";
export * from "./pay-store.js";

export {
  upgradeAccountProfileColumns,
  upgradeAccountTaskDecomposition
} from "./account-profile-upgrade.js";
export * from "./documents-v2-store.js";
export * from "./document-source-store.js";
export * from "./document-page-store.js";
export * from "./document-job-store.js";
export * from "./document-template-store.js";
export * from "./document-layout-store.js";
export * from "./document-generation-store.js";
export * from "./document-image-store.js";

export type { StarsWatchContext } from "./stars-watch-store.js";
