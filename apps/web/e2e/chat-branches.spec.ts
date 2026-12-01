import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type {
  ChatBranchList,
  GeneralChatDetailResponse,
  GeneralChatMessageAcceptedResponse
} from "@cosmora/contracts";

const api = "http://127.0.0.1:3100";
async function source(page: Page, request: APIRequestContext, twoTurns = true) {
  const created = await request.post(`${api}/api/v1/chats`, {
    data: { initial_message: "Исходный запрос", client_message_id: randomUUID() }
  });
  const first = (await created.json()) as GeneralChatMessageAcceptedResponse;
  expect(created.status()).toBe(201);
  await request.get(`${api}${first.stream_url}`);
  if (twoTurns) {
    const second = await request.post(`${api}/api/v1/chats/${first.chat.id}/messages`, {
      data: { content: "Поздний секрет первоначального чата", client_message_id: randomUUID() }
    });
    await request.get(
      `${api}${((await second.json()) as GeneralChatMessageAcceptedResponse).stream_url}`
    );
  }
  const snapshot = (await (
    await request.get(`${api}/api/v1/chats/${first.chat.id}`)
  ).json()) as GeneralChatDetailResponse;
  await page.goto(`/?chat=${first.chat.id}`);
  await expect(page.locator(".topbar h1")).toHaveText("Исходный запрос");
  await expect(
    page.getByRole("button", { name: "Изменить запрос", exact: true }).first()
  ).toBeEnabled();
  return { id: first.chat.id, snapshot };
}
async function branch(page: Page, original: string) {
  await expect(page).toHaveURL(
    (url) => Boolean(url.searchParams.get("chat")) && url.searchParams.get("chat") !== original
  );
  const id = new URL(page.url()).searchParams.get("chat")!;
  await expect(
    page.getByRole("region", { name: "Обычный чат Kosmora", exact: true }).getByRole("status")
  ).toHaveText("Ответ получен");
  await expect(
    page.getByRole("combobox", { name: "Варианты переписки", exact: true })
  ).toBeVisible();
  return id;
}

test("starts a new chat at an earlier answer and recovers a lost acknowledgement once", async ({
  page,
  request
}) => {
  const original = await source(page, request);
  const originalComposer = page.getByRole("textbox", { name: "Сообщение Kosmora", exact: true });
  await originalComposer.fill("Черновик только в исходном чате");
  let writes = 0;
  await page.route(`**/api/v1/chats/${original.id}/branches/fork`, async (route) => {
    writes++;
    const response = await route.fetch({ maxRetries: 0 });
    expect(response.status()).toBe(201);
    await route.abort();
  });
  const buttons = page.getByRole("button", { name: "Начать новый чат с этого ответа" });
  await expect(buttons).toHaveCount(2);
  await buttons.first().click();
  await expect(page).toHaveURL(
    (url) => Boolean(url.searchParams.get("chat")) && url.searchParams.get("chat") !== original.id
  );
  const id = new URL(page.url()).searchParams.get("chat")!;
  await expect(originalComposer).toBeEnabled();
  await expect(originalComposer).toHaveValue("");
  await expect(page.locator(".message.assistant")).toHaveCount(1);
  const detail = (await (
    await request.get(`${api}/api/v1/chats/${id}`)
  ).json()) as GeneralChatDetailResponse;
  expect(detail.messages.map(({ role, content }) => ({ role, content }))).toEqual(
    original.snapshot.messages.slice(0, 2).map(({ role, content }) => ({ role, content }))
  );
  expect(detail.messages.every((message) => message.run_id === null)).toBe(true);
  expect(writes).toBe(1);
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Варианты переписки" })).toHaveCount(0);
  const originalLink = page.getByRole("link", { name: "Исходный ответ" });
  const selected = original.snapshot.messages[1]!;
  await expect(originalLink).toHaveAttribute(
    "href",
    "/?chat=" + original.id + "&message=" + selected.id
  );
  await originalLink.click();
  await expect(page.locator("#chat-message-" + selected.id)).toBeFocused();
  await expect(originalComposer).toHaveValue("Черновик только в исходном чате");
  expect(await (await request.get(`${api}/api/v1/chats/${original.id}`)).json()).toEqual(
    original.snapshot
  );
});

