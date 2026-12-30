import { test, expect, type Page } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";

const connector_id = "warehouse",
  address = "https://shop.example.com/v1";
const base = "/api/v1/projects/import-demo/integrations/custom";
const draft = {
  connector_id,
  base_url: address,
  draft_sha256: "d".repeat(64),
  operations: [
    {
      id: "op_1",
      method: "GET",
      path: "/orders",
      parameters: [],
      body: null,
      exact_auth: { kind: "none" }
    }
  ],
  skipped: [],
  execution_enabled: false
};
const feed_id = "eb89022b-6148-430a-892a-22bdbec94709";
const baseInbox = base + "/" + connector_id + "/order-inbox";
const file_id = "e460031f-233a-4914-9bb4-177c14c22376";
const example = JSON.stringify({
  order_id: "K-185",
  currency: "RUB",
  items: [
    { sku: "MK-1", quantity: 2, unit_price_kopecks: 27000 },
    { sku: "MK-3", quantity: 1, unit_price_kopecks: 35200 }
  ]
});
async function setup(page: Page, payload = example, starsAvailable = false) {
  const sha256 = createHash("sha256").update(payload).digest("hex");
  const { items } = JSON.parse(payload) as {
    items: { quantity: number; unit_price_kopecks: number }[];
  };
  const secret = randomBytes(32).toString("base64url");
  const writes: string[] = [];
  let active = false,
    corrupt = false,
    empty = false;
  let automation = { enabled: false, version: 0 };
  const feed = {
    feed_id,
    revision: 1,
    expires_at: Date.now() + 86400000,
    expired: false,
    stopped: false
  };
  const file = {
    file_id,
    feed_id,
    sha256,
    order_id: "K-185",
    size_bytes: payload.length,
    state: "ready",
    received: payload.length,
    line_count: items.length,
    total_kopecks: items.reduce((sum, item) => sum + item.quantity * item.unit_price_kopecks, 0)
  };
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname,
      method = request.method();
    const ok = (json: unknown) => route.fulfill({ json });
    if (method !== "GET") {
      expect(request.headers()["x-kosmora-integration-consent"]).toBe("explicit");
      writes.push(method + " " + path);
    }
    if (path.endsWith("/custom-readiness"))
      return ok({ wiring: { http: false, order_inbox: true } });
    if (path === base) return ok({ items: [{ connector_id, revision: 1, state: "draft" }] });
    if (path === base + "/" + connector_id) return ok({ draft, revision: 1, state: "draft" });
    if (path === base + "-mode") return ok({ grants: [], proposals: [], execution_enabled: false });
    if (path === baseInbox && method === "POST") {
      expect(request.postDataJSON()).toEqual({ revision: 1, draft_sha256: draft.draft_sha256 });
      active = true;
      return ok({ ...feed, secret });
    }
    if (
      starsAvailable &&
      path === baseInbox + "/" + feed_id + "/stars-automation" &&
      method === "POST"
    ) {
      expect(request.postDataJSON()).toEqual({
        revision: 1,
        draft_sha256: draft.draft_sha256,
        enabled: !automation.enabled,
        expected_version: automation.version
      });
      automation = { enabled: !automation.enabled, version: automation.version + 1 };
      if (automation.version === 1) return route.abort("failed");
      return ok(automation);
    }
    if (path === baseInbox && method === "GET") {
      expect(new URL(request.url()).search).toBe("?revision=1");
      return ok({
        ...(starsAvailable ? { stars_available: true } : {}),
        feed: active
          ? { ...feed, ...(starsAvailable ? { stars_automation: automation } : {}) }
          : null,
        files: active
          ? [
              {
                ...file,
                ...(automation.version
                  ? { stars_mission_id: "mission-order-" + "b".repeat(64) }
                  : {})
              },
              ...(empty
                ? []
                : [
                    {
                      ...file,
                      file_id: "incomplete",
                      state: "receiving",
                      received: 16384,
                      size_bytes: 45568,
                      order_id: null,
                      total_kopecks: null
                    }
                  ])
            ]
          : []
      });
    }
    if (path === baseInbox + "/" + feed_id + "/files/" + file_id && method === "GET") {
      return route.fulfill({
        body: corrupt ? payload.replace("MK-1", "XX-1") : payload,
        headers: {
          "content-type": "application/json",
          "x-kosmora-feed-id": feed_id,
          "x-kosmora-source": encodeURIComponent(address),
          "x-kosmora-sha256": sha256
        }
      });
    }
    if (path === baseInbox + "/" + feed_id + "/files/incomplete" && method === "DELETE") {
      empty = true;
      return ok({ cancelled: true });
    }
    if (path === baseInbox + "/" + feed_id && method === "DELETE") {
      active = false;
      return ok({ revoked: true });
    }
    return ok({ items: [], available: false });
  });
  async function open() {
    await page.goto("/custom-integrations/import-demo");
    await page
      .getByRole("region", { name: "Библиотека интеграций" })
      .getByRole("button", { name: "Открыть" })
      .click();
    return page.getByRole("region", { name: "Входящие заказы" });
  }
  return {
    open,
    secret,
    writes,
    damage: (enabled = true) => {
      corrupt = enabled;
    }
  };
}
test("owner consent, short-lived secret display, status after reopen, verified original and revocation", async ({
  page
}) => {
  const flow = await setup(page);
  const pane = await flow.open();
  const create = pane.getByRole("button", { name: "Создать канал" });
  await expect(create).toBeDisabled();
  await pane.getByRole("checkbox").check();
  expect(flow.writes).toEqual([]);
  await create.click();
  const key = pane.getByLabel("Ключ магазина");
  await expect(key).toHaveAttribute("type", "password");
  await expect(key).toHaveValue(flow.secret);
  await pane.getByText("Ключ сохранён").click();
  await expect(key).toHaveCount(0);
  await flow.open();
  await expect(key).toHaveCount(0);
  await expect(pane.getByRole("progressbar")).toHaveAttribute("value", "16384");
  await expect(pane).toContainText("Заказ K-185");
  await expect(pane).toContainText("892");
  await pane.getByText("Адрес для магазина").click();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1100 });
    await expect
      .poll(() => pane.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    if (process.env.KOSMORA_CAPTURE_IMPORT)
      await pane.screenshot({
        path: process.env.KOSMORA_CAPTURE_IMPORT + "/orders-" + width + ".png",
        animations: "disabled"
      });
  }
  const button = pane.getByRole("button", { name: "Скачать JSON" });
  await expect(button).toHaveCount(1);
  const pending = page.waitForEvent("download");
  await button.click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe("order-" + file_id + ".json");
  const stream = await download.createReadStream(),
    parts: Buffer[] = [];
  for await (const part of stream) parts.push(Buffer.from(part));
  expect(Buffer.concat(parts).toString("utf8")).toBe(example);
  let unexpected = 0;
  page.on("download", () => {
    unexpected++;
  });
  flow.damage();
  await button.click();
  await expect(pane.getByRole("alert")).toContainText("Скачивание отменено");
  page.once("dialog", (dialog) => dialog.accept());
  await pane.getByRole("button", { name: "Отменить передачу" }).click();
  await expect(pane.getByRole("progressbar")).toHaveCount(0);
  page.once("dialog", (dialog) => dialog.accept());
  await pane.getByRole("button", { name: "Отозвать канал" }).click();
  await expect(create).toBeDisabled();
  expect(unexpected).toBe(0);
  expect(flow.writes).toEqual([
    "POST " + baseInbox,
    "DELETE " + baseInbox + "/" + feed_id + "/files/incomplete",
    "DELETE " + baseInbox + "/" + feed_id
  ]);
});
test("stock review exports the checked order and refuses changed bytes or revoked access", async ({
  page
}) => {
  const flow = await setup(page);
  const pane = await flow.open();
  await pane.getByRole("checkbox").check();
  await pane.getByRole("button", { name: "Создать канал" }).click();
  await pane.getByText("Ключ сохранён").click();
  await pane.getByRole("button", { name: "Обновить заказы" }).click();
  const open = pane.getByRole("button", { name: "Сверить заказ" });
  await expect(open).toHaveCount(1);
  await open.click();
  const review = pane.getByRole("region", { name: "Сверка заказа K-185" });
  const exportButton = review.getByRole("button", { name: "Скачать таблицу CSV" });
  await expect(review).toContainText("Нет данных об остатках для 2 из 2");
  await review.getByLabel("На складе MK-1").fill("2");
  const stock = review.getByLabel("На складе MK-3");
  await stock.fill("-1");
  await expect(exportButton).toBeDisabled();
  await expect(review.getByRole("alert")).toBeVisible();
  await stock.fill("1");
  await expect(review).toContainText("Все товары есть");
  await stock.fill("0");
  await expect(review).toContainText("MK-3 — не хватает 1 шт.");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1100 });
    await expect
      .poll(() => pane.evaluate((node) => node.scrollWidth - node.clientWidth))
      .toBeLessThanOrEqual(1);
    if (process.env.KOSMORA_CAPTURE_IMPORT)
      await pane.screenshot({
        path: process.env.KOSMORA_CAPTURE_IMPORT + "/stock-" + width + ".png",
        animations: "disabled"
      });
  }
  await review.getByText("Задание для Work или Stars").click();
  const brief = review.getByRole("textbox", { name: "Текст задания" });
  await expect(brief).toHaveValue(/"MK-3",0/);
  const text = await brief.inputValue();
  expect(text).toContain(example);
  expect(text).not.toContain(flow.secret);
  expect(text).not.toContain(address);
  await stock.fill("1");
  await expect(brief).toHaveValue(/"MK-3",1/);
  await stock.fill("0");
  if (process.env.KOSMORA_CAPTURE_IMPORT)
    await (
      await import("node:fs/promises")
    ).writeFile(process.env.KOSMORA_CAPTURE_IMPORT + "/order-brief.txt", await brief.inputValue());
  const downloadWait = page.waitForEvent("download");
  await exportButton.click();
  const download = await downloadWait;
  expect(download.suggestedFilename()).toBe("order-" + file_id + ".csv");
  const chunks: Buffer[] = [];
  for await (const part of await download.createReadStream()) chunks.push(Buffer.from(part));
  const out = Buffer.concat(chunks).toString("utf8");
  expect(out.split("\r\n")).toEqual([
    "\uFEFFЗаказ;Артикул;Количество;Цена, коп.;Сумма, коп.;Всего по артикулу;Остаток, шт.;Дефицит, шт.;Сверка",
    "K-185;MK-1;2;27000;54000;2;2;0;Хватает",
    "K-185;MK-3;1;35200;35200;1;0;1;Не хватает",
    "Итого;;3;;89200;;;;",
    ""
  ]);
  if (process.env.KOSMORA_CAPTURE_IMPORT)
    await download.saveAs(process.env.KOSMORA_CAPTURE_IMPORT + "/order-K-185.csv");
  let unexpected = 0;
  page.on("download", () => {
    unexpected++;
  });
  await pane.getByRole("button", { name: "Закрыть сверку" }).click();
  await open.click();
  await expect(stock).toHaveValue("");
  flow.damage();
  await exportButton.click();
  await expect(pane.getByRole("alert")).toContainText("Скачивание отменено");
  await expect(review).toHaveCount(0);
  flow.damage(false);
  await open.click();
  await expect(review).toBeVisible();
  await page.route("**/files/" + file_id, (route) =>
    route.fulfill({ status: 404, json: { error: { code: "ORDER_NOT_FOUND" } } })
  );
  await exportButton.click();
  await expect(pane.getByRole("alert")).toContainText("Подключение изменилось");
  await expect(review).toHaveCount(0);
  await expect(pane).not.toContainText("MK-3");
  expect(unexpected).toBe(0);
  expect(flow.writes).toEqual(["POST " + baseInbox]);
});

