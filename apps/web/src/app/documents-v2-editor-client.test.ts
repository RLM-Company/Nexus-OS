import { describe, expect, it } from "vitest";
import type { DocumentsV2 } from "@cosmora/contracts";
import { instantiateDocumentTemplate } from "@cosmora/core";
import {
  editHistory,
  pushEdit,
  undoEdit,
  redoEdit,
  confirmsDocumentSave,
  equalDocumentJson
} from "./documents-v2-editor-client";

const document: DocumentsV2 = {
  ...instantiateDocumentTemplate({ template_id: "blank", template_revision: 1, title: "Initial" }),
  id: "doc",
  revision: 1
};
describe("manual editor local undo and redo", () => {
  it("undoes without mutating saved state and clears redo after a new edit", () => {
    const changed = { ...document, title: "Changed" };
    const history = pushEdit(editHistory(document), changed);
    const undone = undoEdit(history);
    expect(undone.present).toBe(document);
    expect(redoEdit(undone).present).toBe(changed);
    expect(pushEdit(undone, { ...document, title: "Other" }).future).toEqual([]);
    expect(document.title).toBe("Initial");
  });
  it("bounds local history", () => {
    let history = editHistory(document);
    for (let i = 0; i < 50; i++) history = pushEdit(history, { ...document, title: String(i) });
    expect(history.past).toHaveLength(30);
  });
});

describe("uncertain document save", () => {
  it("only accepts the exact next revision", () => {
    const candidate = { ...document, title: "Draft" };
    expect(confirmsDocumentSave(candidate, { ...candidate, revision: 2 })).toBe(true);
    expect(confirmsDocumentSave(candidate, { ...candidate, revision: 3 })).toBe(false);
    expect(
      confirmsDocumentSave(candidate, { ...candidate, revision: 2, title: "Concurrent" })
    ).toBe(false);
    expect(confirmsDocumentSave(candidate, { ...candidate, revision: 2, id: "other" })).toBe(false);
  });
});

it("compares JSON irrespective of property order and array order remains significant", () => {
  expect(equalDocumentJson({ a: 1, b: [{ c: 2, d: 3 }] }, { b: [{ d: 3, c: 2 }], a: 1 })).toBe(
    true
  );
  expect(equalDocumentJson([1, 2], [2, 1])).toBe(false);
  expect(equalDocumentJson({ a: 1 }, { b: 1 })).toBe(false);
});
