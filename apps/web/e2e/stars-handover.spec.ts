import type { OrganizationTaskPlanView } from "@cosmora/contracts";
import { test, expect, type APIRequestContext } from "@playwright/test";
for (const width of [1440, 390])
  test("Stars transfers unfinished tasks at " + width, async ({ page, request }, info) => {
    test.setTimeout(120000);
    await page.setViewportSize({ width, height: 844 });
    const { scope, url } = await team(request);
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

async function team(request: APIRequestContext) {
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
  return { scope, url, planId: ((await plan.json()) as { id: string }).id };
}
for (const width of [1440, 390])
  test(
    "Stars confirms an unchanged parallel plan after restart at " + width,
    async ({ page, request }, info) => {
      test.setTimeout(120000);
      await page.setViewportSize({ width, height: 844 });
      const { scope, url, planId } = await team(request);
      const graph = {
        id: crypto.randomUUID(),
        title: "Смета",
        project_id: "project",
        version: 5,
        mode: "active",
        organization_stage: {
          team_scope: decodeURIComponent(scope),
          organization_version: 1,
          plan_id: planId,
          plan_version: 1,
          assignments: []
        },
        nodes: [
          {
            id: "check",
            title: "Проверить расчёты",
            status: "blocked",
            blocked_reason: "ORGANIZATION_PARALLEL_PAUSED",
            attempts: [],
            artifacts: [],
            depends_on: []
          }
        ],
        organization_parallel: {
          status: "paused",
          reason: "RESTART_REQUIRES_RESUME",
          node_ids: ["check"],
          max_parallel: 2,
          expires_at: new Date(Date.now() + 600000).toISOString()
        }
      };
      await page.route("**/api/v1/projects", (route) =>
        route.fulfill({ json: { items: [{ id: "project", title: "Расходы" }] } })
      );
      await page.route("**/api/v1/projects/project/work-dags", (route) =>
        route.fulfill({ json: { items: [graph] } })
      );
      await page.route("**/api/v1/projects/project/work-dags/" + graph.id, (route) =>
        route.fulfill({ json: graph })
      );
      const receipts: unknown[] = [];
      await page.route("**" + url + "/" + planId + "/resume-parallel", (route) => {
        receipts.push(route.request().postDataJSON());
        graph.version++;
        graph.organization_parallel.status = "running";
        graph.organization_parallel.reason = "";
        return route.fulfill({ json: { graph_id: graph.id } });
      });
      await page.addInitScript(() => localStorage.setItem("stars.intro.18", "1"));
      await page.goto("/stars/organizations?team=" + scope);
      if (width === 390)
        await page.getByRole("button", { name: "Разделы Stars", exact: true }).click();
      await page.locator('[data-destination="tasks"]').click();
      await page.getByRole("button", { name: "Показать планы команды" }).click();
      await page.getByText("Исполнение Work DAG", { exact: true }).click();
      await page.getByRole("button", { name: "Загрузить проекты", exact: true }).click();
      await page.getByLabel("Проект исполнения").selectOption("project");
      const resume = page.getByRole("button", { name: "Продолжить параллельное исполнение" });
      await expect(resume).toBeDisabled();
      await page.getByLabel("Подтверждаю расход модельных запросов", { exact: true }).check();
      await expect(resume).toBeDisabled();
      await page.getByLabel("Разрешаю передачу проверенных результатов зависимостей").check();
      await expect(resume).toBeEnabled();
      await expect(page.getByText(/Проверить расчёты · Ожидает подтверждения/)).toBeVisible();
      await resume.evaluate((el) => el.scrollIntoView({ block: "end" }));
      await page.screenshot({ path: info.outputPath("resume.png"), animations: "disabled" });
      await resume.click();
      await expect(page.getByText("Сервер подтвердил продолжение плана.")).toBeVisible();
      expect(receipts).toEqual([
        {
          graph_id: graph.id,
          expected_graph_version: 5,
          project_id: "project",
          expected_plan_version: 1,
          expected_organization_version: 1,
          confirm: true,
          acknowledge_cost: true,
          acknowledge_dependency_sharing: true
        }
      ]);
      await page.route("**" + url + "/" + planId + "/pause-parallel", (route) => {
        receipts.push(route.request().postDataJSON());
        graph.version++;
        graph.organization_parallel.status = "paused";
        graph.organization_parallel.reason = "OWNER_PAUSED";
        return route.fulfill({ json: { graph_id: graph.id } });
      });
      await expect(resume).toHaveCount(0);
      await page.getByRole("button", { name: "Приостановить очередь" }).click();
      await expect(page.getByText("Запуск следующих задач приостановлен")).toBeVisible();
      await expect(resume).toBeDisabled();
      expect(receipts[1]).toEqual({ graph_id: graph.id, expected_graph_version: 6 });
      expect(receipts).toHaveLength(2);
    }
  );
