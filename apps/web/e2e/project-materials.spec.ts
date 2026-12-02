import { expect, test } from "@playwright/test";

test("stores actual project materials, reloads them and preserves edits on version conflict", async ({
  page,
  request
}) => {
  const created = await request.post("http://127.0.0.1:3100/api/v1/projects", {
    data: { initial_message: "Материалы проекта", client_message_id: crypto.randomUUID() }
  });
  expect(created.status()).toBe(201);
  const { project } = (await created.json()) as { project: { id: string } };
  await page.goto(`/?project=${project.id}&view=context`);
  await page.getByLabel("Требования к проекту").fill("Пиши ответы по-русски.");
  await page
    .getByRole("tabpanel", { name: "Контекст проекта" })
    .getByLabel("Текстовые файлы и код")
    .setInputFiles({
      name: "requirements.md",
      mimeType: "text/plain",
      buffer: Buffer.from("Нужно сохранять историю")
    });
  await page.getByRole("button", { name: "Сохранить материалы", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Материалы сохранены" })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Требования к проекту")).toHaveValue("Пиши ответы по-русски.");
  await expect(page.getByRole("list", { name: "Прикреплённые файлы" })).toContainText(
    "requirements.md"
  );
  const saved = await request.get(`http://127.0.0.1:3100/api/v1/projects/${project.id}/materials`);
  const value = (await saved.json()) as { version: number };
  await request.put(`http://127.0.0.1:3100/api/v1/projects/${project.id}/materials`, {
    data: { version: value.version, instructions: "Другой редактор", attachments: [] }
  });
  await page.getByLabel("Требования к проекту").fill("Мой несохранённый черновик");
  await page.getByRole("button", { name: "Сохранить материалы", exact: true }).click();
  await expect(
    page.getByRole("tabpanel", { name: "Контекст проекта" }).getByRole("alert")
  ).toContainText("другом окне");
  await expect(page.getByLabel("Требования к проекту")).toHaveValue("Мой несохранённый черновик");
});

test("uses saved project instructions after moving an ordinary chat and reopening it", async ({
  page,
  request
}) => {
  const created = await request.post("/api/v1/projects/empty", {
    data: { title: "Поставка по спецификации", client_project_id: crypto.randomUUID() }
  });
  expect(created.status()).toBe(201);
  const { project } = (await created.json()) as { project: { id: string } };
  const instructions = "Маркер условий поставки 80427";
  await page.goto(`/?project=${project.id}&view=context`);
  await page.getByLabel("Требования к проекту").fill(instructions);
  await page.getByRole("button", { name: "Сохранить материалы", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Материалы сохранены" })).toBeVisible();

  const accepted = await request.post("/api/v1/chats", {
    data: { initial_message: "Обсудим поставку", client_message_id: crypto.randomUUID() }
  });
  expect(accepted.status()).toBe(201);
  const { chat, stream_url: streamUrl } = (await accepted.json()) as {
    chat: { id: string; title: string };
    stream_url: string;
  };
  expect((await request.get(streamUrl)).ok()).toBe(true);
  await page.goto(`/?chat=${chat.id}`);
  await page.getByLabel(`Действия с чатом «${chat.title}»`).click();
  const menu = page.getByRole("dialog", { name: `Меню чата «${chat.title}»` });
  await menu.getByRole("button", { name: "В проект / переместить" }).click();
  await menu.getByRole("combobox", { name: "Проект", exact: true }).selectOption(project.id);
  await expect
    .poll(
      async () => (await (await request.get(`/api/v1/chats/${chat.id}`)).json()).chat.project_id
    )
    .toBe(project.id);
  await page.reload();
  await page.getByLabel("Сообщение Kosmora").fill("Уточни условия поставки");
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page.locator(".message.assistant").last()).toContainText(instructions);
  await page.reload();
  await expect(page.locator(".message.assistant").last()).toContainText(instructions);
});
