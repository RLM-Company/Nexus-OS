import { IdentityStore, openDatabase, runMigrations } from "@cosmora/db";
import { expect, it } from "vitest";
import { assertCustomOwnerSession } from "../src/integrations/custom-connector-session.js";

it("revalidates MFA sessions against live identity records without extending activity", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    let now = Date.parse("2026-12-13T10:00:00Z");
    const store = new IdentityStore(db.sqlite, { now: () => now });
    for (const ownerId of ["owner-a", "owner-b"]) store.registerActor(ownerId, ownerId, "owner");
    const issued = store.issueSession({
      ownerId: "owner-a",
      actorId: "owner-a",
      assurance: "multi_factor",
      ttlMs: 120000
    });
    const identity = store.resolveSession(issued.token)!;
    const before = store.getSession(identity.session_id, identity.owner_id);
    now += 1000;
    expect(() => assertCustomOwnerSession(identity, store, now)).not.toThrow();
    expect(store.getSession(identity.session_id, identity.owner_id)).toEqual(before);
    for (const changed of [
      { ...identity, owner_id: "owner-b", actor_id: "owner-b" },
      { ...identity, assurance: "single_factor" as const },
      { ...identity, actor_id: "other" },
      { ...identity, session_id: "missing" },
      { ...identity, expires_at: "invalid" }
    ])
      expect(() => assertCustomOwnerSession(changed, store, now)).toThrow("CUSTOM_SESSION_CHANGED");
    expect(() => assertCustomOwnerSession(identity, undefined, now)).toThrow(
      "CUSTOM_SESSION_CHANGED"
    );
    db.sqlite
      .prepare("UPDATE identity_sessions SET status='revoked' WHERE session_id=?")
      .run(identity.session_id);
    expect(() => assertCustomOwnerSession(identity, store, now)).toThrow("CUSTOM_SESSION_CHANGED");
    const second = store.issueSession({
      ownerId: "owner-a",
      actorId: "owner-a",
      assurance: "multi_factor",
      ttlMs: 60000
    });
    const current = store.resolveSession(second.token)!;
    expect(() => assertCustomOwnerSession(current, store, now)).not.toThrow();
    expect(() => assertCustomOwnerSession(current, store, now + 60000)).toThrow(
      "CUSTOM_SESSION_CHANGED"
    );
    db.sqlite
      .prepare("UPDATE identity_actors SET status='disabled' WHERE actor_id=?")
      .run("owner-a");
    expect(() => assertCustomOwnerSession(current, store, now)).toThrow("CUSTOM_SESSION_CHANGED");
  } finally {
    db.close();
  }
});
