import { describe, it, expect } from "vitest";
import { verifyDocumentImage } from "../src/documents-v2-image-routes.js";

describe("document image ingress", () => {
  it("rejects SVG, malformed raster and oversize inputs", () => {
    expect(() =>
      verifyDocumentImage(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))
    ).toThrow("INVALID_DOCUMENT");
    expect(() => verifyDocumentImage(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toThrow(
      "INVALID_DOCUMENT"
    );
    expect(() => verifyDocumentImage(Buffer.alloc(8000001))).toThrow("LIMIT");
  });
});
