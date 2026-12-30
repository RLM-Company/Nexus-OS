import { createHash } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { WorkDag } from "@cosmora/contracts";

// Concurrent owner-wide exports deliberately interrupt active Work. Keep this
// team's owner separate, without weakening the production privacy fence.
test.use({ extraHTTPHeaders: { "x-kosmora-e2e-chat-owner": "stars" } });

async function post<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const response = await request.post(path, {
    data,
    headers: { "idempotency-key": crypto.randomUUID() }
  });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

async function missionFixture(request: APIRequestContext, active = false) {
  const { project } = await post<{ project: { id: string } }>(
    request,
    active ? "/api/v1/projects" : "/api/v1/projects/empty",
    active
      ? { client_message_id: crypto.randomUUID(), initial_message: "Stars workspace" }
      : { client_project_id: crypto.randomUUID(), title: "Stars workspace" }
  );
  const goal = "Проверить синтетический отчёт " + crypto.randomUUID();
  const created = await post<{ id: string; version: number }>(request, "/api/v1/stars/missions", {
    team_scope: project.id,
    goal,
    client_request_id: crypto.randomUUID()
  });
  const path = "/api/v1/stars/missions/" + created.id;
  const brief = await post<{ version: number }>(request, path + "/events", {
    type: "brief",
    goal,
    expected_version: created.version
  });
  const prepared = await post<{ version: number }>(request, path + "/events", {
    type: "plan",
    expected_version: brief.version,
    agents: [
      { id: "lead", role: "manager", task: "Собрать итог", context_scopes: [project.id] },
      { id: "worker", role: "executor", task: "Проверить цены", context_scopes: [project.id] },
      { id: "review", role: "executor", task: "Сверить строки", context_scopes: [project.id] }
    ],
    dependencies: { lead: ["worker", "review"] }
  });
  return { id: created.id, project: project.id, path, version: prepared.version };
}

test("reopens the selected participant and reconciles a committed message after a lost response", async ({
  page,
  request
}) => {
  const mission = await missionFixture(request);
  await page.goto("/stars?mission=" + mission.id);
  const map = page.getByRole("region", { name: "Карта команды" });
  await map.getByRole("textbox", { name: "Поиск по карте" }).fill("Проверить цены");
  await expect(map.getByRole("button")).toHaveCount(1);
  const worker = map.getByRole("button", { name: /^worker\b/ });
  await worker.focus();
  await worker.press("Enter");
  await expect(page).toHaveURL(/agent=worker/);
  await expect(map.getByRole("region", { name: "Работа выбранного участника" })).toContainText(
    "Проверить цены"
  );
  await page.reload();
  await expect(worker).toHaveAttribute("aria-pressed", "true");
  const input = page.getByRole("textbox", { name: "Сообщение участнику" });
  await input.fill("Проверь цену по сохранённой таблице");
  let suppressReceiptRead = false;
  await page.route("**" + mission.path, async (route) => {
    if (suppressReceiptRead) await route.abort("connectionreset");
    else await route.continue();
  });

  await page.route(
    "**" + mission.path + "/events",
    async (route) => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      suppressReceiptRead = true;
      await route.abort("connectionreset");
    },
    { times: 1 }
  );
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page.getByText("Подтверждение потеряно.", { exact: false })).toBeVisible();
  await expect(input).toHaveValue("Проверь цену по сохранённой таблице");
  suppressReceiptRead = false;
  await expect(input).toHaveValue("");
  await page.reload();
  const history = page.getByRole("list", { name: "История сообщений команды" });
  await expect(history.getByRole("listitem")).toHaveText([
    "lead → worker: Проверь цену по сохранённой таблице"
  ]);
  await input.fill("Черновик первого окна");
  await page.route(
    "**" + mission.path + "/events",
    async (route) => {
      const proposed = route.request().postDataJSON() as { expected_version: number };
      await post(request, mission.path + "/events", {
        type: "message",
        from: "lead",
        to: "review",
        text: "Запись из второго окна",
        expected_version: proposed.expected_version
      });
      const stale = await route.fetch();
      expect(stale.status()).toBe(409);
      await route.fulfill({ response: stale });
    },
    { times: 1 }
  );
  const send = page.getByRole("button", { name: "Отправить", exact: true });
  await send.click();
  await expect(page.getByText("Миссия изменилась или действие отклонено.")).toBeVisible();
  await expect(input).toHaveValue("Черновик первого окна");
  await expect(history.getByText("Запись из второго окна")).toBeVisible();
  await send.click();
  await expect(history.getByText("Черновик первого окна")).toBeVisible();
  const foreign = { "x-kosmora-e2e-chat-owner": "b" };
  expect((await request.get(mission.path, { headers: foreign })).status()).toBe(404);
  expect(
    (
      await request.post(mission.path + "/events", {
        headers: foreign,
        data: { type: "pause", expected_version: mission.version + 1 }
      })
    ).status()
  ).toBe(404);
});

