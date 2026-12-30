import { expect, test, type Page, type Locator } from "@playwright/test";

const base = "/api/v1/projects/quick-fixture/integrations/custom";
const draft = {
  connector_id: "orders",
  base_url: "https://api.example.com",
  draft_sha256: "a".repeat(64),
  operations: [
    ["GET", "/orders"],
    ["GET", "/orders/{id}"],
    ["PATCH", "/orders/{id}"],
    ["POST", "/events"]
  ].map(([method, path], index) => ({
    id: "op_" + index,
    method,
    path,
    exact_auth: { kind: "none" },
    parameters: [],
    body: null
  })),
  skipped: [],
  execution_enabled: false
};
async function setup(page: Page) {
  const sent: { path: string; method: string; data: string }[] = [];
  const grant = {
    mode: "chat",
    connector_id: "other",
    available: true,
    revision: 1,
    generation: "current",
    operations: Array.from({ length: 7 }, (_, i) => "action" + i)
  };
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET")
      sent.push({ path, method: request.method(), data: request.postData() ?? "" });
    if (path.endsWith("/custom-readiness"))
      return route.fulfill({ json: { wiring: { http: false } } });
    if (path === base + "-mode")
      return route.fulfill({
        json: {
          execution_enabled: false,
          proposals: [],
          grants: [grant, { ...grant, mode: "stars", subject_id: "another", generation: "other" }]
        }
      });
    if (path === base + "-mode/grants") return route.fulfill({ json: { generation: "new" } });
    if (path === base)
      return route.fulfill({
        json: {
          items: [
            {
              connector_id: "orders",
              revision: 1,
              state: "draft",
              draft_sha256: draft.draft_sha256
            }
          ]
        }
      });
    if (path === base + "/orders")
      return route.fulfill({ json: { revision: 1, state: "draft", draft } });
    if (path === base + "/preview")
      return route.fulfill({
        json: {
          ...draft,
          draft_sha256: "b".repeat(64),
          operations: [{ ...draft.operations[2], exact_auth: { kind: "bearer" } }],
          compatibility: { can_save: true, issues: [] }
        }
      });
    return route.fulfill({ json: { items: [], available: false } });
  });
  await page.goto("/custom-integrations/quick-fixture");
  await expect(
    page
      .getByRole("region", { name: "Библиотека интеграций" })
      .getByRole("button", { name: "Открыть" })
  ).toBeEnabled();
  return sent;
}
async function checkWidths(page: Page, panel: Locator, name: string) {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1100 });
    await expect
      .poll(() => panel.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    if (process.env.KOSMORA_CAPTURE_IMPORT)
      await panel.screenshot({
        path: process.env.KOSMORA_CAPTURE_IMPORT + "/" + name + "-" + width + ".png",
        animations: "disabled"
      });
  }
}
test("cURL stays local, sends only reviewed schema, compares the saved revision and invalidates on change", async ({
  page
}) => {
  const requests = await setup(page);
  const quick = page.getByRole("region", { name: "Быстрая настройка" });
  await quick.getByRole("button", { name: /cURL/ }).click();
  await quick.getByLabel("Имя подключения").fill("orders");
  const input = quick.getByLabel("Пример cURL");
  const parse = quick.getByText("Разобрать на устройстве");
  await input.fill("curl https://api.example.com/orders --data @local.json");
  await parse.click();
  await expect(quick.getByRole("alert")).toBeVisible();
  await expect(input).toHaveValue("");
  await input.fill(
    "curl 'https://api.example.com/orders/651716?filter=Alice' -H 'Authorization: Bearer private-fixture' --json '{\"quantity\":1729}' -X PATCH"
  );
  await parse.click();
  await expect(input).toHaveValue("");
  await expect(quick.getByText("Что получит Kosmora")).toBeVisible();
  await expect(quick).not.toContainText(/651716|Alice|private-fixture|1729/);
  await checkWidths(page, quick, "curl");
  expect(requests).toEqual([]);
  await quick.getByText("Отправить схему на проверку").click();
  const changes = page.getByRole("region", { name: "Изменения подключения" });
  await expect(changes).toContainText("Сравнение с версией 1");
  await expect(changes).toContainText("PATCH /orders/{id} · доступ");
  await expect(changes).toContainText("Удалено · POST /events");
  await expect(page.getByRole("button", { name: "Сохранить черновик" })).toBeDisabled();
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ path: base + "/preview", method: "POST" });
  expect(requests[0]!.data).not.toMatch(/651716|Alice|private-fixture|1729/);
  const schema = JSON.parse(JSON.parse(requests[0]!.data).document);
  expect(schema.components.securitySchemes.access).toEqual({ type: "http", scheme: "bearer" });
  const operation = schema.paths["/orders/{id}"].patch;
  expect(operation.parameters).toMatchObject([
    { name: "id", in: "path", required: true },
    { name: "filter", in: "query", required: true }
  ]);
  expect(operation.requestBody.content["application/json"].schema).toMatchObject({
    required: ["quantity"],
    properties: { quantity: { type: "integer" } }
  });
  await input.fill("curl https://api.example.com/other");
  await expect(changes).toHaveCount(0);
  expect(requests).toHaveLength(1);
});

