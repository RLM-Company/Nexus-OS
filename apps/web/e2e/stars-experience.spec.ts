import { test, expect } from "@playwright/test";
for (const width of [1440, 390])
  test(
    "Stars experience requires fresh scope confirmation at " + width,
    async ({ page, request }, info) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const id = crypto.randomUUID();
      const seed = await request.post("/api/v1/stars/organizations", {
        headers: { "idempotency-key": id },
        data: {
          client_request_id: id,
          configuration: {
            name: "Мастерская " + id.slice(0, 5),
            autonomy: "A3",
            departments: [{ id: "d", name: "Исследования", parent_id: null, autonomy: "A2" }],
            participants: [
              {
                id: "p",
                name: "Лира",
                kind: "agent",
                autonomy: "A2",
                agent_profile: {
                  function: "Аналитик",
                  behavior: "Проверяй факты",
                  instructions: "",
                  lifetime: "permanent"
                }
              }
            ],
            assignments: [
              {
                id: "job",
                participant_id: "p",
                department_id: "d",
                manager_assignment_id: null,
                role: "executor",
                title: "Аналитик",
                autonomy: "A2"
              }
            ]
          }
        }
      });
      expect(seed.ok(), await seed.text()).toBe(true);
      const { team_scope } = (await seed.json()) as { team_scope: string };
      const draft = await request.post("/api/v1/projects/empty", {
        data: { title: "Смета", client_project_id: crypto.randomUUID() }
      });
      expect(draft.ok()).toBe(true);
      const project = await request.post("/api/v1/projects", {
        data: { initial_message: "План закупок", client_message_id: crypto.randomUUID() }
      });
      expect(project.ok()).toBe(true);
      const projectId = ((await project.json()) as { project: { id: string } }).project.id;
      await page.addInitScript(() => localStorage.setItem("stars.intro.18", "1"));
      await page.goto("/stars/organizations?team=" + encodeURIComponent(team_scope));
      const chat = page.locator('[data-destination="chat"]');
      await expect(chat).toBeAttached();
      if (!(await chat.isVisible()))
        await page.getByRole("button", { name: "Разделы Stars", exact: true }).click();
      await chat.click();
      await page.getByRole("button", { name: "Запросить ответ" }).click();
      const scope = page.getByLabel("Опыт агентов", { exact: true });
      await expect(scope).toHaveValue("off");
      await expect(
        page.getByLabel("Проект для ответа агента").locator('option[value="' + projectId + '"]')
      ).toHaveCount(1);
      await expect(
        page
          .getByLabel("Проект для ответа агента")
          .locator('option[value="' + (await draft.json()).project.id + '"]')
      ).toHaveCount(0);
      await page.getByLabel("Проект для ответа агента").selectOption(projectId);
      const ack = page.getByRole("checkbox", { name: /Разрешаю модельный запрос/ });
      await ack.check();
      await scope.selectOption("personal");
      await expect(ack).not.toBeChecked();
      await ack.check();
      await scope.selectOption("network");
      await expect(ack).not.toBeChecked();
      const note = page.getByText(/Общие кейсы доступны по прямым/);
      await expect(note).toBeVisible();
      await note.scrollIntoViewIfNeeded();
      await expect(page.getByText(/Операция не подтверждена/)).toHaveCount(0);
      await page.screenshot({
        path: info.outputPath("cases-" + width + ".png"),
        animations: "disabled"
      });
      const input = page.getByLabel("Сообщение в чат", { exact: true });
      await input.fill("Подготовь сводку по закупкам");
      await ack.check();
      const dispatch = page.waitForResponse(
        (r) => r.url().endsWith("/dispatch") || (r.url().includes("/task-plans") && !r.ok()),
        {
          timeout: 15000
        }
      );
      await input.press("Enter");
      const response = await dispatch;
      expect(response.ok(), String(response.status())).toBe(true);
      expect(response.request().postDataJSON()).toMatchObject({
        communication: { experience: "network" }
      });
      // Simulate only the completed model output. Use the real conversation, graph and skills API.
      const draftSkill = {
        name: "Проверка сметы",
        summary: "Перед согласованием",
        instructions: "Проверить суммы."
      };
      const library = "/api/v1/owner-skills";
      const created = await request.post(library, {
        headers: { "idempotency-key": crypto.randomUUID() },
        data: draftSkill
      });
      expect(created.ok(), await created.text()).toBe(true);
      const skill = (await created.json()) as { id: string };
      const graphId = (response.request().postDataJSON() as { graph_id: string }).graph_id;
      const workId = crypto.randomUUID();
      const entry = {
        situation: "Закупки",
        action: "Сравнили цены",
        outcome: "Нашли расхождение",
        lesson: "Проверить валюту.",
        result: "worked"
      };
      await page.route("**/projects/" + projectId + "/work", (route) =>
        route.fulfill({
          json: {
            items: [
              {
                id: workId,
                status: "completed",
                review: { verdict: "PASS" },
                dag_binding: {
                  graph_id: graphId,
                  node_id: "reply",
                  organization_communication: { experience: "network" }
                },
                draft: { files: [{ name: "stars-case.json", content: JSON.stringify(entry) }] }
              }
            ]
          }
        })
      );
      await page.getByText("Опыт · по связям", { exact: true }).click();
      await page.getByRole("button", { name: "Улучшить существующий навык" }).click();
      await page.getByLabel("Навык для обновления").selectOption(skill.id);
      const save = page.getByRole("button", { name: "Сохранить версию 2" });
      await expect(save).toBeVisible();
      await save.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: info.outputPath("lesson-" + width + ".png"),
        animations: "disabled"
      });
      const read = async () =>
        (await (await request.get(library + "/" + skill.id)).json()) as {
          versions: Array<{ version: number; instructions: string }>;
        };
      expect((await read()).versions).toHaveLength(1);
      await save.click();
      await expect(
        page.getByText(/В личных инструментах · Проверка сметы · версия 2/)
      ).toBeVisible();
      const { versions } = await read();
      expect(versions).toHaveLength(2);
      expect(versions.find((v) => v.version === 1)?.instructions).toBe(draftSkill.instructions);
      expect(versions.find((v) => v.version === 2)?.instructions).toContain(entry.lesson);
    }
  );

