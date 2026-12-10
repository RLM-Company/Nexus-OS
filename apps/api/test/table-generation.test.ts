import { it, expect } from "vitest";
import { TableGenerationService } from "../src/table-generation-service.js";
import type { TableGenerationInput } from "@cosmora/contracts/data-table-generation";
const input: TableGenerationInput = {
  brief: "Бюджет на месяц",
  maxSheets: 1,
  maxRows: 5,
  maxColumns: 3,
  allowExamples: false
};
const scope = { owner_id: "owner", project_id: "project" };
const output = JSON.stringify({
  name: "Budget",
  exampleData: false,
  notes: [],
  sheets: [{ name: "Sheet", headers: ["Cost"], types: ["number"], rows: [["1"]], formulas: [] }]
});
it("requires consent, policy, and returns validated draft without persistence", async () => {
  let calls = 0,
    allowed = true;
  const service = new TableGenerationService(
    ({ assertAllowed }) => {
      assertAllowed();
      calls++;
      return Promise.resolve(output);
    },
    () => 0,
    () => allowed
  );
  await expect(service.generate(scope, input, false, new AbortController().signal)).rejects.toThrow(
    "DENIED"
  );
  allowed = false;
  await expect(service.generate(scope, input, true, new AbortController().signal)).rejects.toThrow(
    "DENIED"
  );
  allowed = true;
  expect(
    (await service.generate(scope, input, true, new AbortController().signal)).workbook.name
  ).toBe("Budget");
  expect(calls).toBe(1);
  await service.stop();
});
it("blocks concurrent calls and drains pending generation on owner quiesce", async () => {
  const service = new TableGenerationService(
    ({ signal }) =>
      new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(new Error("Cancelled"));
          return;
        }
        signal.addEventListener("abort", () => reject(new Error("Cancelled")), { once: true });
        void resolve;
      }),
    () => 0,
    () => true
  );
  const job = service.generate(scope, input, true, new AbortController().signal);
  const rejection = expect(job).rejects.toThrow("CANCELLED");
  await expect(service.generate(scope, input, true, new AbortController().signal)).rejects.toThrow(
    "BUSY"
  );
  await service.quiesce(scope.owner_id);
  await rejection;
  await service.stop();
});
