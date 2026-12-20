import { expect, test } from "@playwright/test";

test.use({ extraHTTPHeaders: { "x-kosmora-e2e-chat-owner": "stars-list" } });

/** A04: the compact list mode keeps the same agents, selection and paging as
 * the planet grid. No model call; a synthetic mission is enough. */
test("Stars map switches between planets and a compact list without losing selection", async ({
  page,
  request
}) => {
  test.setTimeout(60_000);
  const project = await request.post("/api/v1/projects/empty", {
    data: { title: "Stars list", client_project_id: crypto.randomUUID() }
  });
  expect(project.ok()).toBe(true);
  const { project: createdProject } = (await project.json()) as { project: { id: string } };
  const goal = "Сверить список " + crypto.randomUUID().slice(0, 8);
  const mission = await request.post("/api/v1/stars/missions", {
    data: {
      client_request_id: crypto.randomUUID(),
      team_scope: createdProject.id,
      goal
    },
    headers: { "idempotency-key": crypto.randomUUID() }
  });
  expect(mission.ok()).toBe(true);
  const { id, version } = (await mission.json()) as { id: string; version: number };
  const events = "/api/v1/stars/missions/" + id + "/events";
  const send = async (body: Record<string, unknown>) => {
    const response = await request.post(events, {
      data: body,
      headers: { "idempotency-key": crypto.randomUUID() }
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json() as Promise<{ version: number }>;
  };
  let state = await send({ type: "brief", goal, expected_version: version });
  state = await send({
    type: "plan",
    agents: [
      { id: "chief", role: "manager", task: "Собрать итог", context_scopes: [createdProject.id] },
      { id: "worker", role: "executor", task: "Сверить цены", context_scopes: [createdProject.id] },
      { id: "senior", role: "senior", task: "Проверить", context_scopes: [createdProject.id] }
    ],
    expected_version: state.version
  });
  void state;
  await page.goto("/stars?mission=" + id);
  const map = page.getByRole("region", { name: "Карта команды" });
  await expect(map.getByRole("button", { name: /^worker\b/ })).toBeVisible();
  await map.getByRole("switch", { name: "Компактный список" }).click();
  await expect(map.locator('[data-view="list"]')).toHaveCount(4);
  await map.getByRole("button", { name: /^worker\b/ }).click();
  await expect(map.getByRole("button", { name: /^worker\b/ })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await map.getByRole("switch", { name: "Планеты" }).click();
  await expect(map.getByRole("button", { name: /^worker\b/ })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
});
