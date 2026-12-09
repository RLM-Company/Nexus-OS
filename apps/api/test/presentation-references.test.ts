import {
  openDatabase,
  PresentationReferenceStore,
  PresentationStore,
  runMigrations
} from "@cosmora/db";
import { expect, it } from "vitest";
import { PresentationPrivacyAdapter } from "../src/presentation-privacy.js";

const image = {
  kind: "image",
  name: "reference.png",
  media_type: "image/png",
  data_base64:
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0GQAAAAASUVORK5CYII="
} as const;

it("binds reference bytes to the owner and deck, deduplicates and exports originals", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const decks = new PresentationStore(db.sqlite);
    const deck = decks.create("alice", "Design");
    const refs = new PresentationReferenceStore(db.sqlite);
    const first = refs.put("alice", deck.id, image);
    expect(refs.put("alice", deck.id, image).id).toBe(first.id);
    expect(refs.list("alice", deck.id)).toEqual([first]);
    expect(() => refs.list("bob", deck.id)).toThrow("NOT_FOUND");
    expect(() => refs.read("bob", first.id)).toThrow("NOT_FOUND");
    expect(() => refs.put("bob", deck.id, image)).toThrow("NOT_FOUND");
    expect(refs.read("alice", first.id).bytes).toEqual(Buffer.from(image.data_base64, "base64"));
    expect(() => refs.put("alice", deck.id, { ...image, data_base64: "AAAA" })).toThrow(
      "INVALID_DECK"
    );
    const privacy = new PresentationPrivacyAdapter(db.sqlite);
    expect((await privacy.export("alice")).originals).toHaveLength(1);
    expect((await privacy.export("bob")).originals).toEqual([]);
    expect(await privacy.readBinary("bob", first.id)).toBeNull();
    expect((await privacy.readBinary("alice", first.id))?.original.sha256).toBe(first.sha256);
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES('alice',1,'quiescing','op','now','now')"
      )
      .run();
    expect(() => refs.put("alice", deck.id, image)).toThrow("OWNER_DATA_FENCED");
    db.sqlite
      .prepare("UPDATE kosmora_owner_data_lifecycle SET state='deleting' WHERE owner_id='alice'")
      .run();
    expect((await privacy.delete("alice", 1)).deleted_records).toBe(3);
    expect(refs.listOwner("alice")).toEqual([]);
    expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});
