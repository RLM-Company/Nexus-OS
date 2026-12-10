import { it, expect } from "vitest";
import { TableGenerationService } from "../src/table-generation-service.js";
import type { TableAiEditInput } from "@cosmora/contracts/data-table-ai-edit";
const input: TableAiEditInput = {
  brief: "Исправь число",
  range: { row: 3, column: 2, rows: 1, columns: 1 },
  headers: ["Cost"],
  types: ["number"],
  cells: [[{ value: "10", formula: false }]],
  allowFormulas: false
};
it("uses the same consent and scoped proposal validator as generation", async () => {
  let calls = 0;
  const service = new TableGenerationService(
    ({ prompt }) => {
      calls++;
      expect(JSON.parse(prompt.input)).toEqual(input);
      return Promise.resolve(
        JSON.stringify({ changes: [{ row: 3, column: 2, value: "20", formula: false }], notes: [] })
      );
    },
    () => 0,
    () => true
  );
  const scope = { owner_id: "owner", project_id: "project" };
  await expect(service.edit(scope, input, false, new AbortController().signal)).rejects.toThrow(
    "DENIED"
  );
  expect(
    (await service.edit(scope, input, true, new AbortController().signal)).changes[0]?.before.value
  ).toBe("10");
  expect(calls).toBe(1);
  await service.stop();
});
