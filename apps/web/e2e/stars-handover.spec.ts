import type { OrganizationTaskPlanView } from "@cosmora/contracts";
import { test, expect } from "@playwright/test";
for (const width of [1440, 390])
  test("Stars transfers unfinished tasks at " + width, async ({ page, request }, info) => {
    test.setTimeout(120000);
    await page.setViewportSize({ width, height: 844 });
    const base = "/api/v1/stars/organizations";
    const participants = ["Лира", "Вега"].map((name, i) => ({
      name,
      id: "p" + i,
      kind: "agent",
      autonomy: "A2",
      agent_profile: {
        function: "Аналитик",
        behavior: "Проверяй факты",
        instructions: "",
        lifetime: "permanent"
      }
    }));
    const seed = await request.post(base, {
      data: {
        client_request_id: crypto.randomUUID(),
        configuration: {
          name: "Студия",
          autonomy: "A2",
          departments: [{ id: "d", name: "Исследования", parent_id: null, autonomy: "A2" }],
          participants,
          assignments: participants.map((p, i) => ({
            id: "a" + i,
            participant_id: p.id,
            department_id: "d",
            manager_assignment_id: null,
            role: "executor",
            title: "Аналитик",
            autonomy: "A2"
          }))
        }
      }
    });
    expect(seed.ok(), await seed.text()).toBe(true);
    const scope = encodeURIComponent(((await seed.json()) as { team_scope: string }).team_scope);
    const url = base + "/" + scope + "/task-plans";
    const plan = await request.post(url, {
      data: {
        client_request_id: crypto.randomUUID(),
        expected_version: 1,
        title: "Смета",
        nodes: [
          {
            id: "check",
            title: "Проверить расчёты",
            goal: "Сверить расходы",
            assignment_id: "a0",
            depends_on: []
          }
        ]
      }
    });
    expect(plan.ok(), await plan.text()).toBe(true);
    await page.addInitScript(() => localStorage.setItem("stars.intro.18", "1"));
    await page.goto("/stars/organizations?team=" + scope);
    await page.locator('[data-planet="p0"]').click();
    await page.getByRole("button", { name: "Удалить агента", exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Удалить агента", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Передача поручений" });
    await expect(dialog).toContainText("Проверить расчёты");
    await dialog.getByRole("combobox").selectOption("a1");
    await dialog.screenshot({ animations: "disabled", path: info.outputPath("handover.png") });
    const response = page.waitForResponse(
      (r) => r.request().method() === "PUT" && r.url().endsWith(scope)
    );
    await dialog.getByRole("button", { name: "Передать и сохранить" }).click();
    const result = await response;
    expect(result.ok(), await result.text()).toBe(true);
    await page.reload();
    await expect(page.locator('[data-planet="p1"]')).toBeVisible();
    await expect(page.locator('[data-planet="p0"]')).toHaveCount(0);
    const { items } = (await (await request.get(url)).json()) as {
      items: OrganizationTaskPlanView[];
    };
    expect(items[0]!.input.nodes[0]!.assignment_id).toBe("a1");
    expect(items[0]!.organization_version).toBe(2);
    await page.locator('[data-planet="p1"]').click();
    await page.getByRole("button", { name: "Параметры", exact: true }).click();
    const goal = page.getByRole("textbox", { name: /Индивидуальная цель/ });
    await goal.fill("Сократить число ошибок в смете");
    await goal.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("goal.png"), animations: "disabled" });
    const saved = page.waitForResponse(
      (r) => r.request().method() === "PUT" && r.url().endsWith(scope)
    );
    await page.getByRole("button", { name: "Сохранить параметры", exact: true }).click();
    expect((await saved).ok()).toBe(true);
    await page.reload();
    await page.locator('[data-planet="p1"]').click();
    await expect(page.getByText("Сократить число ошибок в смете", { exact: true })).toBeVisible();
  });
