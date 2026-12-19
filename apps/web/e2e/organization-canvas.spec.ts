import { expect, test } from "@playwright/test";
import type { StarsOrganization } from "@cosmora/contracts";

test.use({ extraHTTPHeaders: { "x-kosmora-e2e-chat-owner": "stars" } });

test("edits a multi-department organization and preserves a stale draft", async ({
  page,
  request
}) => {
  test.setTimeout(60_000);
  const title = "Холдинг " + crypto.randomUUID();
  await page.goto("/stars/organizations");
  await page.getByRole("button", { name: "Пропустить", exact: true }).click();
  const fresh = page.getByLabel("Название команды", { exact: true });
  const directory = page.getByRole("button", { name: "Организации", exact: true });
  await expect(fresh.or(directory)).toBeVisible();
  if (await directory.isVisible()) {
    await directory.click();
    await page.getByLabel("Название новой организации").fill(title);
    await page.getByRole("button", { name: "Создать организацию", exact: true }).click();
  } else {
    await fresh.fill(title);
    await page.getByRole("button", { name: "Создать команду", exact: true }).click();
  }

  await expect(page.getByRole("region", { name: "Карта агентов" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Добавить подразделение", exact: true })
  ).toBeHidden();
  await expect(page.getByRole("complementary", { name: "Разделы Stars" })).toBeVisible();
  await page.getByRole("navigation").getByRole("button", { name: "Агенты", exact: true }).click();
  await page.getByText("Расширенная структура и назначения", { exact: true }).click();
  await page.getByRole("button", { name: "Добавить подразделение", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Организация создана.");
  await page.getByLabel("Название подразделения").fill("Офис");
  await page.getByRole("button", { name: "+ Подразделение", exact: true }).click();
  await page.getByLabel("Название подразделения").fill("Бизнес А");
  await page.getByRole("button", { name: "Добавить подразделение", exact: true }).click();
  await page.getByLabel("Название подразделения").fill("Бизнес Б");
  await page
    .locator("details.advanced")
    .getByRole("button", { name: "Добавить агента", exact: true })
    .click();
  await page.getByLabel("Имя участника").fill("Финансист");
  await page.getByLabel("Функция", { exact: true }).fill("Бюджет");
  await page.getByLabel("Инструкции агента").fill("Проверять суммы");
  for (const [department, position] of [
    ["Бизнес А", "Финансы А"],
    ["Бизнес Б", "Финансы Б"]
  ] as const) {
    await page.getByRole("button", { name: department, exact: true }).click();
    await page.getByLabel("Участник для назначения").selectOption({ label: "Финансист" });
    await page.getByRole("button", { name: "Назначить участника", exact: true }).click();
    await page.getByLabel("Название должности").fill(position);
  }
  await page.getByRole("button", { name: "Сохранить структуру", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Структура сохранена. Версия 2.");
  const list = (await (await request.get("/api/v1/stars/organizations")).json()) as {
    items: Array<{ team_scope: string; name: string }>;
  };
  const id = list.items.find((item) => item.name === title)!.team_scope;
  const url = "/api/v1/stars/organizations/" + encodeURIComponent(id);
  const saved = (await (await request.get(url)).json()) as StarsOrganization;
  expect(saved.configuration.participants).toHaveLength(1);
  expect(saved.configuration.assignments).toHaveLength(2);
  expect(saved.configuration.assignments[0]!.participant_id).toBe(
    saved.configuration.assignments[1]!.participant_id
  );
  expect(saved.configuration.assignments[0]!.department_id).not.toBe(
    saved.configuration.assignments[1]!.department_id
  );
  await page.reload();
  await expect(page.getByRole("region", { name: "Карта агентов" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Разделы Stars" })).toBeVisible();
  await page.getByRole("navigation").getByRole("button", { name: "Агенты", exact: true }).click();
  await page.getByText("Расширенная структура и назначения", { exact: true }).click();
  await expect(page.getByRole("button", { name: /^Финансист · Финансы А/ })).toBeVisible();
  await expect(page.locator("[data-planet]")).toHaveCount(1);
  await expect(page.getByRole("button", { name: /^Финансист · Финансы Б/ })).toBeVisible();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "Настройки", exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "Разделы настроек" })
    .getByRole("button", { name: "Команда", exact: true })
    .click();
  await page.getByLabel("Название организации").fill("Локальная правка");
  expect(
    (
      await request.put(url, {
        data: {
          expected_version: saved.version,
          configuration: { ...saved.configuration, name: "Другое окно" }
        }
      })
    ).ok()
  ).toBe(true);
  await page.getByRole("button", { name: "Сохранить структуру", exact: true }).click();
  const canvas = page.getByRole("region", { name: "Stars — управление командой", exact: true });
  await expect(canvas.getByRole("alert")).toContainText("Версия изменилась");
  await expect(page.getByLabel("Название организации")).toHaveValue("Локальная правка");
  await expect(
    page.getByRole("button", { name: "Сохранить структуру", exact: true })
  ).toBeDisabled();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Загрузить сохранённую версию" }).click();
  await expect(page.getByLabel("Название организации")).toHaveValue("Другое окно");
  expect((await request.get(url, { headers: { "x-kosmora-e2e-chat-owner": "b" } })).status()).toBe(
    404
  );
  await page.goto("/?surface=multi-agent&team=" + encodeURIComponent(id));
  const map = page.getByRole("img", { name: "Связи между агентами" });
  await expect(map).toBeVisible();
  // The embedded workspace's generic icon rule must not shrink the star canvas.
  const widthRatio = () =>
    map.evaluate(
      (svg) => svg.getBoundingClientRect().width / svg.parentElement!.getBoundingClientRect().width
    );
  await expect.poll(widthRatio).toBeGreaterThan(0.98);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(widthRatio).toBeGreaterThan(0.98);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