async function bindTeam(
  page: Page,
  request: APIRequestContext,
  mission: Awaited<ReturnType<typeof missionFixture>>
) {
  const root = "/api/v1/projects/" + mission.project;
  expect(
    (
      await request.put(root + "/autonomy-profile", {
        data: { expected_version: 1, base_level: "A2", overrides: [] }
      })
    ).ok()
  ).toBe(true);
  const studio = root + "/agent-studio";
  const role = await post<{ function_id: string }>(request, studio + "/functions", {
    name: "Проверка",
    description: "Проверка тестового отчёта",
    result_contract: "Текстовый отчёт"
  });
  const pattern = await post<{ pattern_id: string }>(request, studio + "/patterns", {
    name: "Сверка",
    description: "Прозрачная сверка",
    instructions: "Проверить тестовые данные",
    allowed_function_ids: [role.function_id],
    known_limitations: [],
    test_status: "untested"
  });
  for (const task of ["Подготовь итог", "Проверь цены", "Сверь строки"]) {
    await post(request, studio + "/blueprints", {
      function_ref: { id: role.function_id, version: 1 },
      behavior_pattern_ref: { id: pattern.pattern_id, version: 1 },
      model_profile_ref: { id: "cosmora-mars", version: 1 },
      grant: {
        capability_ids: [],
        tool_ids: [],
        data_scope_ids: [],
        object_ids: [],
        budget: { currency: "USD", money_minor: 0, tokens: 10000, operations: 0 },
        delegation_depth: 0,
        valid_until: new Date(Date.now() + 600000).toISOString()
      },
      memory_scope: { read_mode: "task", source_ids: [], write_back: "result_only" },
      task_contract: task,
      start_condition: "После подтверждения",
      close_conditions: ["Сохранён файл"]
    });
  }
  await page.goto("/stars?mission=" + mission.id);
  await page.getByRole("button", { name: "Подготовить состав Agent Studio" }).click();
  await page.getByLabel("Менеджер команды").selectOption({ label: "Подготовь итог" });
  await page.getByRole("button", { name: "Подтвердить состав и подготовить план" }).click();
}