async function checkOrderTeamBinding(page: Page, mission: string) {
  const team = "**/api/v1/projects/import-demo/agent-studio/teams";
  const managerId = "agent-2",
    pricingId = "agent-3",
    stockId = "agent-1",
    composition_id = "a".repeat(64);
  const calls: string[] = [];
  const message = "Версия миссии изменилась. Обновите план сверки.";
  await page.route(team + "/plan", (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({});
    calls.push("plan");
    return route.fulfill({
      json: {
        items: [
          { instance_id: stockId, blueprint: { task_contract: "Сверить склад" } },
          { instance_id: managerId, blueprint: { task_contract: "Подвести итог" } },
          { instance_id: pricingId, blueprint: { task_contract: "Сложить цены" } },
          { instance_id: "agent-4", blueprint: { task_contract: "Проверить доставку" } }
        ]
      }
    });
  });
  await page.route(team + "/confirm", (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({
      instance_ids: [managerId, pricingId, stockId]
    });
    calls.push("confirm");
    return route.fulfill({ json: { composition_id } });
  });
  await page.route("**/api/v1/stars/missions/" + mission + "/execution", (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({
      expected_version: 3,
      composition_id,
      manager_instance_id: managerId,
      order_workers: { pricing: pricingId, stock: stockId }
    });
    calls.push("execution");
    return route.fulfill({ status: 409, json: { message } });
  });

  const prepare = page.getByRole("button", { name: "Подготовить состав Agent Studio" });
  await prepare.click();
  const confirm = page.getByRole("button", { name: "Подтвердить состав и подготовить план" });
  const manager = page.getByRole("combobox", { name: "Менеджер команды" });
  const pricing = page.getByRole("combobox", { name: "Проверка суммы" });
  const stock = page.getByRole("combobox", { name: "Проверка остатков" });
  await expect(confirm).toBeDisabled();
  await manager.selectOption(managerId);
  await pricing.selectOption(pricingId);
  await expect(confirm).toBeDisabled();
  await stock.selectOption(pricingId);
  await expect(confirm).toBeDisabled();
  await stock.selectOption(managerId);
  await expect(confirm).toBeDisabled();
  await stock.selectOption(stockId);
  await expect(confirm).toBeEnabled();
  const assignment = page.getByRole("region", { name: "Команда из Agent Studio" });
  await expect
    .poll(() => assignment.evaluate((node) => node.scrollWidth - node.clientWidth))
    .toBeLessThanOrEqual(1);
  expect(calls).toEqual(["plan"]);
  await confirm.click();
  await expect(page.getByText(message)).toBeVisible();
  await page.reload();
  await expect(prepare).toBeEnabled();
  expect(calls).toEqual(["plan", "confirm", "execution"]);
}

