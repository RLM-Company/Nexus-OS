import { expect, test } from "@playwright/test";

test("verified event opens one saved Stars draft even after a lost consent response", async ({
  page,
  request
}) => {
  test.setTimeout(80000);
  const response = await request.post("/api/v1/projects", {
    data: { initial_message: "Сверка отчёта", client_message_id: crypto.randomUUID() }
  });
  expect(response.status()).toBe(201);
  const project = ((await response.json()) as { project: { id: string } }).project.id;
  expect(
    (
      await request.put("/api/v1/projects/" + project + "/autonomy-profile", {
        data: { base_level: "A2", overrides: [], expected_version: 1 }
      })
    ).status()
  ).toBe(200);
  const made = await request.post("/api/v1/projects/" + project + "/workflows", {
    data: {
      client_creation_id: crypto.randomUUID(),
      definition: {
        name: "Сверка отчёта",
        description: "Scheduled report from allowed project files",
        parameters: [{ id: "topic", label: "Тема", type: "text", required: true }],
        nodes: [
          {
            id: "report",
            title: "Подготовить отчёт",
            goal: "Create result.md about {{topic}}. Use only supplied project files.",
            depends_on: []
          }
        ],
        requirements: ["work.files.create"],
        expected_results: ["result.md"],
        conditions: [
          {
            id: "source",
            description: "Only supplied project materials may be used",
            kind: "result_check"
          }
        ]
      }
    }
  });
  expect(made.status()).toBe(201);
  const base = "/api/v1/automation";
  const common = {
    project_id: project,
    workflow_id: ((await made.json()) as { id: string }).id,
    definition_version: 1
  };
  const event = {
    source: "files",
    event_type: "file.updated",
    event_id: "report-" + project.slice(0, 8),
    bindings: { topic: "Event topic" }
  };
  const creation = await request.post(base + "/triggers", {
    data: {
      ...common,
      client_request_id: crypto.randomUUID(),
      version_policy: "pinned",
      inputs: event.bindings,
      kind: "event",
      event
    }
  });
  expect(creation.status()).toBe(201);
  const id = ((await creation.json()) as { id: string }).id;
  let writes = 0;
  await page.route("**/triggers/" + id + "/stars-handoff", async (route) => {
    writes++;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    if (writes === 1) return route.abort("failed");
    return route.fulfill({ response });
  });
  await page.goto("/personal-settings#automation-settings");
  const section = page
    .getByRole("group", { name: "Передача в Stars" })
    .filter({ hasText: event.event_id });
  await section.getByRole("button", { name: "Включить черновики Stars" }).click();
  await expect(section).toContainText("Черновики Stars включены");
  expect(writes).toBe(1);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1050 });
    await expect
      .poll(() => section.evaluate((n) => n.scrollWidth - n.clientWidth))
      .toBeLessThanOrEqual(1);
    if (process.env.KOSMORA_CAPTURE_IMPORT)
      await section.screenshot({
        path: process.env.KOSMORA_CAPTURE_IMPORT + "/handoff-" + width + ".png",
        animations: "disabled"
      });
  }
  await page.setViewportSize({ width: 1440, height: 1050 });
  const payload = { ...common, ...event, client_request_id: crypto.randomUUID() };
  expect((await request.post(base + "/events", { data: payload })).status()).toBe(201);
  expect((await request.post(base + "/events", { data: payload })).status()).toBe(200);
  const runs = async () =>
    (
      (await (await request.get(base + "/runs?trigger_id=" + id)).json()) as {
        items: { status: string; stars_mission_id?: string; dag_id?: string }[];
      }
    ).items;
  await expect
    .poll(async () => (await runs()).map((x) => x.status), { timeout: 40000 })
    .toEqual(["succeeded"]);
  const completed = (await runs())[0]!;
  const archive = await request.get(
    "/api/v1/projects/" + project + "/work-dags/" + completed.dag_id + "/results.zip"
  );
  expect(archive.status()).toBe(200);
  const bytes = await archive.body();
  expect(bytes.readUInt32LE(0)).toBe(0x04034b50);
  expect(bytes.includes(Buffer.from("result.md"))).toBe(true);
  const mission = completed.stars_mission_id;
  expect(mission).toMatch(/^mission-work-/);
  await page.reload();
  await section.getByRole("button", { name: "Отключить передачу" }).click();
  await expect(section).toHaveCount(0);
  expect(writes).toBe(2);
  const link = page.locator('a[href="/stars?mission=' + mission + '"]');
  await link.click();
  await expect(page.getByText(/Проверь результаты процедуры Koswork/).first()).toBeVisible();
  await page.getByRole("button", { name: "Подготовить план сохранённой миссии" }).click();
  const files = page.getByRole("region", { name: "Файлы из Koswork" });
  await expect(files).toContainText("result.md");
  await expect(files.getByRole("checkbox")).toHaveCount(0);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1050 });
    if (width === 390) await page.reload();
    await expect(files).toContainText("result.md");
    await expect
      .poll(() => files.evaluate((n) => n.scrollWidth - n.clientWidth))
      .toBeLessThanOrEqual(1);
    if (process.env.KOSMORA_CAPTURE_IMPORT)
      await files.screenshot({
        path: process.env.KOSMORA_CAPTURE_IMPORT + "/files-" + width + ".png",
        animations: "disabled"
      });
  }
  // The handoff and restored mission above use the server. Isolate the
  // consent control from Agent Studio provisioning and external execution.
  await page.route("**/agent-studio/teams/plan", (route) =>
    route.fulfill({
      json: {
        items: ["Менеджер", "Аналитик", "Редактор"].map((task, i) => ({
          instance_id: "instance-" + i,
          blueprint: { task_contract: task }
        }))
      }
    })
  );
  await page.getByRole("button", { name: "Подготовить состав Agent Studio" }).click();
  const manager = page.getByRole("combobox", { name: "Менеджер команды" });
  await manager.selectOption("instance-0");
  const consent = files.getByRole("checkbox");
  await expect(consent).not.toBeChecked();
  await consent.check();
  await manager.selectOption("instance-1");
  await expect(consent).not.toBeChecked();
  await consent.check();
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 1050 });
    await expect
      .poll(() => files.evaluate((n) => n.scrollWidth - n.clientWidth))
      .toBeLessThanOrEqual(1);
    if (process.env.KOSMORA_CAPTURE_IMPORT)
      await files.screenshot({
        path: process.env.KOSMORA_CAPTURE_IMPORT + "/consent-" + width + ".png",
        animations: "disabled"
      });
  }
  await page.reload();
  await expect(files.getByRole("checkbox")).toHaveCount(0);
});