test("confirms one bounded recovery for a replaced worker in a simulated rejected mission", async ({
  page,
  request
}) => {
  const mission = await missionFixture(request, true);
  await bindTeam(page, request, mission);
  await expect(page.getByRole("button", { name: "Запустить план команды" })).toBeVisible();
  const snapshot = (await (await request.get(mission.path)).json()) as {
    execution_status: {
      graph_id: string;
      version: number;
      nodes: { id: string; assignee: { role: string } }[];
    };
  };
  const state = snapshot.execution_status;
  const worker = state.nodes.find((n) => n.assignee.role === "executor")!;
  Object.assign(worker, {
    status: "failed",
    reason: "CRITIC_REJECTED",
    attempt: { number: 1 },
    review: { verdict: "FAIL", reason: "Сверить суммы" }
  });
  Object.assign(state, { status: "failed", version: 42, reason: "STEP_FAILED" });
  Object.assign(snapshot, { replacement_history: [{ node_id: worker.id, attempt: 1 }] });
  await page.route("**" + mission.path, (route) => route.fulfill({ json: snapshot }));
  const writes: unknown[] = [];
  await page.route("**/work-dags/" + state.graph_id + "/control", async (route) => {
    writes.push(route.request().postDataJSON());
    await route.fulfill({ status: 409, json: { error: "STALE_DAG" } });
  });
  await page.reload();
  const resume = page.getByRole("button", { name: "Исправить и продолжить план" });
  await expect(resume).toBeVisible();
  const card = resume.locator("..");
  await expect(card).toContainText("Исполнитель заменён");
  await expect(card).toContainText("До 12 запросов");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1050 });
    expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    if (process.env.KOSMORA_CAPTURE_IMPORT)
      await card.screenshot({
        path: process.env.KOSMORA_CAPTURE_IMPORT + "/replan-" + width + ".png"
      });
  }
  page.once("dialog", (dialog) => void dialog.dismiss());
  await resume.click();
  expect(writes).toEqual([]);
  page.once("dialog", (dialog) => void dialog.accept());
  await resume.click();
  await expect(page.getByText(/Запуск не подтверждён/)).toBeVisible();
  expect(writes).toEqual([
    {
      version: 42,
      action: "run_plan",
      acknowledge_cost: true,
      auto_repair: true,
      max_model_requests: 12
    }
  ]);
});
test("shows the live WorkDAG map and downloads the verified selected step after reload", async ({
  page,
  request
}) => {
  const mission = await missionFixture(request, true);
  const root = "/api/v1/projects/" + mission.project;
  await bindTeam(page, request, mission);
  const map = page.getByRole("region", { name: "Карта команды" });
  const manager = map.getByRole("button", { name: /^Менеджер ·/ });
  await manager.click();
  const detail = map.getByRole("region", { name: "Работа выбранного участника" });
  await expect(detail).toContainText("Зависимости");
  const linked = (await (await request.get(mission.path)).json()) as {
    execution: { graph_id: string; manager_node_id: string };
    runtime: { version: number };
  };
  const graph = root + "/work-dags/" + linked.execution.graph_id;
  const execution = page.getByRole("region", { name: "Исполнение миссии" });
  page.once("dialog", (dialog) => void dialog.accept());
  await execution.getByRole("button", { name: "Приостановить миссию" }).click();
  await expect(execution.getByRole("status")).toHaveText("На паузе");
  await page.reload();
  await expect(manager).toHaveAttribute("aria-pressed", "true");
  await expect(execution.getByRole("status")).toHaveText("На паузе");
  page.once("dialog", (dialog) => void dialog.accept());
  await execution.getByRole("button", { name: "Продолжить миссию" }).click();
  await expect(execution.getByRole("status")).toHaveText("Ожидает подтверждения запуска");
  await page.route(
    "**" + graph + "/control",
    async (route) => {
      const admitted = await route.fetch();
      expect(admitted.ok()).toBe(true);
      await route.abort("connectionreset");
    },
    { times: 1 }
  );
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Запустить план команды" }).click();
  const link = detail.getByRole("link", { name: "Скачать файлы выбранного шага" });
  await expect(link).toBeVisible({ timeout: 18000 });
  await page.reload();
  await expect(manager).toHaveAttribute("aria-pressed", "true");
  await expect(detail.getByRole("list", { name: "Версии файлов результата" })).toBeVisible();
  const sources = detail.getByRole("list", { name: "Источники попытки" }).getByRole("listitem");
  await expect(sources).toHaveCount(2);
  for (const source of await sources.all()) {
    await expect(source).toContainText(/версия \d+ · [0-9a-f]{64}/);
  }
  const download = await request.get((await link.getAttribute("href"))!);
  expect(download.ok()).toBe(true);
  expect((await download.body()).subarray(0, 4)).toEqual(Buffer.from([80, 75, 3, 4]));
  const results = (await (await request.get(graph + "/results")).json()) as {
    files: { node_id: string; content: string; sha256: string }[];
  };
  const files = results.files.filter(({ node_id }) => node_id === linked.execution.manager_node_id);
  expect(files.length).toBeGreaterThan(0);
  for (const file of files)
    expect(createHash("sha256").update(file.content).digest("hex")).toBe(file.sha256);
});

