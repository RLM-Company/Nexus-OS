import { expect, test } from "@playwright/test";
import type { OrganizationCanvasView, StarsOrganization } from "@cosmora/contracts";

test.use({ extraHTTPHeaders: { "x-kosmora-e2e-chat-owner": "b" } });
test("Stars B preserves a dragged planet and satellites, drawn edges and real chat history", async ({
  page,
  request
}) => {
  test.setTimeout(90_000);
  const created = await request.post("/api/v1/stars/organizations", {
    data: {
      client_request_id: crypto.randomUUID(),
      configuration: {
        name: "Stars B " + crypto.randomUUID(),
        autonomy: "A3",
        departments: [{ id: "dept", name: "Команда", autonomy: "A3", parent_id: null }],
        participants: [
          {
            id: "chief",
            name: "Алекс",
            kind: "agent",
            autonomy: "A3",
            status: "active",
            agent_profile: {
              function: "Руководитель",
              behavior: "Проверяет результат",
              instructions: "",
              lifetime: "permanent"
            }
          },
          {
            id: "worker",
            name: "Нова",
            kind: "agent",
            autonomy: "A3",
            status: "active",
            agent_profile: {
              function: "Разработчик",
              behavior: "Готовит код",
              instructions: "",
              lifetime: "permanent"
            }
          },
          {
            id: "satellite",
            name: "Кай",
            kind: "agent",
            autonomy: "A2",
            status: "active",
            agent_profile: {
              function: "Помощник",
              behavior: "Проверяет",
              instructions: "",
              lifetime: "temporary"
            }
          }
        ],
        assignments: [
          {
            id: "chief-job",
            participant_id: "chief",
            department_id: "dept",
            manager_assignment_id: null,
            role: "chief",
            title: "Руководитель",
            autonomy: "A3"
          },
          {
            id: "worker-job",
            participant_id: "worker",
            department_id: "dept",
            manager_assignment_id: "chief-job",
            role: "manager",
            title: "Разработка",
            autonomy: "A3"
          },
          {
            id: "satellite-job",
            participant_id: "satellite",
            department_id: "dept",
            manager_assignment_id: "worker-job",
            role: "executor",
            title: "Помощь",
            autonomy: "A2"
          }
        ]
      }
    }
  });
  expect(created.status()).toBe(201);
  const org = (await created.json()) as StarsOrganization;
  const url = "/api/v1/stars/organizations/" + encodeURIComponent(org.team_scope);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("stars.intro.18", "1"));
  await page.goto("/stars/organizations?team=" + encodeURIComponent(org.team_scope));
  const map = page.getByRole("region", { name: "Карта агентов", exact: true });
  const worker = map.locator('[data-planet="worker"]');
  const satellite = map.locator('[data-planet="satellite"]');
  await expect(worker).toBeVisible();
  const studioLink = page.getByRole("link", { name: "Agent Studio", exact: true });
  await expect(studioLink).toBeVisible();
  await expect(studioLink).toHaveAttribute("href", "/agent-studio");
  await expect(satellite).toHaveClass(/satellite/);
  await expect(page.getByRole("button", { name: "Загрузить карту", exact: true })).toBeHidden();
  const before = await worker.boundingBox(),
    moonBefore = await satellite.boundingBox();
  expect(before).not.toBeNull();
  expect(moonBefore).not.toBeNull();
  await page.mouse.move(before!.x + before!.width / 2, before!.y + before!.height / 2);
  await page.mouse.down();
  await page.mouse.move(before!.x + before!.width / 2 + 65, before!.y + before!.height / 2 + 35, {
    steps: 10
  });
  await page.mouse.up();
  const after = await worker.boundingBox(),
    moonAfter = await satellite.boundingBox();
  expect(after!.x - before!.x).toBeCloseTo(65, 0);
  expect(moonAfter!.x - moonBefore!.x).toBeCloseTo(65, 0);
  expect(moonAfter!.y - moonBefore!.y).toBeCloseTo(35, 0);
  await expect
    .poll(
      async () =>
        ((await (await request.get(url + "/canvas")).json()) as OrganizationCanvasView).version
    )
    .toBe(1);
  const saved = (await (await request.get(url + "/canvas")).json()) as OrganizationCanvasView;
  expect(saved.canvas.nodes.find((n) => n.participant_id === "satellite")!.satellite_of).toBe(
    "worker"
  );
  await worker.click({ button: "right" });
  await page.getByRole("button", { name: "Связать с агентом", exact: true }).click();
  await map.locator('[data-planet="chief"]').click();
  await expect(page.getByRole("dialog", { name: "Новая связь" })).toBeVisible();
  await page.getByLabel("Тип связи").selectOption("chat");
  await page.getByLabel("Подпись", { exact: true }).fill("Обсуждают выпуск");
  await page.getByRole("dialog").getByRole("button", { name: "Сохранить", exact: true }).click();

  await expect
    .poll(
      async () =>
        ((await (await request.get(url + "/canvas")).json()) as OrganizationCanvasView).version
    )
    .toBe(2);
  await page.reload();
  await expect(worker).toBeVisible();
  await expect(map.getByRole("button", { name: /Обсуждают выпуск/ })).toBeVisible();
  const zoom = map.locator(".map");
  const distance = async () =>
    Math.abs(
      (await worker.boundingBox())!.x -
        (await map.locator('[data-planet="chief"]').boundingBox())!.x
    );
  const old = await distance();
  await zoom.press("+");
  await expect.poll(distance).toBeGreaterThan(old);
  await worker.click();
  await page.getByRole("button", { name: "Настроить", exact: true }).click();
  await expect(
    page.getByRole("dialog").getByRole("slider", { name: "Уровень разрешений", exact: true })
  ).toBeVisible();
  await page.getByRole("button", { name: "Отмена", exact: true }).click();
  await page.getByRole("navigation").getByRole("button", { name: "Чат", exact: true }).click();
  await page.locator(".talk19:visible").getByRole("button", { name: /Нова/ }).click();
  await page
    .getByRole("textbox", { name: "Сообщение в чат" })
    .fill("Привет, Нова. Проверь структуру проекта.");
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page.getByRole("log")).toContainText("Привет, Нова");
  await page.getByRole("button", { name: "Обновить чат", exact: true }).click();
  await expect(page.locator(".stream19 .mine19>.body19")).toHaveCount(1);
  await page
    .locator(".talk19:visible")
    .getByRole("button", { name: /Общий чат/ })
    .click();
  await expect(page.getByRole("button", { name: "Общий чат", pressed: true })).toBeVisible();
  await expect(page.locator(".talk19:visible")).not.toContainText("Привет, Нова");
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "Карта команды", exact: true })
    .click();
  await page.screenshot({ path: "test-results/stars-console-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".space-mobile").click();
  await expect(studioLink).toBeVisible();
  await expect(studioLink).toHaveAttribute("href", "/agent-studio");
  await page.locator(".stars-navigation [data-destination=map]").click();
  await zoom.press("0");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect((await map.boundingBox())!.width).toBeGreaterThan(350);
  await page.screenshot({ path: "test-results/stars-console-mobile.png", fullPage: true });
});

