import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";

for (const width of [1440, 390]) {
  test("Personal tools from the composer at " + width, async ({ page, request }, info) => {
    const name = "Редактор фактов " + randomUUID().slice(0, 5);
    const seeded = await request.post("/api/v1/owner-skills", {
      data: {
        name,
        summary: "Сверка фактов с источниками",
        instructions: "Сопоставь источники. Отметь расхождения."
      }
    });
    expect(seeded.status()).toBe(201);
    const skill = (await seeded.json()) as { id: string };
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
    await page.goto("/");
    const input = page.locator("#task");
    await expect(input).toBeEnabled();
    await input.fill("Проверка новостей");
    const plus = page.getByRole("button", { name: "Добавить в чат" });
    const personal = page.getByRole("region", { name: "Мои инструменты" });
    await plus.click();
    await personal.getByRole("button", { name: /Мои инструменты/ }).click();
    const auto = personal.getByRole("checkbox");
    await expect(auto).toBeChecked();
    await auto.uncheck();
    await personal.getByRole("button", { name: new RegExp(name) }).click();
    await expect(personal.getByText("Сопоставь источники. Отметь расхождения.")).toBeVisible();
    const use = personal.getByRole("button", { name: "Применить к следующему запросу" });
    await use.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: info.outputPath("tools-" + width + ".png"),
      animations: "disabled"
    });
    await use.click();
    await personal.getByRole("button", { name: "Создать навык в чате" }).click();
    await expect(input).toHaveValue("Создай навык: Проверка новостей");
    await expect(page.getByRole("button", { name: "Убрать инструмент " + name })).toBeVisible();
    const sending = page.waitForRequest(
      (r) => r.url().endsWith("/api/v1/chats") && r.method() === "POST"
    );
    const saving = page.waitForResponse((r) => r.url().endsWith("/api/v1/owner-skills/learn"));
    await input.press("Enter");
    expect((await sending).postDataJSON()).toMatchObject({
      task_skills: [{ skill_id: skill.id, version: 1 }]
    });
    const result = await saving;
    expect(result.ok()).toBeTruthy();
    expect(result.request().postDataJSON()).toMatchObject({ explicit: true });
    await expect(page.getByRole("button", { name: "Убрать инструмент " + name })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Скрыть уведомление о навыке" })).toBeVisible();
    await plus.click();
    await personal.getByRole("button", { name: /Мои инструменты/ }).click();
    await expect(auto).not.toBeChecked();
    await page.keyboard.press("Escape");
    const next = page.waitForRequest((r) => r.url().endsWith("/messages") && r.method() === "POST");
    await input.fill("Следующий вопрос");
    await input.press("Enter");
    expect((await next).postDataJSON()).not.toHaveProperty("task_skills");
  });
}
test("repeated work produces a reusable private tool, without a separate chat run", async ({
  page,
  request
}) => {
  const secret = randomUUID();
  const seed = await request.post("/api/v1/chats", {
    data: { initial_message: "Составь план работ для " + secret, client_message_id: randomUUID() }
  });
  expect(seed.status()).toBe(201);
  const { chat, stream_url } = (await seed.json()) as { chat: { id: string }; stream_url: string };
  expect(await (await request.get(stream_url)).text()).toContain("event: run.completed");
  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  await page.goto("/?chat=" + chat.id);
  await expect(page.locator(".topbar h1")).toContainText("Составь план работ");
  const input = page.locator("#task");
  const learning = page.waitForResponse((r) => r.url().endsWith("/api/v1/owner-skills/learn"), {
    timeout: 35000
  });
  const sends: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/messages")) sends.push(r.url());
  });
  await input.fill("Составь план работ для следующего месяца");
  await input.press("Enter");
  const response = await learning;
  expect(response.ok()).toBeTruthy();
  const result = (await response.json()) as { status: string; skill: { name: string; id: string } };
  expect(result.status).toBe("created");
  expect(result.skill.name).toBe("План действий");
  await expect(page.getByText(/Новый навык из опыта/)).toBeVisible();
  await page.getByRole("button", { name: "Добавить в чат" }).click();
  const personal = page.getByRole("region", { name: "Мои инструменты" });
  await personal.getByRole("button", { name: /Мои инструменты/ }).click();
  await personal.getByRole("button", { name: /План действий/ }).click();
  await expect(personal.locator("pre")).toContainText("Раздели работу на этапы");
  await expect(personal.locator("pre")).not.toContainText(secret);
  expect(sends).toHaveLength(1);
});