test("Stars shows integration proposals only for the selected verified WorkDAG attempt", async ({
  page,
  request
}) => {
  const mission = await missionFixture(request, true);
  await bindTeam(page, request, mission);
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Запустить план команды" }).click();
  await expect(page.getByRole("link", { name: "Скачать проверенные файлы ZIP" })).toBeVisible({
    timeout: 18000
  });
  const { execution } = (await (await request.get(mission.path)).json()) as {
    execution: { graph_id: string; manager_node_id: string };
  };
  const root = "/api/v1/projects/" + mission.project;
  const graph = root + "/work-dags/" + execution.graph_id;
  const plan = (await (await request.get(graph)).json()) as WorkDag;
  const manager = plan.nodes.find((node) => node.id === execution.manager_node_id)!;
  const worker = plan.nodes.find((node) => node.id !== manager.id)!;
  const entry = (connector_id: string, subject_id: string) => ({
    connector_id,
    subject_id,
    mode: "stars",
    operation_id: "update",
    proposal_id: crypto.randomUUID(),
    generation: crypto.randomUUID(),
    variant_count: 2
  });
  const report = entry("report", manager.attempts.at(-1)!.work_id);
  const prices = entry("prices", worker.attempts.at(-1)!.work_id);
  const inbox = root + "/integrations/custom-mode";
  const target = inbox + "/proposals/" + report.generation + "/" + report.proposal_id;
  const variant = (total: number) => ({
    method: "PATCH",
    url: "https://api.example.com/report",
    body: JSON.stringify({ total })
  });
  const reads: string[] = [];
  let restoredConflict = false;
  await page.route("**" + inbox + "**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    expect(route.request().method()).toBe("GET");
    if (path === inbox)
      return route.fulfill({
        json: {
          proposals: [
            report,
            prices,
            entry("other-work", crypto.randomUUID()),
            { ...entry("other-mode", report.subject_id), mode: "chat" }
          ]
        }
      });
    reads.push(path);
    expect(path).toBe(target);
    return route.fulfill({
      json: {
        ...report,
        project_id: mission.project,
        project_title: "Проект команды",
        revision: 1,
        execution_authorized: false,
        ...(restoredConflict
          ? {
              readback_operation_id: "read-report",
              decision: { status: "VERSION_CONFLICT", variant: "primary" },
              conflict_check: {
                status: "EXECUTED",
                replayed: true,
                receipt: { readback: { state: "matching", missing: 0, different: 0 } }
              }
            }
          : {}),
        plan: variant(50),
        alternative_plan: variant(80)
      }
    });
  });

  const map = page.getByRole("region", { name: "Карта команды" });
  const detail = map.getByRole("region", { name: "Работа выбранного участника" });
  const cards = detail.getByText(/^Сравнить два варианта ·/u);
  const selectManager = map.getByRole("button", { name: manager.title });
  await selectManager.click();
  await expect(cards).toHaveText(["Сравнить два варианта · report"]);
  expect(reads).toEqual([]);
  await cards.press("Enter");
  await expect(detail.locator("dl", { hasText: "Инициатор" })).toContainText(
    "Stars · " + report.subject_id
  );
  await expect(detail.getByRole("row", { name: "total 50 80" })).toBeVisible();
  await detail.getByRole("radio", { name: "Вариант Б" }).check();
  await expect(detail.getByRole("button", { name: "Проверить внешний план" })).toBeEnabled();
  if (process.env.KOSMORA_CAPTURE_STARS_FILE) {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(Array.from(document.images, (image) => image.decode().catch(() => {})));
    });
    await map.screenshot({ path: process.env.KOSMORA_CAPTURE_STARS_FILE, animations: "disabled" });
  }
  await map.getByRole("button", { name: worker.title }).click();
  await expect(cards).toHaveText(["Сравнить два варианта · prices"]);
  await expect(detail.getByRole("radio")).toHaveCount(0);
  expect(reads).toEqual([target]);

  await page.route(
    "**" + graph,
    (route) => route.fulfill({ json: { ...plan, version: plan.version - 1 } }),
    { times: 1 }
  );
  await selectManager.click();
  const retry = detail.getByRole("button", { name: "Повторить чтение шага" });
  await expect(retry).toBeVisible();
  await expect(cards).toHaveCount(0);
  await retry.click();
  await expect(cards).toHaveText(["Сравнить два варианта · report"]);
  await cards.click();
  await expect(detail.getByRole("radio", { name: "Вариант Б" })).not.toBeChecked();

  await cards.click();
  restoredConflict = true;
  await cards.click();
  await expect(detail.getByText("Конфликт версий")).toBeVisible();
  await expect(detail.getByText(/Отклонённая запись не применялась/)).toBeVisible();
  await expect(detail.getByText(/Показана последняя сверка/)).toBeVisible();
  await expect(detail.getByRole("radio", { name: "Вариант А" })).toBeChecked();
  await expect(detail.getByRole("radio", { name: "Вариант Б" })).toBeDisabled();
  await expect(detail.getByRole("button", { name: "Проверить внешний план" })).toHaveCount(0);
  await expect(detail.getByText("Текст для нового поручения")).toHaveCount(0);
  await map.getByRole("button", { name: worker.title }).click();
  await expect(cards).toHaveText(["Сравнить два варианта · prices"]);
  await expect(detail.getByText("Конфликт версий")).toHaveCount(0);
  expect(reads).toEqual([target, target, target]);
});

