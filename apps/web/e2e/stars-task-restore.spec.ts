import { expect, test } from "@playwright/test";

test("recurring team schedules keep the past Stars link across reload", async ({
  page,
  request
}) => {
  const id = crypto.randomUUID();
  const made = await request.post("/api/v1/projects/empty", {
    data: { title: "Repeated", client_project_id: id }
  });
  expect(made.status()).toBe(201);
  const goal = "Сверка " + id.slice(0, 8);
  const schedule = await request.post("/api/v1/scheduled-dispatches", {
    data: {
      client_request_id: crypto.randomUUID(),
      kind: "team_task",
      mode: "daily",
      due_at: new Date(Date.now() - 60000).toISOString(),
      text: goal,
      project_id: id,
      time_zone: "Europe/Moscow"
    }
  });
  expect(schedule.status()).toBe(201);
  const key = ((await schedule.json()) as { id: string }).id;
  await expect
    .poll(
      async () => {
        const r = await request.get("/api/v1/scheduled-dispatches");
        return (
          (await r.json()) as { occurrences: { schedule_id: string; mission_id?: string }[] }
        ).occurrences.some((e) => e.schedule_id === key && !!e.mission_id);
      },
      { timeout: 20000 }
    )
    .toBe(true);
  await page.goto("/personal-settings#scheduled-dispatches");
  const row = page
    .getByRole("listitem")
    .filter({ hasText: goal })
    .filter({ hasText: "Миссия Stars подготовлена" });
  await expect(row).toHaveCount(1);
  await page.reload();
  await row.getByRole("link", { name: "Открыть миссию Stars" }).click();
  await expect(page.getByText(goal, { exact: true })).toBeVisible();
  expect((await request.delete("/api/v1/scheduled-dispatches/" + key)).ok()).toBe(true);
});
test("reopens an exact saved Stars mission and never substitutes a recent mission for a broken link", async ({
  page,
  request
}) => {
  const projectResponse = await request.post("/api/v1/projects/empty", {
    data: { title: "Stars task observation", client_project_id: crypto.randomUUID() }
  });
  expect(projectResponse.status()).toBe(201);
  const { project } = (await projectResponse.json()) as { project: { id: string } };
  const marker = crypto.randomUUID().slice(0, 8);
  const one = `Сверить поставщиков ${marker}`;
  const two = `Проверить смету ${marker}`;
  async function create(goal: string) {
    const response = await request.post("/api/v1/stars/missions", {
      data: { client_request_id: crypto.randomUUID(), team_scope: project.id, goal }
    });
    expect(response.ok()).toBe(true);
    return response.json() as Promise<{ id: string }>;
  }
  const first = await create(one);
  await create(two);
  await page.goto(`/stars?mission=${first.id}`);
  await expect(page.getByText(one, { exact: true })).toBeVisible();
  await expect(page.getByText(two, { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText(one, { exact: true })).toBeVisible();
  await page.goto(`/stars?mission=${crypto.randomUUID()}`);
  await expect(page.getByText("Сохранённая миссия недоступна.", { exact: true })).toBeVisible();
  await expect(page.getByText(one, { exact: true })).toHaveCount(0);
  await expect(page.getByText(two, { exact: true })).toHaveCount(0);
});

test("the server prepares a due team draft and the owner opens and plans the same mission", async ({
  page,
  request
}) => {
  const projectId = crypto.randomUUID();
  const project = await request.post("/api/v1/projects/empty", {
    data: { title: "Stars schedule", client_project_id: projectId }
  });
  expect(project.status()).toBe(201);
  const goal = "Проверить комплектность " + crypto.randomUUID().slice(0, 8);
  const created = await request.post("/api/v1/scheduled-dispatches", {
    data: {
      client_request_id: crypto.randomUUID(),
      kind: "team_task",
      mode: "once",
      due_at: new Date(Date.now() - 60_000).toISOString(),
      text: goal,
      project_id: projectId
    }
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  let mission = "";
  await expect
    .poll(
      async () => {
        const list = await request.get("/api/v1/scheduled-dispatches");
        const { items } = (await list.json()) as { items: { id: string; mission_id?: string }[] };
        mission = items.find((item) => item.id === id)?.mission_id ?? "";
        return mission;
      },
      { timeout: 20_000 }
    )
    .not.toBe("");
  await page.goto("/personal-settings#scheduled-dispatches");
  await page.locator(`a[href="/stars?mission=${mission}"]`).click();
  await expect(page.getByText(goal, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Подготовить план сохранённой миссии" }).click();
  // An empty project is still a draft: planning is allowed, execution is fenced.
  await expect(page.getByText("Работа команды доступна после активации проекта.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Подготовить состав Agent Studio" })).toHaveCount(
    0
  );
  await page.reload();
  await expect(page.getByText(goal, { exact: true })).toBeVisible();
  await expect(page.getByText("Работа команды доступна после активации проекта.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Открыть проект в Kosmora" })).toHaveAttribute(
    "href",
    `/?project=${projectId}`
  );
  const org = page.getByRole("region", { name: "Состав постоянной команды" });
  await org.getByRole("button", { name: "Создать состав" }).click();
  await org.getByLabel("Имя или ID агента").fill("chief");
  await org.getByRole("button", { name: "Сохранить состав" }).click();
  await org.getByRole("button", { name: "Добавить агента" }).click();
  await org.getByLabel("Имя или ID агента").fill("worker");
  await org.getByLabel("Руководитель").selectOption("chief");
  await org.getByLabel("Зоны через запятую").fill("смета, документы");
  await org.getByRole("button", { name: "Сохранить состав" }).click();
  await org.getByRole("button", { name: "Приостановить worker" }).click();
  await expect(org.getByRole("button", { name: "Возобновить worker" })).toBeVisible();
  await page.reload();
  await org.getByRole("button", { name: "Возобновить worker" }).click();
  await expect(org.getByRole("button", { name: "Приостановить worker" })).toBeVisible();
  page.once("dialog", (dialog) => void dialog.accept());
  await org.getByRole("button", { name: "Удалить worker" }).click();
  await expect(org.getByText("удалён", { exact: false })).toBeVisible();
  const state = await request.get("/api/v1/stars/missions/" + mission);
  expect(await state.json()).toMatchObject({
    id: mission,
    team_scope: projectId,
    stage: "working"
  });
});
