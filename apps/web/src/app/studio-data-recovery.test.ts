import { it, expect } from "vitest";
import { createTableState } from "./studio-data-structure";
import {
  readRecovery,
  writeRecovery,
  recoveryContent,
  recoveryKey,
  parseRecoveryContent,
  type RecoveryStorage
} from "./studio-data-recovery";
function storage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    }
  } satisfies RecoveryStorage;
}
it("scopes recovery by confirmed owner and project; saves full workbook", () => {
  const s = storage(),
    state = createTableState(2, 2, "blank");
  state.table.rows[0]![0] = "42";
  state.settings.cell_styles = [{ row: 0, column: 0, style: { bold: true } }];
  const book = {
    schema: "kosmora.studio.workbook" as const,
    version: 1 as const,
    name: "Test",
    active_sheet: "a",
    sheets: [
      { id: "a", name: "One", ...state },
      { id: "b", name: "Two", ...createTableState(2, 2, "blank") }
    ]
  };
  const key = recoveryKey("owner", "project")!,
    content = recoveryContent("Test", state, book);
  writeRecovery(s, key, content);
  expect(parseRecoveryContent(readRecovery(s, key)!.content)).toEqual(book);
  expect(readRecovery(s, recoveryKey("other", "project")!)).toBeNull();
  expect(readRecovery(s, recoveryKey("owner", "other")!)).toBeNull();
  expect(recoveryKey(null, "project")).toBeNull();
});
it("preserves prior snapshot after quota failure and rejects invalid snapshots", () => {
  const s = storage(),
    key = recoveryKey("owner", null)!,
    state = createTableState(2, 2, "blank"),
    content = recoveryContent("Test", state, null);
  writeRecovery(s, key, content);
  const previous = s.getItem(key);
  const failing = {
    ...s,
    setItem: () => {
      throw Error("quota");
    }
  };
  expect(() => writeRecovery(failing, key, content)).toThrow("quota");
  expect(s.getItem(key)).toBe(previous);
  s.setItem(key, "{}");
  expect(() => readRecovery(s, key)).toThrow();
  s.removeItem(key);
  expect(readRecovery(s, key)).toBeNull();
});
it("rejects oversized content without replacing the snapshot", () => {
  const state = createTableState(2, 2, "blank");
  state.table.rows[0]![0] = "x".repeat(2200000);
  expect(() => recoveryContent("Large", state, null)).toThrow("2 МиБ");
});