test("Stars offers a conflict draft only for the accepted manager and waits for explicit Koswork launch", async ({
  page,
  request
}) => {
  const mission = await missionFixture(request, true);
  await bindTeam(page, request, mission);
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Запустить план команды" }).click();
  const accept = page.getByRole("button", { name: "Принять результат команды" });
  await expect(accept).toBeVisible({ timeout: 18000 });
  const { execution } = (await (await request.get(mission.path)).json()) as {
    execution: { graph_id: string; manager_node_id: string };
  };
  const root = "/api/v1/projects/" + mission.project;
  const graph = (await (
    await request.get(root + "/work-dags/" + execution.graph_id)
  ).json()) as WorkDag;
  const manager = graph.nodes.find((n) => n.id === execution.manager_node_id)!;
  const worker = graph.nodes.find((n) => n.id !== manager.id)!;
  const inbox = root + "/integrations/custom-mode";
  const proposals = [manager, worker].map((n) => ({
    mode: "stars",
    subject_id: n.attempts.at(-1)!.work_id,
    connector_id: "orders",
    operation_id: "update",
    proposal_id: crypto.randomUUID(),
    generation: crypto.randomUUID(),
    variant_count: 1
  }));
  let writes = 0;
  page.on("request", (req) => {
    if (
      req.method() === "POST" &&
      new URL(req.url()).pathname === mission.path + "/execution/continue-work"
    )
      writes++;
  });
  await page.route("**" + inbox + "**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    expect(route.request().method()).toBe("GET");
    if (path === inbox) return route.fulfill({ json: { proposals } });
    const entry = proposals.find(
      (p) => path === inbox + "/proposals/" + p.generation + "/" + p.proposal_id
    );
    expect(entry).toBeDefined();
    return route.fulfill({
      json: {
        ...entry,
        project_id: mission.project,
        revision: 1,
        execution_authorized: false,
        plan: {
          method: "PATCH",
          url: "https://shop.example.com/orders/B1",
          body: JSON.stringify({ amount: 101 })
        },
        readback_operation_id: "get-order",
        decision: { status: "VERSION_CONFLICT", variant: "single" },
        conflict_check: {
          status: "EXECUTED",
          replayed: true,
          receipt: { readback: { state: "partial", missing: 1, different: 0 } },
          response_comparison: { state: "partial", missing: ["amount"], different: [] }
        }
      }
    });
  });
  const map = page.getByRole("region", { name: "Карта команды" });
  const detail = map.getByRole("region", { name: "Работа выбранного участника" });
  const draft = detail.getByRole("button", { name: "В черновик Koswork" });
  const open = async (title: string) => {
    await map.getByRole("button", { name: title }).click();
    await detail.getByText("Проверить предложение · orders").click();
    await detail.getByText("Текст для нового поручения").click();
    await expect(detail.getByRole("button", { name: "Скопировать поручение" })).toBeVisible();
  };
  await open(manager.title);
  await expect(draft).toHaveCount(0);
  await accept.click();
  const follow = page.getByRole("region", { name: "Продолжение в Koswork" });
  const goal = follow.getByLabel("Следующее поручение");
  const launch = follow.getByRole("button", { name: "Передать и запустить в Koswork" });
  await expect(goal).toHaveValue("");
  const renamed = await request.put(root + "/work-dags/" + execution.graph_id + "/title", {
    data: { expected_version: graph.version, title: "Новая версия плана менеджера" }
  });
  expect(renamed.ok()).toBe(true);
  await page.reload();
  const confirmAgain = page.getByRole("button", { name: "Подтвердить результат заново" });
  await expect(confirmAgain).toBeVisible();
  await expect(follow).toHaveCount(0);
  await expect(draft).toHaveCount(0);
  await confirmAgain.click();
  await expect(goal).toHaveValue("");
  expect(writes).toBe(0);
  await open(worker.title);
  await expect(draft).toHaveCount(0);
  await open(manager.title);
  await expect(draft).toBeVisible();
  await goal.fill("Сохранить текст владельца");
  await expect(draft).toHaveCount(0);
  await expect(goal).toHaveValue("Сохранить текст владельца");
  await goal.fill("");
  await follow.getByRole("button", { name: "Добавить шаг" }).click();
  await expect(draft).toHaveCount(0);
  await follow.getByRole("button", { name: "Убрать шаг 2" }).click();
  const repair = follow.getByRole("checkbox");
  await repair.check();
  await expect(draft).toHaveCount(0);
  await repair.uncheck();
  await draft.click();
  await expect(goal).toBeFocused();
  const text = await goal.inputValue();
  expect(text).toContain(proposals[0]!.proposal_id);
  expect(text).not.toContain(proposals[1]!.proposal_id);
  expect(text).not.toMatch(/shop\.example|amount|\/orders\/B1/);
  await expect(draft).toHaveCount(0);
  await expect(launch).toBeEnabled();
  expect(writes).toBe(0);
  page.once("dialog", (dialog) => void dialog.dismiss());
  await launch.click();
  await expect(goal).toHaveValue(text);
  expect(writes).toBe(0);
  if (process.env.KOSMORA_CAPTURE_IMPORT) {
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1340 });
      await expect
        .poll(() => follow.evaluate((el) => el.scrollWidth - el.clientWidth))
        .toBeLessThanOrEqual(1);
      await follow.screenshot({
        path: process.env.KOSMORA_CAPTURE_IMPORT + "/conflict-draft-" + width + ".png",
        animations: "disabled"
      });
    }
    await page.setViewportSize({ width: 1440, height: 1050 });
  }
  await goal.fill(text + " Составь записку об итогах проверки.");
  page.once("dialog", (dialog) => void dialog.accept());
  await launch.click();
  await expect(follow.getByRole("link", { name: "Открыть следующее поручение" })).toBeVisible();
  expect(writes).toBe(1);
  await expect(draft).toHaveCount(0);
});

