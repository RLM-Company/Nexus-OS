import {
  openDatabase,
  PresentationRenderStore,
  PresentationStore,
  runMigrations
} from "@cosmora/db";
import { expect, it } from "vitest";
import { PresentationPrivacyAdapter } from "../src/presentation-privacy.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0GQAAAAASUVORK5CYII=",
  "base64"
);

it("preserves independent immutable render bytes, owner scope and deck version binding", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const decks = new PresentationStore(db.sqlite);
    const renders = new PresentationRenderStore(db.sqlite);
    const deck = decks.create("alice", "Image-first deck");
    const slideId = deck.slides[0]!.id;
    const first = renders.put("alice", deck.id, slideId, 1, "image/png", png);
    expect(renders.read("alice", first.id).bytes).toEqual(png);
    expect(renders.put("alice", deck.id, slideId, 1, "image/png", png).id).toBe(first.id);
    expect(() => renders.read("bob", first.id)).toThrow("NOT_FOUND");
    expect(() => renders.put("bob", deck.id, slideId, 1, "image/png", png)).toThrow("NOT_FOUND");
    expect(() => renders.put("alice", deck.id, "absent", 1, "image/png", png)).toThrow("NOT_FOUND");
    expect(() => renders.put("alice", deck.id, slideId, 1, "image/jpeg", png)).toThrow(
      "INVALID_DECK"
    );
    const edited = decks.save("alice", deck.id, 1, { ...deck, title: "Edited" });
    expect(() => renders.put("alice", deck.id, slideId, 1, "image/png", png)).toThrow("CONFLICT");
    const next = renders.put("alice", deck.id, slideId, 2, "image/png", png);
    expect(next.id).not.toBe(first.id);
    expect(renders.listOwner("alice")).toHaveLength(2);
    expect(renders.listOwner("bob")).toEqual([]);
    expect(() =>
      db.sqlite
        .prepare("UPDATE presentation_renders SET sha256=? WHERE id=?")
        .run("0".repeat(64), first.id)
    ).toThrow("PRESENTATION_RENDER_IMMUTABLE");
    const privacy = new PresentationPrivacyAdapter(db.sqlite);
    expect((await privacy.export("alice")).originals).toHaveLength(2);
    expect((await privacy.export("bob")).originals).toEqual([]);
    expect(await privacy.readBinary("bob", first.id)).toBeNull();
    const binary = await privacy.readBinary("alice", first.id);
    expect(binary?.original.sha256).toBe(first.sha256);
    const chunks: Buffer[] = [];
    for await (const chunk of binary!.stream) chunks.push(Buffer.from(chunk as Uint8Array));
    expect(Buffer.concat(chunks)).toEqual(png);
    decks.delete("alice", deck.id, edited.version);
    expect(renders.listOwner("alice")).toEqual([]);
    expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});

it("fences new renders during privacy operations and deletes originals with the account", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const decks = new PresentationStore(db.sqlite);
    const renders = new PresentationRenderStore(db.sqlite);
    const deck = decks.create("alice", "Retained bytes");
    const slideId = deck.slides[0]!.id;
    const render = renders.put("alice", deck.id, slideId, 1, "image/png", png);
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES('alice',1,'quiescing','op','now','now')"
      )
      .run();
    expect(() => renders.put("alice", deck.id, slideId, 1, "image/png", png)).toThrow(
      "OWNER_DATA_FENCED"
    );
    db.sqlite
      .prepare("UPDATE kosmora_owner_data_lifecycle SET state='deleting' WHERE owner_id='alice'")
      .run();
    const privacy = new PresentationPrivacyAdapter(db.sqlite);
    expect((await privacy.delete("alice", 1)).deleted_records).toBe(3);
    expect(await privacy.readBinary("alice", render.id)).toBeNull();
    expect((await privacy.export("alice")).originals).toEqual([]);
  } finally {
    db.close();
  }
});
