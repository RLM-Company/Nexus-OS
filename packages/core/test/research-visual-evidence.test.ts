import { expect, it } from "vitest";
import { parseResearchVisuals } from "../src/research/visual-evidence.js";

const evidence = [
  { source_id: "S1", excerpt_id: "E1", excerpt: "Тариф Альфа: 1 500 рублей в месяц." },
  { source_id: "S2", excerpt_id: "E1", excerpt: "Тариф Бета: 2 000 рублей в месяц." }
];
const chart = {
  title: "Тарифы",
  unit: "рублей",
  points: [
    { label: "Альфа", value: 1500, quote: evidence[0]!.excerpt, source_id: "S1", excerpt_id: "E1" },
    { label: "Бета", value: 2000, quote: evidence[1]!.excerpt, source_id: "S2", excerpt_id: "E1" }
  ]
};
it("keeps literal values with exact source links", () => {
  expect(parseResearchVisuals([chart], evidence)).toEqual([chart]);
});
it("omits a whole chart if any quote, value, unit, label or citation is unsupported", () => {
  for (const patch of [
    { value: 500 },
    { label: "Гамма" },
    { source_id: "S9" },
    { quote: "Альфа: 500 рублей" }
  ])
    expect(
      parseResearchVisuals(
        [{ ...chart, points: [{ ...chart.points[0], ...patch }, chart.points[1]] }],
        evidence
      )
    ).toEqual([]);
  expect(parseResearchVisuals([{ ...chart, unit: "долларов" }], evidence)).toEqual([]);
});
