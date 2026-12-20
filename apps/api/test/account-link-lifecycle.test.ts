import { openDatabase, runMigrations } from "@cosmora/db";
import { expect, it } from "vitest";
import { RegistrationStore } from "../src/registration-store.js";

const current = "fixture-initial-password";
const replacement = "fixture-new-password";
const email = "first@example.com";
const noop = () => undefined;
async function fixture() {
  const db = openDatabase(":memory:");
  await runMigrations(db);
  const store = new RegistrationStore(db.sqlite);
  const owner = store.authenticateGoogle(email, "first-subject")!;
  return { db, store, owner };
}

it.each(["reset", "change", "unlink"] as const)(
  "invalidates only this owner's pending address change on %s",
  async (action) => {
    const { db, store, owner } = await fixture();
    try {
      const other = store.authenticateGoogle("second@example.com", "other-subject")!;
      for (const id of [owner, other]) expect(store.addPassword(id, current)).toBe(true);
      const firstLink = store.requestEmailChange(owner, current, "first-new@example.com")!;
      const otherLink = store.requestEmailChange(other, current, "second-new@example.com")!;
      expect(firstLink).toBeTruthy();
      expect(otherLink).toBeTruthy();
      const reset = store.requestPasswordReset(email)!;
      const ok =
        action === "reset"
          ? store.resetPassword(reset, replacement, noop)
          : action === "change"
            ? store.changePassword(owner, current, replacement, noop)
            : store.removeMethod(owner, "google", current, noop);
      expect(ok).toBe(true);
      expect(store.confirmEmailChange(firstLink, noop)).toBe(false);
      expect(store.confirmEmailChange(otherLink, noop)).toBe(true);
      expect(store.authenticateEmail(email, action === "unlink" ? current : replacement)).toBe(
        owner
      );
    } finally {
      db.close();
    }
  }
);
it("invalidates earlier reset links after first password setup but not after a rejected attempt", async () => {
  const { db, store, owner } = await fixture();
  try {
    const old = store.requestPasswordReset(email)!;
    expect(old).toBeTruthy();
    expect(store.addPassword(owner, current)).toBe(true);
    expect(store.resetPassword(old, replacement, noop)).toBe(false);
    const fresh = store.requestPasswordReset(email)!;
    expect(store.addPassword(owner, replacement)).toBe(false);
    expect(store.resetPassword(fresh, replacement, noop)).toBe(true);
  } finally {
    db.close();
  }
});
it("keeps the existing address change when reset fails or is only requested", async () => {
  const { db, store, owner } = await fixture();
  try {
    expect(store.addPassword(owner, current)).toBe(true);
    const link = store.requestEmailChange(owner, current, "first-new@example.com")!;
    const reset = store.requestPasswordReset(email)!;
    expect(() =>
      store.resetPassword(reset, replacement, () => {
        throw Error("ROLLBACK");
      })
    ).toThrow("ROLLBACK");
    expect(store.confirmEmailChange(link, noop)).toBe(true);
    expect(store.resetPassword(reset, replacement, noop)).toBe(false);
  } finally {
    db.close();
  }
});