test("copies an agent safely without history or budget limits", async ({ page, request }) => {
  test.setTimeout(60_000);
  const title = "Копирование Stars " + crypto.randomUUID();
  const created = await request.post("/api/v1/stars/organizations", {
    data: {
      client_request_id: crypto.randomUUID(),
      configuration: {
        name: title,
        autonomy: "A3",
        departments: [{ id: "dept", name: "Команда", autonomy: "A3", parent_id: null }],
        participants: [
          {
            id: "chief",
            name: "Рина",
            kind: "agent",
            autonomy: "A3",
            status: "active",
            resource_limits: { max_model_requests: 5 },
            agent_profile: {
              function: "Руководитель",
              behavior: "Проверяет результат",
              instructions: "Сверяй факты",
              lifetime: "permanent",
              communication: {
                tone: "analytic",
                verbosity: "detailed",
                address: "formal",
                emoji: "none"
              }
            }
          }
        ],
        assignments: [
          {
            id: "chief-job",
            participant_id: "chief",
            department_id: "dept",
            manager_assignment_id: null,
            role: "chief",
            title: "Руководитель",
            autonomy: "A3",
            status: "active",
            instructions: "Работай в пределах проекта"
          }
        ]
      }
    }
  });
  expect(created.status()).toBe(201);
  const org = (await created.json()) as StarsOrganization;
  const url = "/api/v1/stars/organizations/" + encodeURIComponent(org.team_scope);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("stars.intro.18", "1"));
  await page.goto("/stars/organizations?team=" + encodeURIComponent(org.team_scope));

  const map = page.getByRole("region", { name: "Карта агентов", exact: true });
  await map.locator('[data-planet="chief"]').click();
  const duplicate = page.getByRole("button", { name: "Копировать агента", exact: true });
  await expect(duplicate).toBeVisible();
  page.once("dialog", (dialog) => void dialog.accept());
  await duplicate.click();

  await expect
    .poll(async () => {
      const response = await request.get(url);
      if (!response.ok()) return 0;
      const saved = (await response.json()) as {
        version: number;
        configuration: StarsOrganization["configuration"];
        assignments: Array<{ assignment_id: string; available_for_future_execution: boolean }>;
      };
      return saved.version === 2 ? saved.configuration.participants.length : 0;
    })
    .toBe(2);

  const saved = (await (await request.get(url)).json()) as StarsOrganization & {
    assignments: Array<{ assignment_id: string; available_for_future_execution: boolean }>;
  };
  const copy = saved.configuration.participants.find((person) => person.id !== "chief")!;
  expect(copy).toMatchObject({
    name: "Рина (копия)",
    kind: "agent",
    status: "paused",
    autonomy: "A3",
    agent_profile: {
      function: "Руководитель",
      behavior: "Проверяет результат",
      instructions: "Сверяй факты",
      communication: {
        tone: "analytic",
        verbosity: "detailed",
        address: "formal",
        emoji: "none"
      }
    }
  });
  expect(copy).not.toHaveProperty("resource_limits");
  const copiedAssignment = saved.configuration.assignments.find(
    (assignment) => assignment.participant_id === copy.id
  )!;
  expect(copiedAssignment).toMatchObject({
    role: "executor",
    manager_assignment_id: null,
    department_id: "dept",
    status: "active"
  });
  const copiedAuthority = saved.assignments.find(
    (item) => item.assignment_id === copiedAssignment.id
  );
  expect(copiedAuthority).toMatchObject({ available_for_future_execution: false });
  await expect(map.locator(`[data-planet="${copy.id}"]`)).toBeVisible();
  await expect(page.getByText("На паузе", { exact: true })).toBeVisible();
});