test("shares a single Stars mission with project roles and fences revoked access", async ({
  page,
  browser,
  request
}) => {
  test.setTimeout(90000);
  const mission = await missionFixture(request, true);
  await bindTeam(page, request, mission);
  const scope = "/api/v1/projects/" + mission.project;
  const members = scope + "/members";
  const participant = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    extraHTTPHeaders: { "x-kosmora-e2e-chat-owner": "b" }
  });
  const teammate = "e2e-chat-owner-b";
  const acceptRole = async (role: "viewer" | "editor") => {
    const invitation = await request.post(members + "/invite", {
      data: { account_id: teammate, role }
    });
    expect(invitation.ok(), await invitation.text()).toBe(true);
    expect((await participant.request.post(members + "/accept")).ok()).toBe(true);
  };
  const revoke = async () => {
    expect((await request.delete(members + "/" + teammate)).ok()).toBe(true);
  };
  try {
    await acceptRole("editor");
    const shared = await participant.newPage();
    const proposalReads: string[] = [];
    shared.on("request", (req) => {
      if (req.url().includes("/integrations/custom-mode")) proposalReads.push(req.url());
    });
    await shared.goto("/stars?mission=" + mission.id);
    await expect(shared.getByText("Сохранённая миссия недоступна.")).toBeVisible();
    const ownerSnapshot = (await (await request.get(mission.path)).json()) as {
      version: number;
      author_id: string;
      execution: { graph_id: string; manager_node_id: string };
      execution_status: { version: number };
    };
    const plan = scope + "/work-dags/" + ownerSnapshot.execution.graph_id;
    expect((await participant.request.get(plan)).status()).toBe(404);

    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Открыть доступ проекту" }).click();
    await expect(page.getByRole("button", { name: "Закрыть доступ проекту" })).toBeVisible();
    await shared.reload();
    await expect(shared.getByText("Доступ · Редактор")).toBeVisible();
    expect((await participant.request.get(plan)).status()).toBe(404);
    await expect(shared.getByLabel("Голосовая отмена", { exact: true })).toHaveCount(0);
    const offScope = await post<{ id: string }>(request, "/api/v1/stars/missions", {
      team_scope: mission.project,
      client_request_id: crypto.randomUUID(),
      goal: "Личный план владельца"
    });
    expect((await participant.request.get("/api/v1/stars/missions/" + offScope.id)).status()).toBe(
      404
    );
    await expect(shared.getByRole("button", { name: "Запустить план команды" })).toHaveCount(0);
    expect(
      (
        await participant.request.post(plan + "/control", {
          data: {
            version: ownerSnapshot.execution_status.version,
            action: "run_plan",
            acknowledge_cost: true,
            max_model_requests: 9
          }
        })
      ).status()
    ).toBe(404);

    expect(
      (
        await participant.request.post(plan + "/clone", {
          data: {
            client_request_id: crypto.randomUUID(),
            expected_version: ownerSnapshot.execution_status.version,
            title: "Копия закрытого плана",
            skills: "project"
          }
        })
      ).status()
    ).toBe(404);

    await shared.getByRole("button", { name: /^Менеджер ·/ }).click();
    await shared.getByLabel("Сообщение для шага").fill("Сверьте единицы измерения");
    await shared.route(
      "**" + mission.path + "/node-messages",
      async (route) => {
        const committed = await route.fetch();
        expect(committed.status()).toBe(201);
        await route.abort("connectionreset");
      },
      { times: 1 }
    );
    await shared.getByRole("button", { name: "Записать сообщение" }).click();
    await expect(
      shared.getByRole("region", { name: "Сообщения шага" }).getByRole("listitem")
    ).toHaveText(/e2e-chat-owner-b · план v\d+ · Сверьте единицы измерения/u);
    await expect(shared.getByLabel("Сообщение для шага")).toHaveValue("");
    const afterMessage = (await (await request.get(mission.path)).json()) as {
      node_messages: { id: string; author_id: string }[];
    };
    expect(afterMessage.node_messages).toHaveLength(1);
    const savedOption = shared.locator(`option[value="${mission.id}"]`);
    await expect(savedOption).toHaveCount(1);
    await revoke();
    const deniedAdoption = await request.post(mission.path + "/execution/apply-message", {
      data: {
        expected_version: ownerSnapshot.execution_status.version,
        message_id: afterMessage.node_messages[0]!.id,
        author_id: afterMessage.node_messages[0]!.author_id
      }
    });
    expect(deniedAdoption.status()).toBe(409);
    expect(await deniedAdoption.json()).toEqual({ error: "STARS_MESSAGE_ACCESS_REVOKED" });
    await expect(shared.getByText("Миссия недоступна.", { exact: true })).toBeVisible();
    await expect(savedOption).toHaveCount(0);
    await expect(shared.getByRole("region", { name: "Сообщения шага" })).toHaveCount(0);
    const message = {
      node_id: ownerSnapshot.execution.manager_node_id,
      graph_version: ownerSnapshot.execution_status.version,
      client_request_id: crypto.randomUUID(),
      text: "Запись после отзыва"
    };
    expect(
      (await participant.request.post(mission.path + "/node-messages", { data: message })).status()
    ).toBe(404);
    await acceptRole("viewer");
    await shared.reload();
    await expect(shared.getByText("Доступ · Наблюдатель")).toBeVisible();
    await expect(shared.getByLabel("Сообщение для шага")).toHaveCount(0);
    expect(
      (await participant.request.post(mission.path + "/node-messages", { data: message })).status()
    ).toBe(403);

    await page.getByRole("button", { name: /^Менеджер ·/ }).click();
    await page.getByLabel("Сообщение для шага").fill("Сохраните итоговую таблицу");
    await page.getByRole("button", { name: "Записать сообщение" }).click();
    const ownerNote = page.getByRole("listitem").filter({ hasText: "Сохраните итоговую таблицу" });
    await expect(ownerNote).toBeVisible();
    page.once("dialog", (dialog) => void dialog.accept());
    await ownerNote.getByRole("button", { name: "Добавить в поручение" }).click();
    const ownerStep = page.getByRole("region", { name: "Работа выбранного участника" });
    await expect(ownerStep.getByText(/Уточнение, подтверждённое владельцем/u)).toBeVisible();

    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Запустить план команды" }).click();
    const result = shared.getByRole("link", { name: "Скачать проверенные файлы ZIP" });
    await expect(result).toBeVisible();
    await shared.getByRole("button", { name: /^Менеджер ·/ }).click();
    await expect(shared.getByText(/Проверка · PASS/u)).toBeVisible();
    expect(proposalReads).toEqual([]);
    const href = (await result.getAttribute("href"))!;
    const zip = await participant.request.get(href);
    expect(zip.ok(), await zip.text()).toBe(true);
    expect((await zip.body()).subarray(0, 4)).toEqual(Buffer.from([80, 75, 3, 4]));
    const accept = page.getByRole("button", { name: "Принять результат команды" });
    await expect(accept).toBeVisible();
    await expect(shared.getByRole("button", { name: "Принять результат команды" })).toHaveCount(0);
    await accept.click();
    await expect(shared.getByRole("status").filter({ hasText: "Итог принят" })).toContainText(
      "принял " + ownerSnapshot.author_id
    );
    const follow = page.getByRole("region", { name: "Продолжение в Koswork" });
    await expect(follow).toContainText("result.md");
    await expect(shared.getByRole("region", { name: "Продолжение в Koswork" })).toHaveCount(0);
    const start = follow.getByRole("button", { name: "Передать и запустить в Koswork" });
    await expect(start).toBeDisabled();
    const goal = "Собери записку об итогах проверки";
    await follow.getByLabel("Следующее поручение").fill(goal);
    await follow.getByText("Добавить шаг").click();
    await expect(start).toBeDisabled();
    await follow.getByLabel("Шаг 2", { exact: true }).fill("Подготовить резюме");
    await follow.getByRole("checkbox").check();
    await expect(follow).toContainText("До 9 запросов модели");
    await follow.getByText("Добавить шаг").click();
    await follow.getByText("Убрать шаг 3").click();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1050 });
      await expect
        .poll(() => follow.evaluate((n) => n.scrollWidth - n.clientWidth))
        .toBeLessThanOrEqual(1);
      if (process.env.KOSMORA_CAPTURE_IMPORT)
        await follow.screenshot({
          path: process.env.KOSMORA_CAPTURE_IMPORT + "/return-" + width + ".png",
          animations: "disabled"
        });
    }
    await page.setViewportSize({ width: 1440, height: 1050 });
    let writes = 0;
    await page.route("**/execution/continue-work", async (route) => {
      writes++;
      const committed = await route.fetch();
      expect(committed.status()).toBe(200);
      await route.abort("failed");
    });
    page.once("dialog", (dialog) => void dialog.dismiss());
    await start.click();
    expect(writes).toBe(0);
    page.once("dialog", (dialog) => void dialog.accept());
    await start.click();
    const next = follow.getByRole("link", { name: "Открыть следующее поручение" });
    await expect(next).toBeVisible();
    const nextHref = await next.getAttribute("href");
    const graphId = new URL(nextHref!, page.url()).searchParams.get("plan");
    expect(graphId).toBeTruthy();
    expect(graphId).not.toBe(ownerSnapshot.execution.graph_id);
    const privatePlan = scope + "/work-dags/" + graphId;
    expect((await participant.request.get(privatePlan)).status()).toBe(404);
    await page.reload();
    await expect(next).toHaveAttribute("href", nextHref!);
    await expect(follow).toContainText("Подготовить резюме");
    expect(writes).toBe(1);
    await expect
      .poll(
        async () => {
          const reply = await request.get(privatePlan + "/results");
          expect(reply.status()).toBe(200);
          const bundle = (await reply.json()) as { completed_steps: number; files: unknown[] };
          return bundle.completed_steps === 2 && bundle.files.length >= 2;
        },
        { timeout: 25000 }
      )
      .toBe(true);
    const archive = await request.get(privatePlan + "/results.zip");
    expect(archive.status()).toBe(200);
    const bytes = await archive.body();
    expect(bytes.readUInt32LE(0)).toBe(0x04034b50);
    const files = (
      (await (await request.get(privatePlan + "/results")).json()) as {
        files: { name: string; content: string; sha256: string }[];
      }
    ).files;
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(bytes.includes(Buffer.from(file.name))).toBe(true);
      expect(file.content.length).toBeGreaterThan(0);
      expect(createHash("sha256").update(file.content).digest("hex")).toBe(file.sha256);
    }
    await next.click();
    await expect(
      page
        .getByRole("region", { name: "План с зависимостями", exact: true })
        .getByLabel("Сохранённые планы")
    ).toHaveValue(graphId!);
    await revoke();
    expect((await participant.request.get(href)).status()).toBe(404);
    const ownerZip = await request.get(plan + "/results.zip");
    expect(ownerZip.ok()).toBe(true);
  } finally {
    await participant.close();
  }
});

