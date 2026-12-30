import { expect, it } from "vitest";
import { ProjectStore } from "@cosmora/db";
import { connectorDatabase } from "./fixtures/isolated-connector-database.js";

it("keeps connector databases isolated, writable and subject to foreign key checks", async () => {
  const first = await connectorDatabase();
  try {
    const project = new ProjectStore(first.sqlite).createEmptyProject(
      "fixture",
      "Private",
      "owner",
      "ACTIVE"
    );
    first.sqlite.exec("CREATE TABLE fixture_only (n INTEGER PRIMARY KEY)");
    const second = await connectorDatabase();
    try {
      expect(second.sqlite.prepare("PRAGMA foreign_keys").get()).toMatchObject({ foreign_keys: 1 });
      expect(
        second.sqlite.prepare("SELECT name FROM sqlite_master WHERE name='fixture_only'").get()
      ).toBeUndefined();
      const others = new ProjectStore(second.sqlite);
      expect(others.getProject(project.id, "owner")).toBeFalsy();
      const added = others.createEmptyProject("other-fixture", "Separate", "owner", "ACTIVE");
      expect(added.id).not.toBe(project.id);
      expect(new ProjectStore(first.sqlite).getProject(added.id, "owner")).toBeFalsy();
    } finally {
      second.close();
    }
  } finally {
    first.close();
  }
});
