import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type {
  ChatBranchList,
  GeneralChatDetailResponse,
  GeneralChatMessageAcceptedResponse,
  ManagerWork
} from "@cosmora/contracts";

const api = "http://127.0.0.1:3100";
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
});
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
  const actionMenus = page.getByRole("button", { name: "Действия с ответом" });
  await expect(actionMenus).toHaveCount(2);
  await actionMenus.first().click();
  const buttons = page.getByRole("button", { name: "Начать новый чат с этого ответа" });
  await expect(buttons).toHaveCount(1);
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

test("a different browser account cannot open a direct link to an answer or its fork", async ({
  page,
  browser,
  request
}) => {
  const original = await source(page, request, false);
  const answerId = original.snapshot.messages[1]!.id;
  await page.getByRole("button", { name: "Действия с ответом" }).first().click();
  await page.getByRole("button", { name: "Начать новый чат с этого ответа" }).click();
  await expect(page.getByRole("link", { name: "Исходный ответ" })).toBeVisible();
  const forkId = new URL(page.url()).searchParams.get("chat")!;
  const baseURL = new URL(page.url()).origin;
  const other = await browser.newContext({
    baseURL,
    extraHTTPHeaders: { "x-kosmora-e2e-chat-owner": "b" }
  });
  try {
    await other.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
    const foreign = await other.request.post("/api/v1/chats", {
      data: { initial_message: "Переписка второго владельца", client_message_id: randomUUID() }
    });
    expect(foreign.status()).toBe(201);
    const opened = (await foreign.json()) as GeneralChatMessageAcceptedResponse;
    const tab = await other.newPage();
    await tab.goto(`/?chat=${opened.chat.id}`);
    await expect(tab.locator(".message.user")).toContainText("Переписка второго владельца");
    for (const id of [original.id, forkId]) {
      const [denial] = await Promise.all([
        tab.waitForResponse(
          (response) => new URL(response.url()).pathname === "/api/v1/chats/" + id
        ),
        tab.goto(`/?chat=${id}&message=${answerId}&mode=kosmora`)
      ]);
      expect(denial.status()).toBe(404);
      await expect(tab.locator(".message")).toHaveCount(0);
      await expect(tab.getByText("Исходный запрос", { exact: true })).toHaveCount(0);
    }
    expect((await request.get("/api/v1/chats/" + opened.chat.id)).status()).toBe(404);
    await expect(page.getByRole("link", { name: "Исходный ответ" })).toHaveAttribute(
      "href",
      `/?chat=${original.id}&message=${answerId}`
    );
  } finally {
    await other.close();
  }
});

