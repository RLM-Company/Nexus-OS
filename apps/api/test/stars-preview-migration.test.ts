import { openDatabase, runMigrations } from "@cosmora/db";
import { expect, it } from "vitest";

const previewTimestamp = 1796947200000;

it("blocks the published Stars preview watermark before technical migrations can be skipped", () => {
  const db = openDatabase(":memory:");
  try {
    db.sqlite.exec(
      "CREATE TABLE __drizzle_migrations(id INTEGER PRIMARY KEY,hash TEXT NOT NULL,created_at INTEGER)"
    );
    db.sqlite
      .prepare("INSERT INTO __drizzle_migrations(hash,created_at) VALUES(?,?)")
      .run("fixture-preview-hash", previewTimestamp);
    const before = db.sqlite.prepare("SELECT * FROM __drizzle_migrations").all();
    expect(() => runMigrations(db)).toThrow("SQLITE_STARS_PREVIEW_UPGRADE_REQUIRED");
    expect(db.sqlite.prepare("SELECT * FROM __drizzle_migrations").all()).toEqual(before);
    expect(
      db.sqlite
        .prepare("SELECT name FROM sqlite_schema WHERE name='kosmora_spend_admissions'")
        .get()
    ).toBeUndefined();
  } finally {
    db.close();
  }
});

it("finds the conflicting preview watermark even when a later row exists", () => {
  const db = openDatabase(":memory:");
  try {
    db.sqlite.exec(
      "CREATE TABLE __drizzle_migrations(id INTEGER PRIMARY KEY,hash TEXT NOT NULL,created_at INTEGER)"
    );
    const add = db.sqlite.prepare("INSERT INTO __drizzle_migrations(hash,created_at) VALUES(?,?)");
    add.run("fixture-preview-hash", previewTimestamp);
    add.run("fixture-later-hash", previewTimestamp + 1);
    const before = db.sqlite.prepare("SELECT * FROM __drizzle_migrations").all();
    expect(() => runMigrations(db)).toThrow("SQLITE_STARS_PREVIEW_UPGRADE_REQUIRED");
    expect(db.sqlite.prepare("SELECT * FROM __drizzle_migrations").all()).toEqual(before);
  } finally {
    db.close();
  }
});

it("still migrates and reopens the ordinary technical schema", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const before = db.sqlite.prepare("SELECT * FROM __drizzle_migrations").all();
    expect(
      db.sqlite
        .prepare("SELECT name FROM sqlite_schema WHERE name='kosmora_spend_admissions'")
        .get()
    ).toBeDefined();
    expect(
      db.sqlite
        .prepare("PRAGMA table_info(kosmora_custom_connector_grants)")
        .all()
        .some((column) => column.name === "oauth_refresh_remaining")
    ).toBe(true);
    await runMigrations(db);
    expect(db.sqlite.prepare("SELECT * FROM __drizzle_migrations").all()).toEqual(before);
    expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});