test("edit preserves the original and composer draft; variants switch and survive reload", async ({
  page,
  request
}) => {
  const original = await source(page, request);
  const composer = page.getByRole("textbox", { name: "Сообщение Kosmora", exact: true });
  await composer.fill("Мой неотправленный черновик");
  await page.getByRole("button", { name: "Изменить запрос", exact: true }).first().click();
  let dialog = page.getByRole("dialog", { name: "Изменить запрос", exact: true });
  await dialog
    .getByRole("textbox", { name: "Новый текст запроса", exact: true })
    .fill("Отменённая правка");
  await dialog.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(composer).toHaveValue("Мой неотправленный черновик");
  await page.getByRole("button", { name: "Изменить запрос", exact: true }).first().click();
  dialog = page.getByRole("dialog", { name: "Изменить запрос", exact: true });
  await dialog
    .getByRole("textbox", { name: "Новый текст запроса", exact: true })
    .fill("Новый независимый запрос");
  await dialog
    .getByRole("button", { name: "Создать вариант и получить ответ", exact: true })
    .click();
  const id = await branch(page, original.id);
  const detail = (await (
    await request.get(`${api}/api/v1/chats/${id}`)
  ).json()) as GeneralChatDetailResponse;
  expect(
    detail.messages.filter((message) => message.role === "user").map((message) => message.content)
  ).toEqual(["Новый независимый запрос"]);
  await page.reload();
  const selector = page.getByRole("combobox", { name: "Варианты переписки", exact: true });
  await expect(selector).toHaveValue(id);
  await selector.selectOption(original.id);
  await expect(page).toHaveURL(new RegExp(`chat=${original.id}`));
  await expect(composer).toHaveValue("Мой неотправленный черновик");
  expect(await (await request.get(`${api}/api/v1/chats/${original.id}`)).json()).toEqual(
    original.snapshot
  );
});

test("regenerates an answer with its preceding context and replays the saved result after reload", async ({
  page,
  request
}) => {
  const original = await source(page, request);
  await page.getByRole("button", { name: "Повторить ответ", exact: true }).last().click();
  const dialog = page.getByRole("dialog", { name: "Повторить ответ", exact: true });
  await expect(dialog).toContainText("Исходная переписка сохранится");
  await dialog
    .getByRole("button", { name: "Создать вариант и получить ответ", exact: true })
    .click();
  const id = await branch(page, original.id);
  const detail = (await (
    await request.get(`${api}/api/v1/chats/${id}`)
  ).json()) as GeneralChatDetailResponse;
  expect(detail.messages.map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "user",
    "assistant"
  ]);
  expect(detail.messages.slice(0, 3).map((message) => message.content)).toEqual(
    original.snapshot.messages.slice(0, 3).map((message) => message.content)
  );
  expect(detail.messages.at(-1)?.id).not.toBe(original.snapshot.messages.at(-1)?.id);
  await page.reload();
  await expect(
    page.getByRole("region", { name: "Обычный чат Kosmora", exact: true }).getByRole("status")
  ).toHaveText("Ответ получен");
  expect(await (await request.get(`${api}/api/v1/chats/${id}`)).json()).toEqual(detail);
});

