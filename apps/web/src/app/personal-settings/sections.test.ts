import { expect, it } from "vitest";
import { categories, resolveTab, matching } from "./sections";
it("preserves account links and workspace destinations", () => {
  for (const [key] of categories) expect(resolveTab(key)).toBe(key);
  expect(resolveTab("model")).toBe("model-settings");
  expect(resolveTab("appearance-plans")).toBe("plans");
  expect(resolveTab("adaptive-ui")).toBe("custom");
  expect(resolveTab("interface-settings")).toBe("general");
  expect(resolveTab("unknown")).toBe("general");
});
it("locates settings by common terms", () => {
  expect(matching(" СиЯние ")[0]?.[0]).toBe("general");
  expect(matching("сброс")[0]?.[0]).toBe("account-usage");
  expect(matching("xxx")).toHaveLength(0);
});
it("finds context and connection controls by feature", () => {
  expect(matching("контекст")[0]?.[0]).toBe("memory");
  expect(matching("Skills")[0]?.[0]).toBe("skills");
  expect(matching("MCP")[0]?.[0]).toBe("apps");
  expect(new Set(categories.map(([key]) => key)).size).toBe(categories.length);
});