for (const width of [1440, 390])
  test("Stars assignment comparison " + width, async ({ page, request }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const id = crypto.randomUUID();
    const people = [
      ["a", "Лира", "Аналитик"],
      ["b", "Орион", "Редактор"],
      ["c", "Альтаир", "Редактор"]
    ] as const;
    const seed = await request.post("/api/v1/stars/organizations", {
      headers: { "idempotency-key": id },
      data: {
        client_request_id: id,
        configuration: {
          name: "Редакция " + id.slice(0, 5),
          autonomy: "A3",
          departments: [{ id: "d", name: "Тексты", parent_id: null, autonomy: "A2" }],
          participants: people.map(([id, name, role]) => ({
            id,
            name,
            kind: "agent",
            autonomy: id === "c" ? "A1" : "A2",
            agent_profile: {
              function: role,
              behavior: "Проверяй факты",
              instructions: "",
              lifetime: "permanent"
            }
          })),
          assignments: people.map(([id, , title]) => ({
            id: "job" + id,
            participant_id: id,
            department_id: "d",
            manager_assignment_id: null,
            role: "executor",
            title,
            autonomy: id === "c" ? "A1" : "A2"
          }))
        }
      }
    });
    expect(seed.ok(), await seed.text()).toBe(true);
    const { team_scope } = (await seed.json()) as { team_scope: string };
    await page.addInitScript(() => localStorage.setItem("stars.intro.18", "1"));
    await page.goto("/stars/organizations?team=" + encodeURIComponent(team_scope));
    const tasks = page.locator('[data-destination="tasks"]');
    await expect(tasks).toBeAttached();
    if (!(await tasks.isVisible()))
      await page.getByRole("button", { name: "Разделы Stars", exact: true }).click();
    await tasks.click();
    const panel = page.getByRole("region", { name: "Поручения организации" });
    await panel.getByRole("button", { name: "Добавить задачу" }).click();
    await panel.getByLabel("Название плана").fill("Выпуск журнала");
    await panel.getByLabel("Название задачи").fill("Редактура статьи");
    await panel.getByLabel("Цель задачи").fill("Проверить текст статьи");
    await panel.getByRole("button", { name: "Подобрать исполнителя" }).click();
    const compare = panel.getByRole("group", { name: "Сравнение исполнителей" });
    await expect(compare.locator("b").first()).toHaveText("Орион · Редактор");
    await expect(compare).not.toContainText("Альтаир");
    await compare.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: info.outputPath("routing-" + width + ".png"),
      animations: "disabled"
    });
    await compare.getByRole("button", { name: "Назначить · Орион" }).click();
    await expect(panel.getByLabel("Должность исполнителя")).toHaveValue("jobb");
    const post = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/task-plans")
    );
    await panel.getByRole("button", { name: "Сохранить план поручений" }).click();
    const saved = await post;
    expect(saved.ok()).toBe(true);
    expect(await saved.json()).toMatchObject({
      execution_enabled: false,
      nodes: [{ assignment_id: "jobb" }]
    });
  });