for (const confidential of [false, true]) {
  test(`keeps the long answer, attachment and scope in a ${confidential ? "confidential" : "project"} fork`, async ({
    page,
    request
  }, info) => {
    const projectId = randomUUID();
    const createdProject = await request.post("/api/v1/projects/empty", {
      data: { title: "Проект области форка", client_project_id: projectId }
    });
    expect(createdProject.status()).toBe(201);
    const created = await request.post("/api/v1/chats", {
      data: {
        initial_message: "Надёжность: длинный Markdown",
        client_message_id: randomUUID(),
        project_id: projectId
      }
    });
    expect(created.status()).toBe(201);
    const first = (await created.json()) as GeneralChatMessageAcceptedResponse;
    await request.get(first.stream_url);
    const originalPath = "/api/v1/chats/" + first.chat.id;
    if (confidential) {
      expect((await request.patch(originalPath, { data: { confidential: true } })).status()).toBe(
        200
      );
    }
    const withFile = await request.post(originalPath + "/messages", {
      data: {
        content: "Приложение к длинному ответу",
        client_message_id: randomUUID(),
        attachments: [{ name: "scope.json", content: '{"scope":"fixture"}' }]
      }
    });
    expect(withFile.status()).toBe(202);
    const next = (await withFile.json()) as GeneralChatMessageAcceptedResponse;
    await request.get(next.stream_url);
    const original = (await (await request.get(originalPath)).json()) as GeneralChatDetailResponse;
    const answer = original.messages.at(-1)!;
    expect(original.messages[1]?.content.length).toBeGreaterThan(35_000);
    let sent = 0;
    await page.route("**" + originalPath + "/branches/fork", async (route) => {
      sent++;
      const response = await route.fetch({ maxRetries: 0 });
      expect(response.status()).toBe(201);
      await route.abort("connectionreset");
    });
    await page.goto(`/?chat=${first.chat.id}&message=${answer.id}&mode=kosmora`);
    const message = page.locator("#chat-message-" + answer.id);
    await message.getByRole("button", { name: "Действия с ответом" }).click();
    const action = message.getByRole("button", {
      name: "Начать новый чат с этого ответа"
    });
    await expect(action).toBeEnabled();
    await action.click();
    const link = page.getByRole("link", { name: "Исходный ответ" });
    await expect(link).toHaveAttribute("href", `/?chat=${first.chat.id}&message=${answer.id}`);
    const forkId = new URL(page.url()).searchParams.get("chat")!;
    expect(forkId).not.toBe(first.chat.id);
    const fork = (await (
      await request.get("/api/v1/chats/" + forkId)
    ).json()) as GeneralChatDetailResponse;
    expect(fork.chat).toMatchObject({ project_id: projectId, confidential });
    const context = ({
      role,
      content,
      attachments
    }: GeneralChatDetailResponse["messages"][number]) => ({ role, content, attachments });
    expect(fork.messages.map(context)).toEqual(original.messages.map(context));
    expect(fork.messages.every(({ run_id }) => run_id === null)).toBe(true);
    expect(sent).toBe(1);
    if (confidential) {
      await expect(
        page.getByRole("button", { name: "Сравнить поставщиков в Koswork" })
      ).toHaveCount(0);
    } else {
      await page.getByRole("button", { name: "Сравнить поставщиков в Koswork" }).click();
      const handoff = page.getByRole("region", { name: "Передача в Koswork" });
      await expect(handoff.getByRole("combobox", { name: "Проект" })).toHaveValue(projectId);
      await expect(handoff.getByRole("combobox", { name: "Проект" })).toBeDisabled();
      await handoff.getByRole("button", { name: "Отмена" }).click();
    }
    await link.click();
    await expect(page.locator("#chat-message-" + answer.id)).toBeFocused();
    expect(await (await request.get(originalPath)).json()).toEqual(original);
    await info.attach("fork-ids", {
      body: JSON.stringify({
        original_chat_id: first.chat.id,
        original_message_id: answer.id,
        fork_chat_id: forkId,
        project_id: projectId,
        fork_posts: sent,
        fork_model_runs: 0,
        confidential
      }),
      contentType: "application/json"
    });
  });
}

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
  await page.getByRole("button", { name: "Действия с ответом" }).last().click();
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
  await page.getByRole("button", { name: "Действия с ответом" }).last().click();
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
}, info) => {
  test.setTimeout(60_000);
  const projectId = randomUUID();
  expect(
    (
      await request.post("/api/v1/projects/empty", {
        data: { title: "Приёмка передачи из нового чата", client_project_id: projectId }
      })
    ).status()
  ).toBe(201);
  const base = "/api/v1/projects/" + projectId;
  const documents = [
    { name: "условия.docx", source_type: "docx", content: "Доставка оплачивается отдельно." },
    { name: "сроки.pdf", source_type: "pdf", content: "Поставка за четыре рабочих дня." }
  ];
  expect(
    (
      await request.put(base + "/materials", {
        data: { version: 0, instructions: "Отдельно показать доставку.", attachments: documents }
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
  const editor = page.getByRole("textbox", { name: "Сообщение Kosmora", exact: true });
  await expect(editor).toBeEnabled();
  await editor.fill(question);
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
    },
    {
      name: "excluded.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ requirements: [{ label: "x".repeat(7780) }] }))
    }
  ]);
  const attached = page.getByRole("list", { name: "Прикреплённые файлы" });
  for (const name of ["requirements.json", "offers.json", "excluded.json"])
    await expect(attached).toContainText(name);
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await page.getByRole("button", { name: "Действия с ответом" }).last().click();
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
  await editor.fill("Неотправленный черновик в новом чате");

  const sent: unknown[] = [];
  let rejectedLimit = 0;
  let workId: string | undefined;
  await page.route("**" + base + "/work/supplier-handoff", async (route) => {
    const result = await route.fetch({ maxRetries: 0 });
    if (result.status() === 400) {
      expect(await result.json()).toEqual({ error: "INVALID_SUPPLIER_SOURCE" });
      rejectedLimit++;
      await route.fulfill({ response: result });
      return;
    }
    expect(result.status()).toBe(201);
    sent.push(route.request().postDataJSON());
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
  const create = preview.getByRole("button", { name: "Создать задачу сравнения" });
  const openPreview = async (restore = false) => {
    await page.getByRole("button", { name: "Сравнить поставщиков в Koswork" }).click();
    if (!restore) {
      await preview.getByRole("combobox", { name: "Проект" }).selectOption(projectId);
      await expect(preview.getByText("Отдельно показать доставку.")).toBeVisible();
      await create.click();
      await expect(preview.getByRole("alert")).toContainText("до 8 000 символов");
      expect(rejectedLimit).toBe(1);
      await expect(editor).toHaveValue("Неотправленный черновик в новом чате");
      await preview.getByRole("checkbox", { name: "excluded.json" }).uncheck();
    }
    await expect(preview.getByRole("combobox", { name: "Проект" })).toHaveValue(projectId);
    await expect(preview.getByText(question, { exact: true })).toBeVisible();
    await expect(preview.getByRole("checkbox")).toHaveCount(3);
    await expect(preview.getByRole("checkbox", { name: "requirements.json" })).toBeChecked();
    await expect(preview.getByRole("checkbox", { name: "offers.json" })).toBeChecked();
    await expect(preview.getByRole("checkbox", { name: "excluded.json" })).not.toBeChecked();
  };
  await openPreview();
  await expect(preview.getByText("Отдельно показать доставку.")).toBeVisible();
  await expect(preview).toContainText("Версия материалов проекта 1");
  await expect(preview).toContainText("условия.docx");
  await expect(preview).toContainText("сроки.pdf");
  await preview.getByRole("button", { name: "Отмена" }).click();
  await expect(editor).toHaveValue("Неотправленный черновик в новом чате");
  await openPreview(true);
  await create.click();
  await expect(preview.getByRole("alert")).toContainText("Ответ не получен.");
  await expect(editor).toHaveValue("Неотправленный черновик в новом чате");
  expect(
    (
      await request.put(base + "/materials", {
        data: {
          version: 1,
          instructions: "Новая редакция материалов.",
          attachments: documents.slice(0, 1)
        }
      })
    ).status()
  ).toBe(200);
  await page.reload();
  await expect(editor).toHaveValue("Неотправленный черновик в новом чате");
  await openPreview(true);
  await expect(preview.getByText("Новая редакция материалов.")).toBeVisible();
  await expect(preview.getByText("Текущие инструкции и материалы проекта")).toBeVisible();
  await expect(preview).toContainText("Версия материалов проекта 2");
  await expect(preview).toContainText("условия.docx");
  await expect(preview).not.toContainText("сроки.pdf");
  await expect(
    preview.getByText("При повторе проверяется прежняя отправка с версией материалов 1.")
  ).toBeVisible();
  await create.click();
  await expect(page).toHaveURL(/[?&]work=[^&]+/);
  expect(sent).toHaveLength(2);
  expect(sent[0]).toEqual(sent[1]);
  expect(sent[0]).toMatchObject({
    chat_id: forkChat,
    attachment_indexes: [0, 1],
    materials_version: 1
  });
  const accepted = await request.get(base + "/work/" + workId);
  expect(accepted.status()).toBe(200);
  expect(await accepted.json()).toMatchObject({
    supplier_handoff: { materials_version: 1 },
    materials: { version: 1, instructions: "Отдельно показать доставку.", attachments: documents }
  });
  const { items } = (await (await request.get(base + "/work")).json()) as {
    items: Array<{ id: string; supplier_handoff: { message_id: string } }>;
  };
  expect(items.map(({ id }) => id)).toEqual([workId]);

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
  const proof = info.outputPath("handoff-ids.json");
  await writeFile(
    proof,
    JSON.stringify(
      {
        original_chat_id: originalChat,
        original_answer_id: originalMessage,
        fork_chat_id: forkChat,
        handoff_message_id: items[0]!.supplier_handoff.message_id,
        work_id: workId,
        materials_version: 1,
        material_version_after_post: 2,
        posts: sent.length,
        accepted_work: items.length
      },
      null,
      2
    ) + "\n"
  );
  await info.attach("handoff-ids", { path: proof, contentType: "application/json" });
});

test("preserves a dated Research snapshot alongside chat files through Work acceptance", async ({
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
      await request.put(base + "/autonomy-profile", {
        data: { base_level: "A2", overrides: [], expected_version: 1 }
      })
    ).status()
  ).toBe(200);

  const researchStarted = await request.post("/api/v1/research", {
    data: {
      project_id: projectId,
      question: "Какой код указан в архиве лунной станции?",
      synthesize: true,
      client_request_id: randomUUID()
    }
  });
  expect(researchStarted.status()).toBe(201);
  const researchId = ((await researchStarted.json()) as { id: string }).id;
  const researchPath = "/api/v1/research/" + researchId;
  await expect
    .poll(
      async () =>
        (
          (await (await request.get(researchPath)).json()) as {
            status: string;
          }
        ).status
    )
    .toBe("completed");
  const markdown = await (await request.get(researchPath + "/export/md")).text();
  const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
  const researchPreview = await request.post(base + "/materials/artifacts/preview", {
    data: {
      source: { kind: "research", id: researchId, version: 1, sha256: sha256(markdown) },
      selection: { kind: "full" }
    }
  });
  expect(researchPreview.status()).toBe(200);
  const research = (await researchPreview.json()) as {
    attachment: { name: string; content: string };
    attachment_sha256: string;
  };
  expect(research.attachment.content).toContain("SELENE-047");
  expect(sha256(research.attachment.content)).toBe(research.attachment_sha256);
  expect(
    (
      await request.put(base + "/materials", {
        data: {
          version: 0,
          instructions: "Отдельно показать доставку.",
          attachments: [research.attachment]
        }
      })
    ).status()
  ).toBe(200);
  await page.goto("/");
  const question = "Сверь два документа и выдели расхождения.";
  const editor = page.getByRole("textbox", { name: "Сообщение Kosmora", exact: true });
  await expect(editor).toBeEnabled();
  await editor.fill(question);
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
  const attachments = page.getByRole("list", { name: "Прикреплённые файлы" });
  await expect(attachments).toContainText("requirements.json");
  await expect(attachments).toContainText("offers.json");
  const post = page.waitForRequest(
    (request) => new URL(request.url()).pathname === "/api/v1/chats" && request.method() === "POST"
  );
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  expect((await post).postDataJSON()).toMatchObject({
    attachments: [{ name: "requirements.json" }, { name: "offers.json" }]
  });
  await page.getByRole("button", { name: "Действия с ответом" }).last().click();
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
    await expect(
      preview.getByText("Материалы проекта — " + research.attachment.name + ".")
    ).toBeVisible();
    await expect(preview.getByRole("checkbox")).toHaveCount(2);
    await expect(preview.getByRole("checkbox", { name: "requirements.json" })).toBeChecked();
    await expect(preview.getByRole("checkbox", { name: "offers.json" })).toBeChecked();
    await expect(
      preview.getByRole("link", { name: "Ответ, из которого начат чат" })
    ).toHaveAttribute("href", originUrl);
    await expect(
      preview.getByRole("list", { name: "Файлы версии материалов проекта" })
    ).toContainText(research.attachment_sha256);
    const inputHashes = preview
      .getByRole("list", { name: "Выбранные вложения сообщения" })
      .locator("code");
    await expect(inputHashes).toHaveCount(2);
    return inputHashes.allTextContents();
  };
  const hashes = await openPreview();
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
  const workResponse = await request.get(base + "/work/" + workId);
  expect(workResponse.status()).toBe(200);
  const acceptedWork = (await workResponse.json()) as ManagerWork;
  expect(acceptedWork.supplier_handoff).toMatchObject({
    chat_id: forkChat,
    message: question,
    materials_version: 1
  });
  expect(acceptedWork.supplier_handoff?.inputs.map((file) => file.sha256)).toEqual(hashes);
  expect(acceptedWork.materials).toEqual({
    version: 1,
    instructions: "Отдельно показать доставку.",
    attachments: [research.attachment]
  });
  const delivery = page.getByRole("region", { name: "Сдача сравнения поставщиков" });
  const download = page.waitForEvent("download");
  await delivery.getByRole("link", { name: "supplier-comparison.csv", exact: true }).click();
  const downloadedCsv = await readFile(await (await download).path());
  expect(downloadedCsv.toString()).toContain("00123");
  const metadataResponse = await request.get(base + "/work/" + workId + "/supplier-delivery");
  expect(metadataResponse.status()).toBe(200);
  const metadata = (await metadataResponse.json()) as {
    files: { name: string; sha256: string; version: number }[];
  };
  expect(metadata.files.find((file) => file.name === "supplier-comparison.csv")).toMatchObject({
    sha256: sha256(downloadedCsv),
    version: 1
  });
  await page.getByRole("button", { name: "Принять результат", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Результат принят владельцем" })
  ).toBeVisible();
  const finalWork = (await (await request.get(base + "/work/" + workId)).json()) as ManagerWork;
  expect(finalWork.result_accepted_at).toBeTruthy();
  expect(finalWork.version).toBeGreaterThan(acceptedWork.version);
  await test.info().attach("supplier-comparison.csv", {
    body: downloadedCsv,
    contentType: "text/csv"
  });
  await test.info().attach("mixed-work-provenance", {
    body: JSON.stringify(
      {
        research: {
          id: researchId,
          version: 1,
          export_sha256: sha256(markdown),
          attachment_sha256: research.attachment_sha256
        },
        source_chat_id: finalWork.supplier_handoff?.chat_id,
        source_message_id: finalWork.supplier_handoff?.message_id,
        original_answer: originUrl,
        materials_version: finalWork.materials?.version,
        input_files: finalWork.supplier_handoff?.inputs,
        result: metadata.files,
        work_id: workId,
        accepted_work_version: finalWork.version,
        accepted_at: finalWork.result_accepted_at
      },
      null,
      2
    ),
    contentType: "application/json"
  });
  await page.getByRole("link", { name: "Исходное сообщение Kosmora" }).click();
  await expect(page).toHaveURL(new RegExp("chat=" + forkChat + "&message="));
  const progress = page.getByRole("region", { name: "Поручение из этого сообщения" });
  await expect(progress.locator("[data-work-id]")).toHaveAttribute("data-work-id", workId!);
  await expect(progress).toContainText("Результат готов");
  await expect(progress).toContainText("Результат принят владельцем");
  await expect(progress.getByRole("region", { name: "Прогресс Work" })).toContainText(
    "supplier-comparison.csv"
  );
  await expect(origin).toHaveAttribute("href", originUrl);
  await origin.click();
  await expect(page).toHaveURL((url) => url.pathname + url.search === originUrl);
  const originalMessage = new URL(originUrl, page.url()).searchParams.get("message");
  await expect(page.locator("#chat-message-" + originalMessage)).toBeFocused();
});
