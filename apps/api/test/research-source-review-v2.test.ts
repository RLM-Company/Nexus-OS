import { it, expect } from "vitest";
import { reviewResearchSources, sourceReviewLines } from "@cosmora/contracts/research-evidence";
const source = (url: string, passages: string[], digest?: string) => ({
  url,
  passages,
  status: "read",
  ...(digest ? { content_digest: digest } : {})
});
it("groups same host, same snapshot and duplicated evidence without claiming independence", () => {
  const quote =
    "The annual Alpha subscription includes support and unlimited access for customers.";
  const result = reviewResearchSources([
    source("https://a.example.org/a", [quote], "hash"),
    source("https://b.example.org/a", [quote], "hash"),
    source("https://b.example.org/b", ["Different material in this saved document."]),
    source("http://c.example.org/a", ["Unrelated source containing other useful facts."]),
    { ...source("https://d.example.org/a", [quote]), status: "duplicate" }
  ]);
  expect(result.sources).toHaveLength(4);
  expect(result.hostCount).toBe(3);
  expect(result.groupCount).toBe(2);
  expect(result.similar[0]?.kind).toBe("same_snapshot");
  expect(result.sources[3]?.transport).toBe("http");
  expect(sourceReviewLines(result).join(" ")).toContain("не доказывают");
});
it("flags different numbers only with exact matching surrounding wording and unit", () => {
  const result = reviewResearchSources([
    source("https://a.example.org", [
      "Стоимость годового тарифа Alpha составляет 50 рублей за подписку."
    ]),
    source("https://b.example.org", [
      "Стоимость годового тарифа Alpha составляет 70 рублей за подписку."
    ]),
    source("https://c.example.org", [
      "Стоимость месячного тарифа Alpha составляет 20 рублей за подписку."
    ]),
    source("https://d.example.org", [
      "Стоимость годового тарифа Alpha составляет 50 евро за подписку."
    ])
  ]);
  expect(result.differenceCount).toBe(1);
  expect(result.differences[0]).toMatchObject({
    left: "S1:E1",
    right: "S2:E1",
    leftValue: "50",
    rightValue: "70",
    unit: "рублей"
  });
});
it("does not compare date-dependent values or mistake equivalent decimal notation for disagreement", () => {
  const result = reviewResearchSources([
    source("https://a.example.org", [
      "Годовой тариф Alpha составляет 1,5 рублей за подписку.",
      "В 2025 году тариф Alpha составляет 50 рублей за подписку."
    ]),
    source("https://b.example.org", [
      "Годовой тариф Alpha составляет 1.5 рублей за подписку.",
      "В 2026 году тариф Alpha составляет 70 рублей за подписку."
    ])
  ]);
  expect(result.differences).toEqual([]);
});
