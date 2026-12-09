import { expect, it } from "vitest";
import { centeredFit, localScaleDimensions } from "./image-studio-transforms";
it("fits proportionally and bounds local scaling", () => {
  expect(centeredFit(100, 50, 100, 100)).toEqual({ x: 0, y: 25, width: 100, height: 50 });
  expect(centeredFit(100, 100, 100, 100, 0.15)).toEqual({ x: 15, y: 15, width: 70, height: 70 });
  expect(localScaleDimensions(1024, 1024, 2)).toEqual({ width: 2048, height: 2048 });
  expect(() => localScaleDimensions(4096, 4096, 4)).toThrow("LOCAL_SCALE_LIMIT");
});
