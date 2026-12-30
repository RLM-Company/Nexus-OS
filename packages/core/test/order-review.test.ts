import { describe, expect, it } from "vitest";
import { orderWorkBrief, parseOrder, reviewStock, orderCsv } from "../src/order-review.js";

const encode = (raw: string) => new TextEncoder().encode(raw);
const line = (sku: string, quantity = 2, unit_price_kopecks = 27000) => ({
  sku,
  quantity,
  unit_price_kopecks
});
const source = (items: ReturnType<typeof line>[]) =>
  JSON.stringify({ order_id: "K-185", currency: "RUB", items });
const raw = source([line("MK-1"), line("MK-3", 1, 35200)]);
const order = parseOrder(encode(raw));

describe("shared order calculation and stock evidence", () => {
  it("verifies totals and explains the one missing unit in the downloadable sheet", () => {
    const review = reviewStock(order, "MK-1\t2\r\nMK-3;0");
    expect(order).toMatchObject({ units: 3, total_kopecks: 89200, line_count: 2 });
    expect(review.summary).toEqual(["MK-3 — нужно 1, в наличии 0, не хватает 1 шт."]);
    expect(orderCsv(order, review).split("\r\n").slice(1)).toEqual([
      "K-185;MK-1;2;27000;54000;2;2;0;Хватает",
      "K-185;MK-3;1;35200;35200;1;0;1;Не хватает",
      "Итого;;3;;89200;;;;",
      ""
    ]);
  });
  it("aggregates demand for one SKU at different prices without duplicating inventory", () => {
    const multiple = parseOrder(encode(source([line("01", 3, 6), line("01", 2, 4)])));
    const review = reviewStock(multiple, "01;4");
    expect(review.shortages).toEqual([{ sku: "01", quantity: 5, available: 4, shortage: 1 }]);
    expect(orderCsv(multiple, review)).toContain("K-185;01;2;4;8;;;;Учтено выше");
    expect(multiple.total_kopecks).toBe(26);
  });
  it("prepares a bounded task and never drops order lines silently", () => {
    const brief = orderWorkBrief(order, reviewStock(order, "MK-1;0"));
    expect(brief).toContain(raw);
    expect(brief).toContain('[["MK-1",0],["MK-3",null]]');
    const large = parseOrder(encode(source(Array.from({ length: 95 }, () => line("X")))));
    expect(orderWorkBrief(large, reviewStock(large, ""))).toBeNull();
  });
  it("preserves unknown vs zero, and supports a complete match", () => {
    const review = reviewStock(order, "MK-1;0");
    expect(review.missing).toBe(1);
    expect(review.shortages).toHaveLength(1);
    expect(orderCsv(order, review)).toContain("35200;1;;;Нет данных");
    expect(reviewStock(order, "MK-1;2\nMK-3;10").summary).toEqual([
      "Все товары есть в нужном количестве."
    ]);
  });
  it.each([
    "MK-1;3\nMK-1;2",
    "mk-1;2",
    "MK-1;",
    "MK-1;-1",
    "MK-1;2.5",
    "MK-1;1e6",
    "MK-1;2;2",
    "=SUM(A1);2",
    "x".repeat(262145)
  ])("rejects ambiguous stock input %#", (text) => {
    expect(() => reviewStock(order, text)).toThrow();
  });
  it.each([
    raw.replace("MK-1", "=2+2"),
    raw.replace("K-185", "+cmd"),
    raw.replace("27000", "2.7e4"),
    raw.replace('"sku":', '"sku":"OTHER","sku":'),
    raw.replace("MK-1", "MK-\\u0031"),
    source(Array.from({ length: 10 }, () => line("X", 1000000, 1000000000)))
  ])("rejects ambiguous, unsafe or overflowing input %#", (text) => {
    expect(() => parseOrder(encode(text))).toThrow("ORDER_FORMAT");
  });
  it("does not round a large order by converting to floating rubles", () => {
    const high = parseOrder(
      encode(
        source([
          ...Array.from({ length: 9 }, () => line("A", 1000000, 1000000000)),
          line("Z", 1, 1)
        ])
      )
    );
    expect(orderCsv(high, reviewStock(high, ""))).toContain(";;9000000000000001;");
  });
});
