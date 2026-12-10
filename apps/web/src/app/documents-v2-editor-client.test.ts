import { describe, expect, it } from "vitest";
import type { DocumentsV2 } from "@cosmora/contracts";
import { instantiateDocumentTemplate } from "@cosmora/core";
import { editHistory, pushEdit, undoEdit, redoEdit } from "./documents-v2-editor-client";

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