test("refuses replacement if the saved revision changed during review", async ({ page }) => {
  const sent = await setup(page);
  await page.route("**" + base + "/orders", (route) =>
    route.fulfill({ json: { revision: 2, state: "draft", draft } })
  );
  const quick = page.getByRole("region", { name: "Быстрая настройка" });
  await quick.getByRole("button", { name: /cURL/ }).click();
  await quick.getByLabel("Имя подключения").fill("orders");
  await quick.getByLabel("Пример cURL").fill("curl https://api.example.com/orders");
  await quick.getByText("Разобрать на устройстве").click();
  await quick.getByText("Отправить схему на проверку").click();
  await expect(page.getByText(/Предыдущая версия недоступна для сравнения/)).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Проверил операции и адрес/ })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Сохранить черновик" })).toBeDisabled();
  expect(sent.map((item) => item.path)).toEqual([base + "/preview"]);
});
test("a concurrent grant conflict explains the limit and never retries a write", async ({
  page
}) => {
  await setup(page);
  let attempts = 0;
  await page.route("**" + base + "-mode/grants", (route) => {
    attempts++;
    return route.fulfill({ status: 409, json: { error: { code: "CUSTOM_MODE_TOOL_LIMIT" } } });
  });
  await page
    .getByRole("region", { name: "Библиотека интеграций" })
    .getByRole("button", { name: "Открыть" })
    .click();
  const modes = page.getByRole("region", { name: "Интеграции в режимах" });
  await modes.getByRole("checkbox", { name: "GET /orders", exact: true }).check();
  const consent = modes.getByRole("checkbox", { name: /Разрешаю модели выбранного режима/ });
  await consent.check();
  const enable = modes.getByRole("button", { name: "Разрешить предложения" });
  await enable.click();
  await expect(modes.getByText(/В этой задаче закончились места/)).toBeVisible();
  await expect(consent).not.toBeChecked();
  await expect(enable).toBeDisabled();
  await modes.getByRole("button", { name: "Обновить разрешения и предложения" }).click();
  await expect(enable).toBeDisabled();
  expect(attempts).toBe(1);
});

test("suggestions honor slots and subject, require consent and keep the task local", async ({
  page
}) => {
  const requests = await setup(page);
  await page
    .getByRole("region", { name: "Библиотека интеграций" })
    .getByRole("button", { name: "Открыть" })
    .click();
  const modes = page.getByRole("region", { name: "Интеграции в режимах" });
  const picker = modes.getByRole("group", { name: "Подбор действий" });
  const task = picker.getByLabel("Задача агента");
  const pick = picker.getByRole("button", { name: "Отметить подходящие (1)" });
  const consent = modes.getByRole("checkbox", { name: /Разрешаю модели выбранного режима/ });
  const enable = modes.getByRole("button", { name: "Разрешить предложения" });
  const list = modes.getByRole("checkbox", { name: "GET /orders", exact: true });
  const update = modes.getByRole("checkbox", { name: "PATCH /orders/{id}" });
  await task.fill("Покажи заказы");
  await expect(picker).toContainText("занимают 7 из 8");
  await pick.click();
  await expect(list).toBeChecked();
  await expect(update).toBeDisabled();
  await consent.check();
  await task.fill("Обнови заказ");
  await expect(list).not.toBeChecked();
  await expect(consent).not.toBeChecked();
  await pick.click();
  await expect(update).toBeChecked();
  await modes.getByRole("combobox", { name: "Режим", exact: true }).selectOption("stars");
  await expect(task).toBeDisabled();
  await expect(update).not.toBeChecked();
  const subject = modes.getByLabel(/ID дочерней задачи Stars/);
  await subject.fill("run-one");
  await task.fill("Обнови заказ");
  await expect(picker).toContainText("занимают 0 из 8");
  await pick.click();
  await consent.check();
  await subject.fill("run-two");
  await expect(task).toHaveValue("");
  await expect(update).not.toBeChecked();
  await expect(consent).not.toBeChecked();
  await task.fill("Обнови заказ номер 58");
  await checkWidths(page, modes.locator("fieldset"), "picker");
  await pick.click();
  await expect(update).toBeChecked();
  await expect(enable).toBeDisabled();
  await consent.check();
  expect(requests).toEqual([]);
  await enable.click();
  await expect(modes.getByText(/Разрешено создавать только предложения/)).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ path: base + "-mode/grants", method: "PUT" });
  expect(JSON.parse(requests[0]!.data)).toEqual({
    connector_id: "orders",
    mode: "stars",
    subject_id: "run-two",
    operations: ["op_2"],
    expected_generation: null,
    revision: 1,
    draft_sha256: draft.draft_sha256,
    lifetime_seconds: 3600
  });
});