for (const outcome of ["created", "recovered", "missing", "wrong-project"] as const) {
  test("order review gives Stars only the approved snapshot · " + outcome, async ({ page }) => {
    const flow = await setup(page, example, true);
    const pane = await flow.open();
    await pane.getByRole("checkbox").check();
    await pane.getByRole("button", { name: "Создать канал" }).click();
    await pane.getByText("Ключ сохранён").click();
    await pane.getByRole("button", { name: "Обновить заказы" }).click();
    await pane.getByRole("button", { name: "Сверить заказ" }).click();
    const review = pane.getByRole("region", { name: "Сверка заказа K-185" });
    await review.getByLabel("На складе MK-1").fill("2");
    const stock = review.getByLabel("На складе MK-3");
    await stock.fill("1");
    await review.getByText("Задание для Work или Stars").click();
    const consent = review.getByRole("checkbox", { name: /Сохранить заказ и остатки в Stars/ });
    const prepare = review.getByRole("button", { name: "Подготовить миссию Stars" });
    const lookup = review.getByRole("button", { name: "Проверить создание" });
    const link = review.getByRole("link", { name: "Открыть миссию Stars" });
    await expect(prepare).toBeDisabled();
    await consent.check();
    await expect(prepare).toBeEnabled();
    await stock.fill("0");
    await expect(consent).not.toBeChecked();
    await expect(prepare).toBeDisabled();
    const text = await review.getByLabel("Текст задания").inputValue();
    expect(text).toContain('"MK-3",0');
    expect(text).not.toContain(flow.secret);
    expect(text).not.toContain(address);

    const actions: string[] = [];
    const mission = "mission-order-" + "c".repeat(64);
    const lost = outcome === "recovered" || outcome === "missing";
    const path = baseInbox + "/" + feed_id + "/files/" + file_id + "/stars";
    await page.route("**" + path, async (route) => {
      const request = route.request();
      const action = actions.length === 0 ? "prepare" : "lookup";
      expect(request.method()).toBe("POST");
      expect(request.headers()["x-kosmora-integration-consent"]).toBe("explicit");
      expect(request.postDataJSON()).toEqual({
        action,
        revision: 1,
        draft_sha256: draft.draft_sha256,
        file_sha256: createHash("sha256").update(example).digest("hex"),
        stock: "MK-1;2\nMK-3;0",
        reviewed_brief_sha256: createHash("sha256").update(text).digest("hex")
      });
      actions.push(action);
      if (lost && action === "prepare") return route.abort("failed");
      return route.fulfill({
        json: {
          mission_id: outcome === "missing" ? null : mission,
          team_scope: outcome === "wrong-project" ? "other-project" : "import-demo",
          created: action === "prepare"
        }
      });
    });
    await consent.check();
    expect(actions).toEqual([]);
    await prepare.click();
    if (lost || outcome === "wrong-project") {
      await expect(lookup).toBeEnabled();
      await expect(link).toHaveCount(0);
      await expect(
        review.getByRole("button", { name: "Подготовить миссию Stars", disabled: false })
      ).toHaveCount(0);
      expect(actions).toEqual(["prepare"]);
      if (lost) {
        await stock.fill("1");
        await expect(lookup).toHaveCount(0);
        await stock.fill("0");
        await expect(lookup).toBeEnabled();
        await lookup.click();
      }
    }
    if (outcome === "missing" || outcome === "wrong-project") {
      await expect(pane.getByRole("alert")).toBeVisible();
      if (outcome === "missing") {
        await expect(consent).not.toBeChecked();
        await expect(prepare).toBeDisabled();
      }
      await expect(link).toHaveCount(0);
    } else {
      await expect(link).toHaveAttribute("href", "/stars?mission=" + mission);
      await expect(link).toBeVisible();
      if (outcome === "created") {
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 1100 });
          await expect
            .poll(() => review.evaluate((node) => node.scrollWidth - node.clientWidth))
            .toBeLessThanOrEqual(1);
          if (process.env.KOSMORA_CAPTURE_IMPORT)
            await review.screenshot({
              path: process.env.KOSMORA_CAPTURE_IMPORT + "/order-stars-" + width + ".png",
              animations: "disabled"
            });
        }
      }
      await stock.fill("1");
      await expect(link).toHaveCount(0);
      await expect(consent).not.toBeChecked();
      await expect(prepare).toBeDisabled();
      await stock.fill("0");
      await expect(link).toHaveAttribute("href", "/stars?mission=" + mission);
      if (outcome === "created") {
        const saved = {
          id: mission,
          team_scope: "import-demo",
          stage: "working",
          version: 3,
          goal: text,
          admission_goal: text,
          order_review_sha256: createHash("sha256").update(text).digest("hex"),
          messages: [],
          results: [],
          order_review: {
            order_id: "K-185",
            line_count: 2,
            total_kopecks: 89200,
            shortages: 1,
            unknown: 0
          },
          agents: ["manager", "pricing", "stock"].map((id) => ({
            id,
            role: id === "manager" ? "manager" : "executor",
            status: "ready",
            task: "Проверка " + id,
            context_scopes: ["import-demo"]
          })),
          dependencies: { manager: ["pricing", "stock"] }
        };
        // Same order number and amount, different inventory. The first list
        // entry must not displace a deep link even if it arrives earlier.
        const otherGoal = text.replace('"MK-3",0', '"MK-3",1');
        const other = {
          ...saved,
          id: "mission-order-" + "e".repeat(64),
          goal: otherGoal,
          admission_goal: otherGoal,
          order_review_sha256: createHash("sha256").update(otherGoal).digest("hex"),
          order_review: { ...saved.order_review, shortages: 0 }
        };
        await page.route("**/api/v1/stars/missions", (route) => {
          expect(route.request().method()).toBe("GET");
          return route.fulfill({ json: { items: [other, saved] } });
        });
        await page.route("**/api/v1/stars/missions/" + mission, (route) => {
          expect(route.request().method()).toBe("GET");
          return route.fulfill({ json: saved });
        });
        let loaded = false;
        await page.route("**/api/v1/stars/org/import-demo", (route) => {
          expect(route.request().method()).toBe("GET");
          if (!loaded) return route.fulfill({ json: { items: [] } });
          return route.fulfill({
            json: {
              team_scope: "import-demo",
              version: 1,
              nodes: [
                {
                  id: "stock",
                  role: "executor",
                  manager_id: "manager",
                  status: "active",
                  project_ids: ["import-demo"],
                  responsibility_zones: ["склад"],
                  effective_from: "2026-01-01T10:00:00Z"
                }
              ]
            }
          });
        });
        await link.click();
        const plan = page.getByRole("region", { name: "План сверки заказа" });
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 1100 });
          if (width === 390) await page.reload();
          await expect(plan).toContainText("Заказ K-185 · 892,00 ₽ · сверка cccccccc");
          await expect(plan).toContainText("Артикулов с нехваткой — 1");
          await expect(plan).toContainText("Команда ещё не запущена");
          const roster = page.getByRole("region", { name: "Состав постоянной команды" });
          if (width === 1440) {
            await expect(roster).toContainText("Состав команды недоступен.");
            loaded = true;
          } else {
            await expect(roster).toContainText("только просмотр");
            await expect(roster).toContainText("склад");
          }
          await expect(roster.getByRole("button")).toHaveCount(0);
          const list = page.getByRole("combobox", { name: "Сохранённые миссии" });
          await expect(list).toHaveValue(mission);
          await expect(list.locator('option[value="' + other.id + '"]')).toHaveAttribute(
            "label",
            /eeeeeeee$/u
          );
          await plan.getByText("Задание и распределение работы").click();
          await expect(plan.getByRole("listitem")).toHaveCount(3);
          await expect(plan).toContainText(text);
          await expect
            .poll(() => plan.evaluate((node) => node.scrollWidth - node.clientWidth))
            .toBeLessThanOrEqual(1);
        }
        await checkOrderTeamBinding(page, mission);
      }
    }
    expect(actions).toEqual(lost ? ["prepare", "lookup"] : ["prepare"]);
    // Any other POST (grant, model run, external change) would also appear in writes.
    expect(flow.writes).toEqual(["POST " + baseInbox]);
  });
}

