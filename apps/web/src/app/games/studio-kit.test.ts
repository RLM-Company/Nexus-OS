import { it, expect } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { makeStarter } from "./studio-kit";
it("keeps the game brief separate from executable code and uses the selected scene options", () => {
  const zip = unzipSync(makeStarter("Мой проект", "#123abc", true, true, "v 1 1 1"));
  expect(strFromU8(zip["BRIEF.txt"]!)).toBe("Мой проект");
  expect(strFromU8(zip["main.js"]!)).not.toContain("Мой проект");
  expect(strFromU8(zip["public/model.obj"]!)).toBe("v 1 1 1");
  expect(JSON.parse(strFromU8(zip["world.json"]!))).toMatchObject({
    accent: "#123abc",
    third: true,
    night: true,
    model: true
  });
  expect(unzipSync(makeStarter("", "#ffffff", false, false))).not.toHaveProperty(
    "public/model.obj"
  );
});
