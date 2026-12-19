import { expect, test } from "@playwright/test";

test.use({ extraHTTPHeaders: { "x-kosmora-e2e-chat-owner": "stars-scale" } });

/**
 * A04: a 100-agent synthetic team must stay readable and navigable.
 * No model, no paid request, no device: only the real map UI and its search,
 * paging and selection. Timing bounds are deliberately generous for CI.
 */
test("Stars map stays navigable with 100 synthetic agents", async ({ page, request }) => {
  test.setTimeout(120_000);
  const clientRequestId = crypto.randomUUID();
  const name = "Stars scale " + clientRequestId;
  const departments = Array.from({ length: 10 }, (_, i) => ({
    id: `dept-${i}`,
    name: `Отдел ${i}`,
    autonomy: "A2" as const,
    parent_id: null
  }));
  const participants = Array.from({ length: 100 }, (_, i) => ({
    id: `agent-${i}`,
    name: `Агент ${i}`,
    kind: "agent" as const,
    autonomy: "A2" as const,
    status: "active" as const,
    agent_profile: {
      function: i % 10 === 0 ? "Руководитель" : "Исполнитель",
      behavior: "Синтетический тест масштаба",
      instructions: "",
      lifetime: "permanent" as const
    }
  }));
  const assignments = participants.map((p, i) => ({
    id: `job-${i}`,
    participant_id: p.id,
    department_id: "dept-0",
    manager_assignment_id: i === 0 ? null : "job-0",
    role:
      i === 0 ? ("chief" as const) : i % 10 === 1 ? ("manager" as const) : ("executor" as const),
    title: p.agent_profile.function,
    autonomy: "A2" as const
  }));
  const created = await request.post("/api/v1/stars/organizations", {
    data: {
      client_request_id: clientRequestId,
      configuration: {
        name,
        autonomy: "A3",
        departments,
        participants,
        assignments
      }
    },
    headers: { "idempotency-key": crypto.randomUUID() }
  });
  expect(created.ok(), await created.text()).toBe(true);
  const org = (await created.json()) as { id: string; team_scope: string };
  const started = Date.now();
  await page.addInitScript(() => localStorage.setItem("stars.intro.18", "1"));
  await page.goto(`/stars/organizations?team=${encodeURIComponent(org.team_scope ?? org.id)}`);
  const map = page.getByRole("region", { name: "Карта агентов", exact: true });
  await expect(map).toBeVisible();
  // The org map renders every agent as a planet; 100 agents must still render
  // within the bound and expose each planet for direct selection.
  await expect(map.locator('[data-planet="agent-0"]')).toBeVisible();
  await expect(map.locator('[data-planet="agent-99"]')).toHaveCount(1);
  const elapsed = Date.now() - started;
  expect(elapsed, "100-agent map must render within 30s").toBeLessThan(30_000);

  // Direct selection of an agent far down the roster must work.
  await map.locator('[data-planet="agent-99"]').click();
  await expect(map.locator('[data-planet="agent-99"]')).toHaveAttribute("aria-pressed", "true");
});
