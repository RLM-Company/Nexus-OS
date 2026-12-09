import { expect, it } from "vitest";
import { profileImagePrompt } from "../src/media/image-studio-profile-input.js";
import { ImageStudioStore, openDatabase, runMigrations } from "@cosmora/db";
const image = {
  kind: "image",
  name: "ref.png",
  media_type: "image/png",
  data_base64:
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0GQAAAAASUVORK5CYII="
} as const;
it("isolates immutable references and versioned character/style/brand profiles", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const store = new ImageStudioStore(db.sqlite);
    const ref = store.addReference("a", image);
    expect(store.addReference("a", image)).toEqual(ref);
    const data = {
      name: "Astronaut",
      kind: "character",
      description: "White suit",
      locks: ["clothes", "face"],
      reference_ids: [ref.id]
    };
    expect(() => store.saveProfile("b", null, 0, data)).toThrow("NOT_FOUND");
    const profile = store.saveProfile("a", null, 0, data);
    expect(store.resolve("a", profile.id, 1).references).toEqual([image]);
    expect(profileImagePrompt(profile, "Moon")).toContain("White suit");
    expect(profileImagePrompt(profile, "Moon")).toContain("clothes, face");
    expect(() => profileImagePrompt(profile, "x".repeat(2000))).toThrow("LIMIT_EXCEEDED");
    expect(() => store.resolve("b", profile.id, 1)).toThrow("NOT_FOUND");
    expect(() => store.deleteReference("a", ref.id)).toThrow("REFERENCE_IN_USE");
    const updated = store.saveProfile("a", profile.id, 1, {
      ...data,
      description: "White suit with blue patches"
    });
    expect(updated.version).toBe(2);
    expect(() => store.resolve("a", profile.id, 1)).toThrow("CONFLICT");
    const jobId = "11111111-1111-4111-8111-111111111111";
    const collection = store.saveCollection(
      "a",
      null,
      0,
      "Campaign",
      [jobId],
      (id) => id === jobId
    );
    expect(store.collections("a")).toEqual([collection]);
    expect(() => store.saveCollection("b", null, 0, "Wrong", [jobId], () => false)).toThrow(
      "NOT_FOUND"
    );
    expect(() => store.saveCollection("a", collection.id, 0, "Stale", [], () => true)).toThrow(
      "CONFLICT"
    );
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES('a',1,'deleting','op','now','now')"
      )
      .run();
    expect(() => store.addReference("a", image)).toThrow("OWNER_DATA_FENCED");
    expect(store.purge("a", 1)).toBe(4);
    expect(store.collections("a")).toEqual([]);
    expect(store.references("a")).toEqual([]);
    expect(store.profiles("a")).toEqual([]);
    expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});