test("cancelling bulk edit preserves an unconfirmed Stars receipt and never resends", async ({
  page
}) => {
  const items = Array.from({ length: 9 }, (_, i) => ({
    sku: "WH-" + i,
    quantity: 1,
    unit_price_kopecks: 500
  }));
  const flow = await setup(
    page,
    JSON.stringify({ order_id: "K-185", currency: "RUB", items }),
    true
  );
  const pane = await flow.open();
  await pane.getByRole("checkbox").check();
  await pane.getByRole("button", { name: "Создать канал" }).click();
  await pane.getByText("Ключ сохранён").click();
  await pane.getByRole("button", { name: "Обновить заказы" }).click();
  await pane.getByRole("button", { name: "Сверить заказ" }).click();
  const actions: string[] = [];
  await page.route("**" + baseInbox + "/" + feed_id + "/files/" + file_id + "/stars", (route) => {
    actions.push(route.request().postDataJSON().action);
    if (actions.length === 1) return route.abort("failed");
    return route.fulfill({
      json: {
        mission_id: "mission-order-" + "b".repeat(64),
        team_scope: "import-demo",
        created: false
      }
    });
  });
  const expand = pane.getByText("Задание для Work или Stars");
  await expand.click();
  await pane.getByRole("checkbox", { name: /Сохранить заказ и остатки в Stars/ }).check();
  await pane.getByRole("button", { name: "Подготовить миссию Stars" }).click();
  const check = pane.getByRole("button", { name: "Проверить создание" });
  await expect(check).toBeEnabled();
  for (const name of ["Проверить создание", "Открыть миссию Stars"]) {
    await pane.getByText("Вставить остатки списком").click();
    await pane.getByLabel("Остатки со склада").fill("WH-1;99");
    await pane.getByText("Отмена", { exact: true }).click();
    await expand.click();
    await expect(pane.getByText(name, { exact: true })).toBeVisible();
    if (name === "Проверить создание") await check.click();
  }
  expect(actions).toEqual(["prepare", "lookup"]);
  expect(flow.writes).toEqual(["POST " + baseInbox]);
});

