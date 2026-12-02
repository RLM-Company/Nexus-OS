import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  openDatabase,
  runMigrations,
  StarsMissionConflict,
  StarsMissionStore
} from "../src/index.js";

it("creates a mission once and only updates a matching owner, team and version", async () => {
  const directory = mkdtempSync(join(tmpdir(), "stars-mission-store-"));
  const path = join(directory, "state.sqlite");
  const firstDb = openDatabase(path);
  const secondDb = openDatabase(path);
  try {
    await runMigrations(firstDb);
    const first = new StarsMissionStore(firstDb.sqlite);
    const second = new StarsMissionStore(secondDb.sqlite);
    const mission = { id: "mission", team_scope: "team", version: 1, goal: "Collect sources" };
    expect(() => second.save({ ...mission, version: 2 }, "owner", 1)).toThrow(StarsMissionConflict);
    first.save(mission, "owner", 0);
    expect(() => second.save(mission, "owner", 0)).toThrow(StarsMissionConflict);
    expect(() => second.save({ ...mission, version: 2 }, "other", 1)).toThrow(StarsMissionConflict);
    expect(() =>
      second.save({ ...mission, team_scope: "other-team", version: 2 }, "owner", 1)
    ).toThrow(StarsMissionConflict);

    const next = { ...mission, version: 2, goal: "Review sources" };
    first.save(next, "owner", 1);
    expect(() => second.save({ ...next, goal: "Stale edit" }, "owner", 1)).toThrow(
      StarsMissionConflict
    );
    expect(second.get(mission.id, "owner")).toEqual(next);
    expect(second.get(mission.id, "other")).toBeNull();
  } finally {
    secondDb.close();
    firstDb.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