test("voice cancellation confirms the current Stars graph and stops it once", async ({
  page,
  request
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: () => Promise.resolve(new MediaStream()) }
    });
    Reflect.set(
      window,
      "SpeechRecognition",
      class {
        onresult?: (event: unknown) => void;
        start() {
          const event = { resultIndex: 0, results: [[{ transcript: "стоп" }]] };
          this.onresult?.(event);
          this.onresult?.(event);
        }
      }
    );
  });
  const mission = await missionFixture(request, true);
  await bindTeam(page, request, mission);
  const control = mission.path + "/execution/control";
  let cancellations = 0;
  page.on("request", (req) => {
    if (req.method() === "POST" && new URL(req.url()).pathname === control) {
      expect(req.postDataJSON()).toMatchObject({
        action: "cancel",
        expected_version: expect.any(Number)
      });
      cancellations++;
    }
  });
  const execution = page.getByRole("region", { name: "Исполнение миссии" });
  await expect(execution.getByRole("status")).toHaveText("Ожидает подтверждения запуска");
  await execution.getByLabel("Голосовая отмена", { exact: true }).click();
  const listen = execution.getByRole("button", { name: "Распознать команду" });
  page.once("dialog", (dialog) => void dialog.dismiss());
  await listen.click();
  await expect(execution.getByText("Команда «стоп» распознана.")).toBeVisible();
  expect(cancellations).toBe(0);
  page.once("dialog", (dialog) => void dialog.accept());
  await listen.click();
  await expect(execution.getByRole("status").filter({ hasText: /^Отменено$/u })).toBeVisible();
  const saved = await request.get(mission.path);
  expect(await saved.json()).toMatchObject({ runtime: { status: "cancelled" } });
  expect(cancellations).toBe(1);
});
