import { it, expect } from "vitest";
import { sheetText, codeExtension } from "./chat-result";
it("preserves code suffixes and rejects unsafe filenames", () => {
  expect(
    ["typescript", "python", "c++", "C#", "diff", "../../exe", "exe"].map(codeExtension)
  ).toEqual(["ts", "py", "cpp", "cs", "patch", "txt", "txt"]);
});
it("escapes multiline CSV and protects spreadsheet cells", () => {
  expect(
    sheetText(
      [
        ['a,"b"', "a\nb"],
        [" =1", "-12"]
      ],
      true
    )
  ).toBe('"a,""b""","a\nb"\r\n"\' =1","-12"');
  expect(sheetText([["@x", "+20%", "\t=1"]], false)).toBe("'@x\t+20%\t' =1");
});
