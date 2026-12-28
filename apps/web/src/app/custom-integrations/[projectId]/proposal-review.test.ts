import { describe, expect, it } from "vitest";
import type { Review } from "./execution";
import { matchesReview, type ProposalEntry } from "./proposal-review";

const row: ProposalEntry = {
  connector_id: "crm",
  operation_id: "edit",
  proposal_id: "proposal",
  generation: "grant",
  mode: "stars",
  subject_id: "work-1",
  variant_count: 1
};
const plan = { method: "PATCH", url: "https://api.example.com/orders/1", body: '{"qty":1}' };
const review: Review = {
  ...row,
  subject_id: "work-1",
  project_id: "project",
  project_title: "Поставки",
  execution_authorized: false,
  revision: 1,
  plan
};
const second = { ...plan, body: '{"qty":2}' };

describe("connector proposal cards", () => {
  it("binds by ID even if the project title changes", () => {
    expect(matchesReview("project", row, { ...review, project_title: "Новый заголовок" })).toBe(
      true
    );
    expect(matchesReview("other", row, review)).toBe(false);
    expect(
      matchesReview(
        "project",
        { ...row, variant_count: 2 },
        {
          ...review,
          alternative_plan: second
        }
      )
    ).toBe(true);
  });

  it.each([
    { generation: "stale" },
    { mode: "work" as const },
    { subject_id: "work-2" },
    { proposal_id: "another" },
    { connector_id: "other" },
    { operation_id: "delete" },
    { revision: 0 },
    { alternative_plan: second },
    { plan: { ...plan, url: "not a URL" } },
    { plan: { ...plan, url: "http://api.example.com/orders/1" } },
    { plan: { ...plan, url: "https://user@api.example.com/orders/1" } }
  ])("rejects a mismatched or invalid response %#", (change) => {
    expect(matchesReview("project", row, { ...review, ...change })).toBe(false);
  });

  it("will not compare proposals for different methods or destinations", () => {
    const pair = { ...row, variant_count: 2 };
    for (const change of [{ method: "POST" }, { url: plan.url + "2" }]) {
      expect(
        matchesReview("project", pair, { ...review, alternative_plan: { ...second, ...change } })
      ).toBe(false);
    }
  });
});
