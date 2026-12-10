import test from "node:test";
import assert from "node:assert/strict";
import { readPdfLayout } from "./layout.mjs";

test("PDF reports observed page size without fabricated margins or font", () => {
  const sample = readPdfLayout("Pages: 2\nPage size:       595.28 x 841.89 pts (A4)\n");
  assert.deepEqual(sample, {
    method: "pdf_first_page",
    page_layout: { width_mm: 210, height_mm: 297 },
    default_style: {}
  });
  assert.deepEqual(readPdfLayout("Pages: 1").page_layout, {});
});
