import { it, expect } from "vitest";
import { searchTools, tools } from "./feature-catalog";
it("ranks title, synonym and format matches", () => {
  for (const [q, id] of [
    ["Koscode", "code"],
    ["презентация", "slides"],
    ["pdf", "files"],
    ["нарисовать", "images"],
    ["графики", "tables"],
    ["MCP", "apps"]
  ] as const)
    expect(searchTools(tools, q)[0]?.id).toBe(id);
  expect(searchTools(tools, "zzzzzz")).toHaveLength(0);
});
it("matches a compound task and keeps unique destinations", () => {
  expect(
    searchTools(tools, "Хочу проанализировать финансовый отчёт компании и построить графики").map(
      (t) => t.id
    )
  ).toEqual(expect.arrayContaining(["files", "tables"]));
  expect(new Set(tools.map((t) => t.id)).size).toBe(tools.length);
});

it("does not require web research for an existing financial report", () => {
  expect(
    searchTools(tools, "Хочу проанализировать финансовый отчёт компании и построить графики").map(
      (x) => x.id
    )
  ).not.toContain("research");
});