test("Stars order automation reconciles interrupted opt-in and keeps the receipt after disabling", async ({
  page
}) => {
  const flow = await setup(page, example, true);
  const pane = await flow.open();
  await pane.getByRole("checkbox").check();
  await pane.getByRole("button", { name: "Создать канал" }).click();
  await pane.getByText("Ключ сохранён").click();
  const section = pane.getByRole("region", { name: "Автоматизация Stars" });
  const enable = section.getByRole("button", { name: "Включить автоподготовку" });
  await expect(enable).toBeDisabled();
  await section.getByRole("checkbox").check();
  await enable.click();
  await expect(pane.getByRole("alert")).toContainText("Изменение не подтверждено");
  await expect(enable).toHaveCount(0);
  await pane.getByRole("button", { name: "Обновить заказы" }).click();
  await expect(section).toContainText("Черновики Stars · включены");
  const link = pane.getByRole("link", { name: "Открыть сверку в Stars" });
  await expect(link).toHaveAttribute("href", "/stars?mission=mission-order-" + "b".repeat(64));
  const call = "POST " + baseInbox + "/" + feed_id + "/stars-automation";
  expect(flow.writes).toEqual(["POST " + baseInbox, call]);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1050 });
    await expect
      .poll(() => section.evaluate((n) => n.scrollWidth - n.clientWidth))
      .toBeLessThanOrEqual(1);
    if (process.env.KOSMORA_CAPTURE_IMPORT)
      await section.screenshot({
        path: process.env.KOSMORA_CAPTURE_IMPORT + "/automation-" + width + ".png",
        animations: "disabled"
      });
  }
  await section.getByRole("button", { name: "Отключить автоподготовку" }).click();
  await expect(enable).toBeDisabled();
  await expect(link).toBeVisible();
  expect(flow.writes).toEqual(["POST " + baseInbox, call, call]);
});

