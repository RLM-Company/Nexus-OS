import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { OwnerSkillStore, openDatabase, runMigrations } from "../src/index.js";

it("records only ordered distinct successes in one private owner's ordinary chat and forgets deleted evidence", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const store = new OwnerSkillStore(db.sqlite);
    const draft = { name: "Compare", summary: "Summary", instructions: "Method" };
    db.sqlite.exec(`
      INSERT INTO general_chats(id,owner_id,title,created_at,updated_at,confidential) VALUES
        ('c','owner','one','t','t',0),('d','owner','two','t','t',0),('e','other','three','t','t',0),
        ('hidden','owner','hidden','t','t',1);
      INSERT INTO general_chat_runs(id,chat_id,status,created_at,updated_at) VALUES
        ('a','c','succeeded','t','one'),('b','c','succeeded','t','two'),('bad','c','failed','t','t'),
        ('other-chat','d','succeeded','t','t'),('x','e','succeeded','t','t'),('y','e','succeeded','t','t'),
        ('h1','hidden','succeeded','t','t'),('h2','hidden','succeeded','t','t');
    `);
    const key = randomUUID();
    for (const pair of [
      ["a", "a"],
      ["b", "a"],
      ["b", "bad"],
      ["a", "other-chat"],
      ["x", "y"],
      ["h1", "h2"]
    ] as const) {
      expect(() => store.create("owner", draft, key, pair)).toThrow("INVALID_SKILL");
      expect(store.list("owner")).toEqual([]);
      expect(store.creation("owner", key)).toBeNull();
    }
    const skill = store.create("owner", draft, key, ["a", "b"]);
    expect(store.experienceOrigin("other", skill.id)).toBeUndefined();
    store.update("owner", skill.id, 1, { ...draft, instructions: "New" });
    expect(store.experienceOrigin("owner", skill.id)).toEqual({
      kind: "experience",
      version: 1,
      examples: [{ completed_at: "one" }, { completed_at: "two" }]
    });
    expect(() => db.sqlite.exec("UPDATE owner_skill_origins SET first_run_id='x'")).toThrow(
      "IMMUTABLE_SKILL_ORIGIN"
    );
    db.sqlite.exec("DELETE FROM general_chat_runs WHERE id='a'");
    expect(store.experienceOrigin("owner", skill.id)).toBeUndefined();
    expect(store.get("owner", skill.id).skill.current_version).toBe(2);
    expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});
