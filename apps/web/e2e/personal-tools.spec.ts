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
}, info) => {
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
  await personal.getByText("Как создан навык").click();
  await expect(personal.locator("time")).toHaveCount(2);
  await expect(personal).not.toContainText(secret);
  const pack = await request.get("/api/v1/owner-skills/" + result.skill.id + "/package");
  expect(pack.ok()).toBeTruthy();
  const body: unknown = await pack.json();
  expect(body).toMatchObject({ permissions: [], execution: "disabled" });
  expect(body).not.toHaveProperty("origin");
  expect(JSON.stringify(body)).not.toContain(secret);
  expect(sends).toHaveLength(1);
  await page.goto("/skills");
  await page
    .getByRole("complementary", { name: "Мои Skills" })
    .getByRole("button", { name: "План действий Версия 1", exact: true })
    .click();
  const editor = page.getByRole("region", { name: "Редактор Skill", exact: true });
  await editor.getByText("Как создан навык").click();
  await expect(editor.locator("time")).toHaveCount(2);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const origin = editor.locator("details").filter({ hasText: "Как создан навык" });
    await origin.scrollIntoViewIfNeeded();
    await expect(origin).toBeVisible();
    expect(await origin.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await origin.screenshot({
      path: info.outputPath("skill-origin-" + width + ".png"),
      animations: "disabled"
    });
  }
  await editor
    .getByRole("textbox", { name: "Инструкция", exact: true })
    .fill("api_key = " + "synthetic-only-123456789");
  await editor.getByRole("button", { name: "Скачать черновик" }).click();
  await expect(page.getByText(/Удалите из инструкции ключи/)).toBeVisible();
});

for (const width of [1440, 390])
  test(
    "suggest and preview a revision after two measured misses at " + width,
    async ({ page, request }, info) => {
      const name = "Сравнение поставщиков " + randomUUID().slice(0, 6);
      const created = await request.post("/api/v1/owner-skills", {
        data: { name, summary: "Сравнение условий", instructions: "Ответь списком." }
      });
      expect(created.status()).toBe(201);
      const { id } = (await created.json()) as { id: string };
      let chatId = "";
      for (const product of ["чай", "кофе"]) {
        const response = await request.post(
          chatId ? "/api/v1/chats/" + chatId + "/messages" : "/api/v1/chats",
          {
            data: {
              ...(chatId ? { content: product } : { initial_message: product }),
              client_message_id: randomUUID(),
              task_skills: [{ skill_id: id, version: 1 }]
            }
          }
        );
        expect(response.ok()).toBeTruthy();
        const accepted = (await response.json()) as { chat: { id: string }; stream_url: string };
        chatId = accepted.chat.id;
        expect(await (await request.get(accepted.stream_url)).text()).toContain(
          "event: run.completed"
        );
      }
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
      await page.goto("/?chat=" + chatId);
      await expect(page.locator(".topbar h1")).toContainText("чай");
      const input = page.locator("#task");
      await input.fill("Сравни поставщиков");
      await page.getByRole("button", { name: "Добавить в чат" }).click();
      const personal = page.getByRole("region", { name: "Мои инструменты" });
      await personal.getByRole("button", { name: /Мои инструменты/ }).click();
      const choice = personal.getByRole("button", { name: new RegExp(name) });
      await expect(choice).toContainText("Совет");
      await choice.click();
      await expect(personal.getByText(/Условия выполнены в 0 из 2/)).toBeVisible();
      const save = personal.getByRole("button", { name: "Сохранить как v2" });
      await save.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: info.outputPath("insights-" + width + ".png"),
        animations: "disabled"
      });
      await save.click();
      await expect(personal.getByText(/Сохранена v2/)).toBeVisible();
      const updated = (await (await request.get("/api/v1/owner-skills/" + id)).json()) as {
        versions: { instructions: string }[];
      };
      expect(updated.versions).toHaveLength(2);
      expect(updated.versions[0]!.instructions).toContain("Самопроверка.");
      expect(updated.versions[1]!.instructions).toBe("Ответь списком.");
      await personal.getByRole("button", { name: "Применить к следующему запросу" }).click();
      await page.keyboard.press("Escape");
      const next = page.waitForRequest(
        (r) => r.method() === "POST" && r.url().endsWith("/messages")
      );
      const completion = page.waitForResponse((r) => r.url().endsWith("/owner-skills/learn"), {
        timeout: 35000
      });
      await input.press("Enter");
      expect((await next).postDataJSON()).toMatchObject({
        task_skills: [{ skill_id: id, version: 2 }]
      });
      expect((await completion).ok()).toBeTruthy();
      await page.getByRole("button", { name: "Добавить в чат" }).click();
      await personal.getByRole("button", { name: /Мои инструменты/ }).click();
      await choice.click();
      await expect(personal.getByText(/По правилам v2/)).toContainText(
        "v1 прошла 0 из 2, v2 — 0 из 1"
      );
      await personal.getByText("Вернуть v1", { exact: true }).click();
      const restore = personal.getByRole("button", { name: "Восстановить как v3" });
      await restore.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: info.outputPath("restore-" + width + ".png"),
        animations: "disabled"
      });
      await restore.click();
      await expect(personal.getByText(/Восстановлена v1 как v3/)).toBeVisible();
      const restored = (await (await request.get("/api/v1/owner-skills/" + id)).json()) as {
        versions: { instructions: string }[];
      };
      expect(restored.versions.map((v) => v.instructions)).toEqual([
        "Ответь списком.",
        updated.versions[0]!.instructions,
        "Ответь списком."
      ]);
    }
  );

test("reopening the current chat after a lost stream finishes an explicit skill request once", async ({
  page
}) => {
  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  await page.goto("/");
  const input = page.locator("#task");
  await expect(input).toBeEnabled();
  const posts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/(?:chats|learn)$/.test(r.url()))
      posts.push(new URL(r.url()).pathname);
  });
  let done!: () => void;
  const terminal = new Promise<void>((resolve) => {
    done = resolve;
  });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/api/v1/chat-runs/*/events",
    async (route) => {
      const stream = await route.fetch();
      expect(await stream.text()).toContain("event: run.completed");
      done();
      await hold;
      await route.abort().catch(() => undefined);
    },
    { times: 1 }
  );
  await input.fill("Создай навык оценки сметы");
  await input.press("Enter");
  await terminal;
  await expect(page).toHaveURL(/chat=/);
  const marker = await page.evaluate(() =>
    Object.keys(sessionStorage)
      .filter((k) => k.startsWith("kosmora:pending-skill:"))
      .map((k) => sessionStorage.getItem(k))
  );
  expect(marker).toHaveLength(1);
  expect(marker[0]).not.toContain("сметы");
  const learnt = page.waitForResponse((r) => r.url().endsWith("/owner-skills/learn"), {
    timeout: 35000
  });
  try {
    await page.reload();
  } finally {
    release();
  }
  expect((await learnt).ok()).toBeTruthy();
  await expect(page.getByRole("button", { name: "Скрыть уведомление о навыке" })).toBeVisible();
  expect(posts).toEqual(["/api/v1/chats", "/api/v1/owner-skills/learn"]);
  expect(
    await page.evaluate(() =>
      Object.keys(sessionStorage).filter((k) => k.startsWith("kosmora:pending-skill:"))
    )
  ).toEqual([]);
});
