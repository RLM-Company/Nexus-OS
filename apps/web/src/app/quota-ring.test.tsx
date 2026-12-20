import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { WindowBalances } from "./quota-ring";

const period = {
  limit: 100,
  remaining: 10,
  next_expiry_at: "2026-12-15T08:00:00Z",
  fully_replenished_at: "2026-12-15T10:00:00Z"
};
it("uses API rolling balances over older preview counters and renders both reset times", () => {
  const html = renderToStaticMarkup(
    <WindowBalances
      meter={{
        meter: "model_tokens",
        rolling_windows: { five_hour: period, weekly: { ...period, remaining: 81 } },
        display_windows: { five_hours: 100, week: 100 },
        remaining_windows: { five_hours: 100, week: 100 }
      }}
    />
  );
  expect(html).toContain("width:10%");
  expect(html).toContain("width:81%");
  expect(html.match(/class="critical"/g)).toHaveLength(1);
  expect(html.match(/Полный сброс/g)).toHaveLength(2);
  expect(html.match(/Пополнение/g)).toHaveLength(2);
});
it("keeps missing balances unknown and handles the previous offline format", () => {
  const html = renderToStaticMarkup(
    <WindowBalances
      meter={{
        meter: "model_tokens",
        display_windows: { five_hours: 0, week: 100 },
        remaining_windows: { five_hours: 0, week: 0 }
      }}
    />
  );
  expect(html).toContain("Данные недоступны");
  expect(html.match(/class="critical"/g)).toHaveLength(1);
});