test("archives an agent only after its open task is resolved", async ({ page, request }) => {
  test.setTimeout(60_000);
  const title = "Архив Stars " + crypto.randomUUID();
  const created = await request.post("/api/v1/stars/organizations", {
    data: {
      client_request_id: crypto.randomUUID(),
      configuration: {
        name: title,
        autonomy: "A3",
        departments: [{ id: "dept", name: "Команда", autonomy: "A3", parent_id: null }],
        participants: [
          {
            id: "chief",
            name: "Рина",
            kind: "agent",
            autonomy: "A3",
            status: "active",
            agent_profile: {
              function: "Руководитель",
              behavior: "Проверяет результат",
              instructions: "Сверяй факты",
              lifetime: "permanent"
            }
          }
        ],
        assignments: [
          {
            id: "chief-job",
            participant_id: "chief",
            department_id: "dept",
            manager_assignment_id: null,
            role: "chief",
            title: "Руководитель",
            autonomy: "A3",
            status: "active"
          }
        ]
      }
    }
  });
  expect(created.status()).toBe(201);
  const org = (await created.json()) as StarsOrganization;
  const url = "/api/v1/stars/organizations/" + encodeURIComponent(org.team_scope);
  const planResponse = await request.post(url + "/task-plans", {
    data: {
      client_request_id: "archive-task",
      expected_version: 1,
      title: "Задача перед архивом",
      nodes: [
        {
          id: "pending-node",
          title: "Подготовить отчёт",
          goal: "Подготовить отчёт по проекту",
          depends_on: [],
          assignment_id: "chief-job"
        }
      ]
    }
  });
  expect(planResponse.status()).toBe(200);
  const plan = (await planResponse.json()) as { id: string };

  await page.addInitScript(() => localStorage.setItem("stars.intro.18", "1"));
  await page.goto("/stars/organizations?team=" + encodeURIComponent(org.team_scope));
  await page.getByRole("button", { name: "Агенты", exact: true }).click();
  await page.getByText("Расширенная структура и назначения", { exact: true }).click();
  const roster = page.getByRole("region", { name: "Схема организации", exact: true });
  await roster.getByRole("button", { name: /^Рина Агент ·/ }).click();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Переместить в архив", exact: true }).click();
  const rejected = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().includes("/api/v1/stars/organizations/")
  );
  await page.getByRole("button", { name: "Сохранить структуру", exact: true }).click();
  const response = await rejected;
  expect(response.status()).toBe(409);
  expect(await response.json()).toMatchObject({ error: "AGENT_HAS_OPEN_TASKS" });
  const archiveAlert = page.getByRole("alert").filter({
    hasText:
      "Операция заблокирована: передайте, завершите или отмените незавершённые задачи агента."
  });
  await expect(archiveAlert).toBeVisible();

  const blocked = (await (await request.get(url)).json()) as StarsOrganization;
  expect(blocked.version).toBe(1);
  expect(blocked.configuration.participants[0]!.archived).not.toBe(true);

  const accepted = await request.post(url + "/task-plans/" + plan.id + "/report", {
    data: {
      expected_plan_version: 1,
      expected_organization_version: 1,
      node_id: "pending-node",
      action: "accept_report",
      report: "Владелец подтверждает, что задача завершена и активного исполнения нет."
    }
  });
  expect(accepted.status()).toBe(200);

  await page.getByRole("button", { name: "Сохранить структуру", exact: true }).click();
  await expect
    .poll(async () => {
      const response = await request.get(url);
      if (!response.ok()) return false;
      const saved = (await response.json()) as StarsOrganization;
      return saved.version === 2 && saved.configuration.participants[0]!.archived === true;
    })
    .toBe(true);
  const restore = page.getByRole("button", { name: "Восстановить из архива", exact: true });
  await expect(restore).toBeVisible();
  await restore.click();
  await page.getByRole("button", { name: "Сохранить структуру", exact: true }).click();
  await expect
    .poll(async () => {
      const response = await request.get(url);
      if (!response.ok()) return false;
      const saved = (await response.json()) as StarsOrganization;
      return saved.version === 3 && saved.configuration.participants[0]!.archived !== true;
    })
    .toBe(true);
  await page.getByRole("button", { name: "Карта команды", exact: true }).click();
  const restoredPlanet = page
    .getByRole("region", { name: "Карта агентов", exact: true })
    .locator('[data-planet="chief"]');
  await expect(restoredPlanet).toBeVisible();
});

