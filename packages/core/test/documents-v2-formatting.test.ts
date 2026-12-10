import { describe, expect, it } from "vitest";
import {
  formatTextRange,
  replaceStyledText,
  validTextSpans
} from "../src/documents-v2-formatting.js";
import type { StyledTextBlock } from "../src/documents-v2-formatting.js";

const block: StyledTextBlock = { id: "p", kind: "paragraph", text: "A😀BCD" };
describe("document inline formatting", () => {
  it("composes independent marks and splits or clears selected ranges", () => {
    const bold = formatTextRange(block, 1, 5, { bold: true });
    const color = formatTextRange(bold, 3, 6, { color: "#ff0000" });
    expect(color.spans).toEqual([
      { start_utf16: 1, end_utf16: 3, style: { bold: true } },
      { start_utf16: 3, end_utf16: 5, style: { bold: true, color: "#ff0000" } },
      { start_utf16: 5, end_utf16: 6, style: { color: "#ff0000" } }
    ]);
    expect(formatTextRange(color, 1, 6, null).spans).toEqual([]);
    expect(() => formatTextRange(block, 2, 3, { italic: true })).toThrow(
      "DOCUMENT_EDIT_INVALID_RANGE"
    );
  });
  it("rebases marks after insertion or deletion without splitting Unicode", () => {
    const bold = formatTextRange(block, 1, 5, { bold: true });
    const edited = replaceStyledText(bold, "XA😀BCD");
    expect(edited.spans).toEqual([{ start_utf16: 2, end_utf16: 6, style: { bold: true } }]);
    expect(validTextSpans(edited.text, edited.spans)).toBe(true);
    expect(
      validTextSpans(block.text, [{ start_utf16: 2, end_utf16: 3, style: { bold: true } }])
    ).toBe(false);
  });
});
