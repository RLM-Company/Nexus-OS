import { openDatabase, runMigrations } from "@cosmora/db";
import { beforeAll } from "vitest";

// Migrate only the empty schema once per suite on runtimes that support
// SQLite snapshots. Never reuse a connection, identities or test records.
let empty: Uint8Array | undefined;
beforeAll(async () => {
  const seed = openDatabase(":memory:");
  try {
    if (
      typeof seed.sqlite.serialize === "function" &&
      typeof seed.sqlite.deserialize === "function"
    ) {
      await runMigrations(seed);
      empty = seed.sqlite.serialize();
    }
  } finally {
    seed.close();
  }
});

export async function connectorDatabase(filename = ":memory:") {
  const db = openDatabase(filename);
  try {
    // Older runtimes and file-backed restart tests always take the normal
    // migration path. Never import an empty schema over an existing file.
    if (empty && filename === ":memory:") db.sqlite.deserialize(empty.slice());
    else await runMigrations(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
