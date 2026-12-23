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
    }
  );