test("Stars persists agent appearance on the server and reloads it without local preferences", async ({
  page,
  request
}) => {
  test.setTimeout(90_000);
  const created = await request.post("/api/v1/stars/organizations", {
    data: {
      client_request_id: crypto.randomUUID(),
      configuration: {
        name: "Appearance " + crypto.randomUUID(),
        autonomy: "A2",
        departments: [],
        participants: [
          {
            id: "agent",
            name: "Лира",
            kind: "agent",
            autonomy: "A2",
            agent_profile: {
              function: "Исследователь",
              behavior: "Проверяет источники",
              instructions: "",
              lifetime: "permanent"
            }
          }
        ],
        assignments: []
      }
    }
  });
  expect(created.status()).toBe(201);
  const org = (await created.json()) as StarsOrganization;
  const url = "/api/v1/stars/organizations/" + encodeURIComponent(org.team_scope);
  await page.addInitScript(() => localStorage.setItem("stars.intro.18", "1"));
  await page.goto("/stars/organizations?team=" + encodeURIComponent(org.team_scope));
  const planet = page
    .getByRole("region", { name: "Карта агентов", exact: true })
    .locator('[data-planet="agent"]');
  await planet.click();
  await page.getByRole("button", { name: "Настроить", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Орби", exact: true }).click();
  await dialog.getByLabel("Выражение персонажа").selectOption("happy");
  await dialog.getByLabel("Цвет планеты").selectOption("ice");
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect
    .poll(async () => {
      const saved = (await (await request.get(url)).json()) as StarsOrganization;
      return saved.configuration.participants[0]?.appearance;
    })
    .toEqual({ skin: "orbi", mood: "happy", planet_color: "ice" });
  await page.evaluate((scope) => localStorage.removeItem("stars.view.17." + scope), org.team_scope);
  await page.reload();
  await expect(planet.locator(".stellar-face")).toHaveAttribute("data-friend", "orbi");
  await expect(planet.locator(".stellar-face")).toHaveAttribute("data-mood", "happy");
  await expect(planet).toHaveClass(/\bice\b/);
});