test("large order accepts two pasted columns, keeps pages in sync and never exports a partial selection", async ({
  page
}) => {
  const items = Array.from({ length: 105 }, (_, i) => ({
    sku: "WH-" + i,
    quantity: 1,
    unit_price_kopecks: 500
  }));
  const flow = await setup(page, JSON.stringify({ order_id: "K-185", currency: "RUB", items }));
  const pane = await flow.open();
  await pane.getByRole("checkbox").check();
  await pane.getByRole("button", { name: "Создать канал" }).click();
  await pane.getByText("Ключ сохранён").click();
  await pane.getByRole("button", { name: "Обновить заказы" }).click();
  await pane.getByRole("button", { name: "Сверить заказ" }).click();
  await pane.getByText("Задание для Work или Stars").click();
  await expect(pane).toContainText("слишком велик");
  await expect(pane.getByLabel("Текст задания")).toHaveCount(0);
  await pane.getByLabel("На складе WH-0", { exact: true }).fill("9");
  await pane.getByText("Вставить остатки списком").click();
  const bulk = pane.getByLabel("Остатки со склада");
  await expect(bulk).toHaveValue("WH-0;9");
  await bulk.fill("WH-0;1\nWH-0;2");
  await pane.getByText("Применить список").click();
  await expect(pane.getByRole("alert")).toContainText("уже указан");
  await expect(pane.getByText("Скачать таблицу CSV")).toHaveCount(0);
  await pane.getByText("Отмена", { exact: true }).click();
  await expect(pane.getByLabel("На складе WH-0", { exact: true })).toHaveValue("9");
  await pane.getByText("Вставить остатки списком").click();
  await bulk.fill(
    items.map((item) => item.sku + "\t" + (item.sku === "WH-104" ? "0" : "1")).join("\n")
  );
  await pane.getByText("Применить список").click();
  await expect(pane).toContainText("WH-104 — не хватает 1 шт.");
  await pane.getByText("Дальше", { exact: true }).click();
  await expect(pane.getByLabel("На складе WH-8", { exact: true })).toHaveValue("1");
  await pane.getByText("Только с нехваткой").click();
  await pane.getByLabel("На складе WH-104").fill("10");
  await expect(pane).toContainText("Все товары есть");
  const pending = page.waitForEvent("download");
  await pane.getByRole("button", { name: "Скачать таблицу CSV" }).click();
  const chunks: Buffer[] = [];
  for await (const part of await (await pending).createReadStream()) chunks.push(Buffer.from(part));
  const rows = Buffer.concat(chunks).toString("utf8").trimEnd().split("\r\n");
  expect(rows).toHaveLength(107);
  expect(rows[105]).toBe("K-185;WH-104;1;500;500;1;10;0;Хватает");
  expect(rows[106]).toBe("Итого;;105;;52500;;;;");
  expect(flow.writes).toEqual(["POST " + baseInbox]);
});

test("an uncertain channel creation is reconciled by reading and never repeated", async ({
  page
}) => {
  const flow = await setup(page);
  const pane = await flow.open();
  // The initial GET must finish before the lost-response scenario takes over.
  await pane.getByRole("checkbox").check();
  let writes = 0,
    reads = 0;
  await page.route("**" + baseInbox + "**", (route) => {
    if (route.request().method() === "POST") {
      writes++;
      return route.abort("connectionreset");
    }
    reads++;
    return route.fulfill({
      json: {
        feed: {
          feed_id,
          revision: 1,
          expires_at: Date.now() + 360000,
          expired: false,
          stopped: false
        },
        files: []
      }
    });
  });
  await pane.getByRole("button", { name: "Создать канал" }).click();
  await expect(pane.getByRole("alert")).toContainText("подтвердить результат");
  await expect(pane.getByRole("button", { name: "Создать канал" })).toHaveCount(0);
  await pane.getByRole("button", { name: "Обновить заказы" }).click();
  await expect(pane.getByRole("button", { name: "Отозвать канал" })).toBeVisible();
  await expect(pane.getByLabel("Ключ магазина")).toHaveCount(0);
  expect(writes).toBe(1);
  expect(reads).toBe(1);
});