test("recovers a lost creation response by known branch ID and never posts a second generation", async ({
  page,
  request
}) => {
  const original = await source(page, request, false);
  let writes = 0;
  await page.route(`**/api/v1/chats/${original.id}/branches`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    writes++;
    await route.fetch();
    await route.abort("failed");
  });
  await page.getByRole("button", { name: "Повторить ответ", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Повторить ответ", exact: true })
    .getByRole("button", { name: "Создать вариант и получить ответ", exact: true })
    .click();
  const id = await branch(page, original.id);
  expect(writes).toBe(1);
  const family = (await (
    await request.get(`${api}/api/v1/chats/${id}/branches`)
  ).json()) as ChatBranchList;
  expect(family.items).toHaveLength(2);
  const detail = (await (
    await request.get(`${api}/api/v1/chats/${id}`)
  ).json()) as GeneralChatDetailResponse;
  expect(detail.messages).toHaveLength(2);
});

test("hands two copied files to Koswork, retries after reload and returns to the original answer", async ({
  page,
  request
}) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  const projectId = randomUUID();
  expect(
    (
      await request.post("/api/v1/projects/empty", {
        data: { title: "Приёмка передачи из нового чата", client_project_id: projectId }
      })
    ).status()
  ).toBe(201);
  const base = "/api/v1/projects/" + projectId;
  expect(
    (
      await request.put(base + "/materials", {
        data: { version: 0, instructions: "Отдельно показать доставку.", attachments: [] }
      })
    ).status()
  ).toBe(200);
  expect(
    (
      await request.put(base + "/autonomy-profile", {
        data: { base_level: "A2", overrides: [], expected_version: 1 }
      })
    ).status()
  ).toBe(200);

  await page.goto("/");
  const question = "Сверь два документа и выдели расхождения.";
  await page.getByLabel("Текстовые файлы и код").setInputFiles([
    {
      name: "requirements.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({
          requirements: [{ itemId: "00123", label: "Крепёж", quantity: 10, unit: "шт" }]
        })
      )
    },
    {
      name: "offers.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({
          offers: [
            {
              supplier: "Альфа",
              currency: "RUB",
              deliveryDays: 4,
              additionalCosts: [],
              lines: [{ itemId: "00123", quantity: 8, unit: "шт", unitPrice: 300 }]
            },
            {
              supplier: "Бета",
              currency: "RUB",
              deliveryDays: 5,
              additionalCosts: [],
              lines: [{ itemId: "00123", quantity: 10, unit: "шт", unitPrice: 320 }]
            }
          ]
        })
      )
    }
  ]);
  const editor = page.getByRole("textbox", { name: "Сообщение Kosmora", exact: true });
  await editor.fill(question);
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  const fork = page.getByRole("button", { name: "Начать новый чат с этого ответа" });
  await expect(fork).toBeEnabled();
  const originalChat = new URL(page.url()).searchParams.get("chat");
  expect(originalChat).toBeTruthy();
  await fork.click();
  const origin = page.getByRole("link", { name: "Исходный ответ" });
  await expect(origin).toHaveAttribute("href", new RegExp("chat=" + originalChat + "&message="));
  const originUrl = (await origin.getAttribute("href"))!;
  const forkChat = new URL(page.url()).searchParams.get("chat");
  expect(forkChat).not.toBe(originalChat);
  await expect(editor).toHaveValue("");

  const sent: unknown[] = [];
  let workId: string | undefined;
  await page.route("**" + base + "/work/supplier-handoff", async (route) => {
    sent.push(route.request().postDataJSON());
    const result = await route.fetch();
    expect(result.status()).toBe(201);
    const id = ((await result.json()) as { id: string }).id;
    if (sent.length === 1) {
      workId = id;
      await route.abort("connectionreset");
    } else {
      expect(id).toBe(workId);
      await route.fulfill({ response: result });
    }
  });
  const preview = page.getByRole("region", { name: "Передача в Koswork" });
  const openPreview = async () => {
    await page.getByRole("button", { name: "Сравнить поставщиков в Koswork" }).click();
    await preview.getByRole("combobox", { name: "Проект" }).selectOption(projectId);
    await expect(preview.getByText(question, { exact: true })).toBeVisible();
    await expect(preview.getByText("Отдельно показать доставку.")).toBeVisible();
    await expect(preview.getByRole("checkbox")).toHaveCount(2);
    await expect(preview.getByRole("checkbox", { name: "requirements.json" })).toBeChecked();
    await expect(preview.getByRole("checkbox", { name: "offers.json" })).toBeChecked();
  };
  await openPreview();
  const create = preview.getByRole("button", { name: "Создать задачу сравнения" });
  await create.click();
  await expect(preview.getByRole("alert")).toContainText("Ответ не получен.");
  await page.reload();
  await openPreview();
  await create.click();
  await expect(page).toHaveURL(/[?&]work=[^&]+/);
  expect(sent).toHaveLength(2);
  expect(sent[0]).toEqual(sent[1]);
  expect(sent[0]).toMatchObject({ chat_id: forkChat, attachment_indexes: [0, 1] });

  await page.reload();
  const receipt = page.getByRole("region", { name: "Источники запуска" });
  await expect(receipt).toContainText("requirements.json");
  await expect(receipt).toContainText("offers.json");
  await page.getByRole("link", { name: "Исходное сообщение Kosmora" }).click();
  await expect(page).toHaveURL(new RegExp("chat=" + forkChat + "&message="));
  await expect(origin).toHaveAttribute("href", originUrl);
  await origin.click();
  await expect(page).toHaveURL((url) => url.pathname + url.search === originUrl);
  const originalMessage = new URL(originUrl, page.url()).searchParams.get("message");
  await expect(page.locator("#chat-message-" + originalMessage)).toBeFocused();
});
