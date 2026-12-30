import { expect, test } from "@playwright/test";
import type {
  GeneralChatDetailResponse,
  GeneralChatMessageAcceptedResponse
} from "@cosmora/contracts";
import { settleRouteAction } from "../src/app/browser-route-teardown";

// Optional diagnostic stress; never retries a failed case.
if (process.env.DRAFT_STRESS_CPU === "1") {
  test.beforeEach(async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    await page.addInitScript(() => {
      const records: unknown[] = [];
      (window as unknown as { draftProbe: unknown[] }).draftProbe = records;
      const remember = (kind: string, key: string, value: string) => {
        if (records.length < 250)
          records.push({ kind, key, value, at: performance.now(), url: location.search });
      };
      const write = Object.getOwnPropertyDescriptor(Storage.prototype, "setItem")!
        .value as Storage["setItem"];
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith("cosmora:composer-draft:")) remember("storage", key, value);
        return write.call(this, key, value);
      };
      document.addEventListener(
        "input",
        (event) => {
          if (event.target instanceof HTMLTextAreaElement)
            remember("input", event.target.id, event.target.value);
        },
        true
      );
    });
  });
  test.afterEach(async ({ page }, info) => {
    if (info.status !== info.expectedStatus && !page.isClosed()) {
      const records = await page.evaluate(
        () => (window as unknown as { draftProbe: unknown[] }).draftProbe
      );
      await info.attach("draft-probe", {
        body: JSON.stringify(records, null, 2),
        contentType: "application/json"
      });
    }
  });
}

const draftFiles = [
  { name: "draft.ts", mimeType: "text/plain", buffer: Buffer.from("export const saved = true;") }
];

test("new chat during a delayed initial read stays usable and ignores the late response", async ({
  page,
  request
}) => {
  const response = await request.post("/api/v1/chats", {
    data: { initial_message: "Delayed initial history", client_message_id: crypto.randomUUID() }
  });
  const { chat } = (await response.json()) as { chat: { id: string } };
  let release!: () => void;
  let intercepted!: () => void;
  let completed!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    intercepted = resolve;
  });
  const finished = new Promise<void>((resolve) => {
    completed = resolve;
  });
  await page.route(`**/api/v1/chats/${chat.id}`, async (route) => {
    const detail = await route.fetch();
    intercepted();
    await held;
    await route.fulfill({ response: detail });
    completed();
  });
  await page.goto(`/?chat=${chat.id}`);
  await started;
  await expect(page.getByLabel("Сообщение Kosmora")).toBeDisabled();
  await page.locator(".sidebar").getByRole("button", { name: "Новый чат", exact: true }).click();
  await expect(page.getByLabel("Сообщение Kosmora")).toBeEnabled();
  await page.getByLabel("Сообщение Kosmora").fill("Текст нового чата");
  release();
  await finished;
  await expect(page.getByLabel("Сообщение Kosmora")).toHaveValue("Текст нового чата");
  await expect(page.locator(".message.user")).toHaveCount(0);
  await expect(page).not.toHaveURL(/chat=/);
});

test("restores text and files after closing the tab, isolates chats, removes and clears accepted drafts", async ({
  page,
  context,
  request
}) => {
  // This case needs an idle chat, not successful seed generation. Use the held
  // fixture and confirm owner cancellation before exercising draft persistence.
  const response = await request.post("/api/v1/chats", {
    data: {
      initial_message: "Останови этот тестовый запуск",
      client_message_id: crypto.randomUUID()
    }
  });
  expect(response.status()).toBe(201);
  const { chat, run_id } = (await response.json()) as { chat: { id: string }; run_id: string };
  const cancelled = await request.post(`/api/v1/chat-runs/${run_id}/cancel`);
  expect(cancelled.status()).toBe(200);
  expect(await cancelled.json()).toEqual({ run_id, status: "cancelled" });
  const seed = await request.get(`/api/v1/chats/${chat.id}`);
  expect(seed.ok()).toBe(true);
  expect(((await seed.json()) as GeneralChatDetailResponse).messages).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ role: "assistant", run_id, status: "cancelled" })
    ])
  );
  await page.goto(`/?chat=${chat.id}`);
  const editor = page.getByRole("textbox", { name: "Сообщение Kosmora" });
  await editor.fill("Несохранённый текст");
  await expect(editor).toHaveValue("Несохранённый текст");
  await page.getByLabel("Текстовые файлы и код").setInputFiles(draftFiles);
  await expect(page.getByRole("list", { name: "Прикреплённые файлы" })).toContainText("draft.ts");
  expect(await page.getByLabel("Сообщение Kosmora").inputValue()).toBe("Несохранённый текст");
  expect(
    await page.evaluate((id) => localStorage.getItem(`cosmora:composer-draft:chat:${id}`), chat.id)
  ).toBe("Несохранённый текст");
  const url = page.url();
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto(url);
  await expect(reopened.getByLabel("Сообщение Kosmora")).toHaveValue("Несохранённый текст");
  await expect(reopened.getByRole("list", { name: "Прикреплённые файлы" })).toContainText(
    "draft.ts"
  );
  await reopened
    .locator(".sidebar")
    .getByRole("button", { name: "Новый чат", exact: true })
    .click();
  await expect(reopened.getByLabel("Сообщение Kosmora")).toHaveValue("");
  await expect(reopened.getByRole("list", { name: "Прикреплённые файлы" })).toHaveCount(0);
  await reopened.goto(url);
  await reopened.getByRole("button", { name: "Удалить draft.ts" }).click();
  await reopened.reload();
  await expect(reopened.getByRole("list", { name: "Прикреплённые файлы" })).toHaveCount(0);
  await expect(reopened.getByLabel("Сообщение Kosmora")).toHaveValue("Несохранённый текст");
  await expect(reopened.getByLabel("Текстовые файлы и код")).toBeEnabled();
  await reopened.getByLabel("Текстовые файлы и код").setInputFiles(draftFiles);
  await expect(reopened.getByRole("list", { name: "Прикреплённые файлы" })).toContainText(
    "draft.ts"
  );
  const acknowledgement = reopened.waitForResponse(
    (reply) =>
      reply.request().method() === "POST" &&
      new URL(reply.url()).pathname === `/api/v1/chats/${chat.id}/messages`
  );
  await reopened.getByRole("button", { name: "Отправить", exact: true }).click();
  const accepted = await acknowledgement;
  const acceptedBody = (await accepted.json()) as { error?: { code?: string } };
  expect(
    accepted.ok(),
    `HTTP ${accepted.status()}: ${acceptedBody.error?.code ?? "accepted"}`
  ).toBe(true);
  // Draft acknowledgement follows the durable user write. Background provider
  // completion and network recovery are verified by the stream scenarios below.
  await expect(reopened.getByLabel("Сообщение Kosmora")).toHaveValue("");
  const persisted = await request.get(`/api/v1/chats/${chat.id}`);
  expect(persisted.ok()).toBe(true);
  expect(((await persisted.json()) as GeneralChatDetailResponse).messages).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        role: "user",
        content: "Несохранённый текст",
        attachments: [{ name: "draft.ts", content: "export const saved = true;" }]
      })
    ])
  );
  await reopened.reload();
  await expect(reopened.getByLabel("Сообщение Kosmora")).toHaveValue("");
  await expect(reopened.getByRole("list", { name: "Прикреплённые файлы" })).toHaveCount(0);
  await expect(reopened.locator(".message.user")).toHaveCount(2);
});

test("retains project materials across reload without leaking into the new-chat draft", async ({
  page,
  request
}) => {
  const response = await request.post("/api/v1/projects", {
    data: { initial_message: "Проект для материалов", client_message_id: crypto.randomUUID() }
  });
  const { project } = (await response.json()) as { project: { id: string } };
  await page.goto(`/?project=${project.id}`);
  await expect(page.getByLabel("Сообщение менеджеру")).toBeEnabled();
  await page.getByLabel("Сообщение менеджеру").fill("Материалы проекта");
  await page.getByLabel("Текстовые файлы и код").setInputFiles(draftFiles);
  await expect(page.getByRole("list", { name: "Прикреплённые файлы" })).toContainText("draft.ts");
  await page.reload();
  await expect(page.getByLabel("Сообщение менеджеру")).toHaveValue("Материалы проекта");
  await expect(page.getByRole("list", { name: "Прикреплённые файлы" })).toContainText("draft.ts");
  await page.locator(".sidebar").getByRole("button", { name: "Новый чат", exact: true }).click();
  await expect(page.getByLabel("Сообщение Kosmora")).toHaveValue("");
  await expect(page.getByRole("list", { name: "Прикреплённые файлы" })).toHaveCount(0);
});

test("moves a chat into a project and back without losing its link, history or attachment", async ({
  page,
  request
}) => {
  const projectResponse = await request.post("/api/v1/projects", {
    data: { initial_message: "Проект для переноса", client_message_id: crypto.randomUUID() }
  });
  expect(projectResponse.status()).toBe(201);
  const { project } = (await projectResponse.json()) as { project: { id: string; title: string } };
  const message = "Перенос чата с вложением";
  const attachment = { name: "transfer-note.txt", content: "Материалы останутся в чате." };
  const chatResponse = await request.post("/api/v1/chats", {
    data: {
      initial_message: message,
      client_message_id: crypto.randomUUID(),
      attachments: [attachment]
    }
  });
  expect(chatResponse.status()).toBe(201);
  const { chat, run_id } = (await chatResponse.json()) as {
    chat: { id: string; title: string };
    run_id: string;
  };
  const chatApi = `/api/v1/chats/${chat.id}`;
  expect((await request.post(`/api/v1/chat-runs/${run_id}/cancel`)).ok()).toBe(true);

  const link = `/?chat=${chat.id}`;
  await page.goto(link);
  await expect(page.locator(".message.user")).toContainText(message);
  const sidebar = page.locator(".sidebar");
  const menuTrigger = sidebar.getByLabel(`Действия с чатом «${chat.title}»`);
  const menu = page.getByRole("dialog", { name: `Меню чата «${chat.title}»` });
  await menuTrigger.click();
  await menu.getByRole("button", { name: "В проект / переместить" }).click();
  await menu.getByRole("combobox", { name: "Проект", exact: true }).selectOption(project.id);
  await expect(menu.getByText("Чат перенесён в проект.")).toBeVisible();

  await page.goto(link);
  await expect(page.locator(".message.user")).toContainText(message);
  await sidebar
    .getByRole("button")
    .filter({ has: page.locator(`[id="pin-project-${project.id}"]`) })
    .click();
  const projectFolder = sidebar.getByLabel(`Чаты проекта ${project.title}`);
  await projectFolder.getByRole("button", { name: chat.title, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`[?&]chat=${chat.id}(?:&|$)`));
  await expect(page.locator(".message.user")).toContainText(message);

  await menuTrigger.click();
  await menu.getByRole("button", { name: "Вернуть в общий список" }).click();
  await expect(menu.getByText("Чат возвращён в общий список.")).toBeVisible();
  await expect(projectFolder.getByRole("button", { name: chat.title, exact: true })).toHaveCount(0);
  await page.goto(link);
  await expect(page.locator(".message.user")).toContainText(message);
  const detail = await request.get(chatApi);
  expect(detail.ok()).toBe(true);
  expect(await detail.json()).toMatchObject({
    chat: { id: chat.id, project_id: null },
    messages: expect.arrayContaining([
      expect.objectContaining({ role: "user", attachments: [expect.objectContaining(attachment)] })
    ])
  });
});

test("recovers text with invalid saved materials and retains a draft on rejected submission", async ({
  page
}) => {
  await page.goto("/");
  await page.addInitScript(() => {
    if (sessionStorage.getItem("corrupt-draft-fixture")) return;
    sessionStorage.setItem("corrupt-draft-fixture", "done");
    localStorage.setItem("cosmora:composer-draft:new-chat", "Доступный текст");
    localStorage.setItem(
      "cosmora:composer-materials:new-chat",
      JSON.stringify({ version: 1, savedAt: Date.now(), files: [null] })
    );
  });
  await page.reload();
  await expect(page.getByLabel("Сообщение Kosmora")).toHaveValue("Доступный текст");
  await expect(page.locator(".composer").getByRole("alert")).toContainText(
    "Доступный текст сохранён"
  );
  await page.getByLabel("Текстовые файлы и код").setInputFiles(draftFiles);
  await expect(page.getByRole("list", { name: "Прикреплённые файлы" })).toContainText("draft.ts");
  await page.route("**/api/v1/chats", async (route) => {
    if (route.request().method() === "POST")
      await route.fulfill({ status: 503, body: "Unavailable" });
    else await route.continue();
  });
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page.getByLabel("Сообщение Kosmora")).toBeEnabled();
  await page.reload();
  await expect(page.getByLabel("Сообщение Kosmora")).toHaveValue("Доступный текст");
  await expect(page.getByRole("list", { name: "Прикреплённые файлы" })).toContainText("draft.ts");
});

test("prepares a phone-sized JPEG, restores thumbnail and rejects unsafe dimensions", async ({
  page
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const data = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 4032;
    canvas.height = 3024;
    const ctx = canvas.getContext("2d")!;
    const pixels = ctx.createImageData(canvas.width, canvas.height);
    let seed = 123;
    for (let i = 0; i < pixels.data.length; i += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      pixels.data[i] = seed & 255;
      pixels.data[i + 1] = (seed >>> 8) & 255;
      pixels.data[i + 2] = (seed >>> 16) & 255;
      pixels.data[i + 3] = 255;
    }
    ctx.putImageData(pixels, 0, 0);
    return canvas.toDataURL("image/jpeg", 0.95).split(",")[1]!;
  });
  expect(Buffer.from(data, "base64").length).toBeGreaterThan(1_000_000);
  await page.getByLabel("Текстовые файлы и код").setInputFiles({
    name: "phone.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from(data, "base64")
  });
  const image = page.locator(".attachment-thumbnail");
  await expect(image).toBeVisible();
  const prepared = await image.evaluate((img: HTMLImageElement) => ({
    width: img.naturalWidth,
    height: img.naturalHeight,
    bytes: atob(img.src.split(",")[1]!).length
  }));
  expect(prepared.bytes).toBeLessThanOrEqual(1_000_000);
  expect(prepared.width * prepared.height).toBeLessThanOrEqual(8_000_000);
  expect(prepared.width / prepared.height).toBeCloseTo(4 / 3, 2);
  await page.screenshot({ path: test.info().outputPath("phone-composer.png"), fullPage: true });
  await page.reload();
  await expect(page.locator(".attachment-thumbnail")).toBeVisible();
  const unsafe = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(unsafe);
  unsafe.write("IHDR", 12);
  unsafe.writeUInt32BE(12001, 16);
  unsafe.writeUInt32BE(1, 20);
  await page
    .getByLabel("Текстовые файлы и код")
    .setInputFiles({ name: "huge.png", mimeType: "image/png", buffer: unsafe });
  await expect(page.locator(".composer").getByRole("alert")).toContainText("48 миллионов");
  await expect(page.getByRole("list", { name: "Прикреплённые файлы" })).toContainText("phone.jpg");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("keeps attachment controls keyboard reachable with clear names and thumbnail text", async ({
  page
}) => {
  await page.goto("/");
  const clip = page.getByRole("button", { name: "Добавить в чат" });
  await expect(clip).toBeEnabled();
  await clip.focus();
  await expect(clip).toBeFocused();
  await expect(clip).toHaveAttribute("title", "Файлы и навыки");
  await clip.press("Enter");
  const picker = page.getByRole("group", { name: "Файлы и навыки", exact: true });
  await expect(picker.getByRole("button", { name: "Прикрепить фото" })).toBeVisible();
  await expect(picker.getByRole("group", { name: "Навыки", exact: true })).toBeVisible();
  await page.keyboard.press("Tab");
  const attach = picker.getByRole("button", { name: "Прикрепить файл" });
  await expect(attach).toBeFocused();
  await attach.press("Escape");
  await expect(clip).toBeFocused();
  await page.getByLabel("Текстовые файлы и код").setInputFiles({
    name: "accessible.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("keyboard")
  });
  const remove = page.getByRole("button", { name: "Удалить accessible.txt" });
  await expect(remove).toHaveAttribute("title", "Удалить accessible.txt");
  await remove.focus();
  await expect(remove).toBeFocused();
  await remove.press("Enter");
  await expect(page.getByRole("list", { name: "Прикреплённые файлы" })).toHaveCount(0);
});

test("announces rejected attachment type and keeps the draft editor usable", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Сообщение Kosmora").fill("Оставь этот текст");
  await page.getByLabel("Текстовые файлы и код").setInputFiles({
    name: "unsupported.exe",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("binary")
  });
  await expect(page.locator(".composer").getByRole("alert")).toContainText("Поддерживаются");
  await expect(page.getByLabel("Сообщение Kosmora")).toHaveValue("Оставь этот текст");
  await expect(page.getByRole("button", { name: "Добавить в чат" })).toBeEnabled();
});

test("restored attachment drafts expose the image name to assistive technology", async ({
  page
}) => {
  await page.goto("/");
  await expect(page.getByLabel("Текстовые файлы и код")).toBeEnabled();
  const data = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 8;
    canvas.height = 8;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#2463eb";
    context.fillRect(0, 0, 8, 8);
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  await page.getByLabel("Текстовые файлы и код").setInputFiles({
    name: "accessible.png",
    mimeType: "image/png",
    buffer: Buffer.from(data, "base64")
  });
  await expect(page.locator(".attachment-thumbnail")).toHaveAttribute(
    "alt",
    "accessible.png миниатюра"
  );
  await page.reload();
  await expect(page.locator(".attachment-thumbnail")).toHaveAttribute(
    "alt",
    "accessible.png миниатюра"
  );
  await expect(page.getByRole("button", { name: "Удалить accessible.png" })).toBeEnabled();
});

for (const kind of ["personal", "project"] as const)
  test(`retries an accepted ${kind} chat message with its original attachment after a lost response`, async ({
    page,
    request
  }) => {
    const projectId = kind === "project" ? crypto.randomUUID() : null;
    if (projectId) {
      const response = await request.post("/api/v1/projects/empty", {
        data: { title: "Проверка повтора", client_project_id: projectId }
      });
      expect(response.status()).toBe(201);
    }
    const posts: unknown[] = [];
    const statuses: number[] = [];
    const accepted: GeneralChatMessageAcceptedResponse[] = [];
    await page.route("**/send-receipts/*", (route) => route.abort("connectionreset"));
    await page.route("**/chat-send-receipts/*", (route) => route.abort("connectionreset"));
    await page.route(
      projectId ? `**/api/v1/projects/${projectId}/messages` : "**/api/v1/chats",
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts.push(route.request().postDataJSON());
        const response = await route.fetch();
        statuses.push(response.status());
        if (!projectId)
          accepted.push((await response.json()) as GeneralChatMessageAcceptedResponse);
        if (posts.length === 1) await route.abort("connectionreset");
        else await route.fulfill({ response });
      }
    );
    await page.goto(projectId ? `/?project=${projectId}` : "/");
    const text = "Надёжность: восстановление потока";
    const editor = page.getByLabel(projectId ? "Сообщение менеджеру" : "Сообщение Kosmora");
    const send = page.getByRole("button", { name: "Отправить", exact: true });
    await editor.fill(text);
    await page.getByLabel("Текстовые файлы и код").setInputFiles({
      name: "retry.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Сохранённое вложение")
    });
    await send.click();
    await expect(page.locator(".composer").getByText(/результат запроса неизвестен/)).toBeVisible();
    await expect(editor).toHaveValue(text);
    await expect(page.getByRole("list", { name: "Прикреплённые файлы" })).toContainText(
      "retry.txt"
    );
    if (!projectId) {
      await page.reload();
      await expect(editor).toHaveValue(text);
      await expect(page.getByRole("list", { name: "Прикреплённые файлы" })).toContainText(
        "retry.txt"
      );
    }
    await send.click();
    await expect(page.getByRole("status")).toHaveText(/Ответ получен/);
    expect(statuses).toEqual([projectId ? 202 : 201, 200]);
    expect(posts[1]).toEqual(posts[0]);
    expect(posts[0]).toMatchObject({
      attachments: [{ name: "retry.txt", content: "Сохранённое вложение" }]
    });
    if (!projectId) {
      expect(accepted).toHaveLength(2);
      expect(accepted[1]?.run_id).toBe(accepted[0]?.run_id);
      expect(accepted[1]?.user_message.id).toBe(accepted[0]?.user_message.id);
      expect(accepted[1]?.user_message.attachments).toEqual([
        { name: "retry.txt", content: "Сохранённое вложение" }
      ]);
    }
    await expect(page.locator(".message.user")).toHaveCount(1);
    await expect(page.locator(".message.assistant")).toHaveCount(1);
    expect(
      await page.evaluate(() => sessionStorage.getItem("cosmora:pending-chat-sends:v2"))
    ).toBeNull();
  });

test("two uncertain sends remain independently retryable after navigation and reload", async ({
  page,
  request
}) => {
  await page.route("**/chat-send-receipts/*", (route) => route.abort("connectionreset"));
  const createChat = async (initialMessage: string, content: string) => {
    const response = await request.post("/api/v1/chats", {
      data: { initial_message: initialMessage, client_message_id: crypto.randomUUID() }
    });
    expect(response.status()).toBe(201);
    const { chat } = (await response.json()) as { chat: { id: string } };
    const posts: unknown[] = [];
    const statuses: number[] = [];
    await page.route("**/api/v1/chats/" + chat.id + "/messages", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts.push(route.request().postDataJSON());
      const accepted = await route.fetch();
      statuses.push(accepted.status());
      if (posts.length === 1) await route.abort("connectionreset");
      else await route.fulfill({ response: accepted });
    });
    return { id: chat.id, content, posts, statuses };
  };
  const first = await createChat("История проверки повтора", "Первое сообщение без подтверждения");
  const second = await createChat("Другой чат для проверки", "Второе сообщение без подтверждения");
  const editor = page.getByLabel("Сообщение Kosmora");
  const send = page.getByRole("button", { name: "Отправить", exact: true });
  const markers = () =>
    page.evaluate(() => sessionStorage.getItem("cosmora:pending-chat-sends:v2"));
  const selectChat = async (id: string) => {
    await page
      .locator(".sidebar button.chat-item")
      .filter({ has: page.locator("#pin-chat-" + id) })
      .click();
    await expect(page).toHaveURL(new RegExp("[?&]chat=" + id));
  };
  const sendWithoutAcknowledgement = async (content: string) => {
    await expect(editor).toHaveValue("");
    await editor.fill(content);
    await send.click();
    await expect(page.locator(".composer").getByText(/результат запроса неизвестен/)).toBeVisible();
  };

  await page.goto("/?chat=" + first.id);
  await sendWithoutAcknowledgement(first.content);
  await selectChat(second.id);
  await sendWithoutAcknowledgement(second.content);
  await page.locator(".sidebar").getByRole("button", { name: "Новый чат", exact: true }).click();
  await expect(page).not.toHaveURL(/chat=/);
  const saved = (await markers()) ?? "[]";
  expect(JSON.parse(saved)).toHaveLength(2);
  for (const chat of [first, second]) {
    expect(saved).not.toContain(chat.id);
    expect(saved).not.toContain(chat.content);
  }

  await page.reload();
  for (const chat of [first, second]) {
    await selectChat(chat.id);
    await expect(editor).toHaveValue(chat.content);
    await expect(page.locator(".message.user").filter({ hasText: chat.content })).toHaveCount(1);
    await send.click();
    await expect.poll(() => chat.statuses).toEqual([202, 200]);
    expect(chat.posts[1]).toEqual(chat.posts[0]);
    await expect(editor).toHaveValue("");
    await expect(page.locator(".message.user").filter({ hasText: chat.content })).toHaveCount(1);
  }
  expect(await markers()).toBeNull();
});

test("a later send in the same chat cannot erase the retry of an accepted message", async ({
  page,
  request
}) => {
  const created = await request.post("/api/v1/chats", {
    data: { initial_message: "Чат для проверки", client_message_id: crypto.randomUUID() }
  });
  expect(created.status()).toBe(201);
  const { chat } = (await created.json()) as { chat: { id: string } };
  const first = "Первое сообщение без подтверждения";
  const second = "Другой запрос в том же чате";
  const posts: unknown[] = [];
  const statuses: number[] = [];
  let acceptedStream = "";
  await page.route("**/chat-send-receipts/*", (route) => route.abort("connectionreset"));
  await page.route(`**/api/v1/chats/${chat.id}/messages`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts.push(route.request().postDataJSON());
    const accepted = await route.fetch();
    statuses.push(accepted.status());
    if (posts.length === 1) {
      acceptedStream = ((await accepted.json()) as { stream_url: string }).stream_url;
      await route.abort("connectionreset");
    } else await route.fulfill({ response: accepted });
  });

  await page.goto(`/?chat=${chat.id}`);
  const editor = page.getByLabel("Сообщение Kosmora");
  const send = page.getByRole("button", { name: "Отправить", exact: true });
  await editor.fill(first);
  await send.click();
  await expect(page.locator(".composer").getByText(/результат запроса неизвестен/)).toBeVisible();
  expect(acceptedStream).toBeTruthy();
  const stream = await request.get(acceptedStream);
  expect(await stream.text()).toContain("event: run.completed");
  await editor.fill(second);
  await send.click();
  await expect(page.getByRole("status")).toHaveText(/Ответ получен/);

  await page.reload();
  await expect(page.locator(".message.user").filter({ hasText: first })).toHaveCount(1);
  await editor.fill(first);
  await send.click();
  await expect.poll(() => statuses).toEqual([202, 202, 200]);
  expect(posts[2]).toEqual(posts[0]);
  await expect(editor).toHaveValue("");
  for (const content of [first, second])
    await expect(page.locator(".message.user").filter({ hasText: content })).toHaveCount(1);
});

test("composer actions belong to their own chat and stay out of another chat request", async ({
  page,
  request
}) => {
  const createChat = async (initialMessage: string) => {
    const response = await request.post("/api/v1/chats", {
      data: { initial_message: initialMessage, client_message_id: crypto.randomUUID() }
    });
    expect(response.status()).toBe(201);
    return ((await response.json()) as { chat: { id: string } }).chat.id;
  };
  const first = await createChat("Черновик с поиском");
  const second = await createChat("Обычный черновик");
  const selectChat = async (id: string) => {
    await page
      .locator(".sidebar button.chat-item")
      .filter({ has: page.locator("#pin-chat-" + id) })
      .click();
    await expect(page).toHaveURL(new RegExp("[?&]chat=" + id));
  };

  await page.goto("/?chat=" + first);
  const editor = page.getByLabel("Сообщение Kosmora");
  const enableDeepSearch = async () => {
    await page.getByRole("button", { name: "Добавить в чат" }).click();
    await page.getByRole("button", { name: "Deep Search", exact: true }).click();
  };
  const defaultAction = page.getByRole("button", { name: "Действие с текстом", exact: true });
  const explain = page.getByRole("button", { name: "Объяснить тему", exact: true });
  await editor.fill("Первый черновик");
  await enableDeepSearch();
  await defaultAction.click();
  await page.getByRole("menuitem", { name: "Объяснить тему", exact: true }).click();
  await expect(explain).toBeVisible();

  await selectChat(second);
  await expect(editor).toBeVisible();
  await expect(defaultAction).toBeVisible();
  await editor.fill("Обычное сообщение");
  const sent = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/v1/chats/" + second + "/messages"
  );
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  const payload = (await sent).postDataJSON() as Record<string, unknown>;
  expect(payload).toHaveProperty("content", "Обычное сообщение");
  expect(payload).not.toHaveProperty("web_search");
  expect(payload).not.toHaveProperty("text_action");
  await expect(editor).toHaveValue("");

  await selectChat(first);
  await expect(editor).toHaveValue("Первый черновик");
  await expect(editor).toBeVisible();
  await expect(explain).toBeVisible();
  await page.locator(".sidebar").getByRole("button", { name: "Новый чат", exact: true }).click();
  await expect(editor).toBeVisible();
  await expect(defaultAction).toBeVisible();
});

test("reload and lost network recover the same run without duplicate POSTs or messages", async ({
  page,
  context,
  request
}) => {
  let posts = 0;
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      /\/api\/v1\/chats(?:\/[^/]+\/messages)?$/.test(request.url())
    )
      posts++;
  });
  await page.goto("/");
  await page.getByLabel("Сообщение Kosmora").fill("Надёжность: восстановление потока");
  const post = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === "/api/v1/chats"
  );
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  const accepted = (await (await post).json()) as GeneralChatMessageAcceptedResponse;
  await expect(page.locator(".message.assistant")).toContainText("Начало ответа.");
  const url = page.url();
  const chatPath = "/api/v1/chats/" + accepted.chat.id;
  const before = (await (await request.get(chatPath)).json()) as GeneralChatDetailResponse;
  const assistantId = before.messages.find((message) => message.role === "assistant")?.id;
  expect(assistantId).toBeTruthy();
  const otherTab = await context.newPage();
  await otherTab.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  await otherTab.goto(url);
  await expect(otherTab.locator("#chat-message-" + accepted.user_message.id)).toBeVisible();
  await expect(otherTab.locator("#chat-message-" + assistantId)).toContainText("Начало ответа.");
  await otherTab.bringToFront();
  await page.bringToFront();
  await page.reload();
  await expect(page.locator(".message.assistant")).toContainText("Начало ответа.");
  await context.setOffline(true);
  await page.waitForTimeout(1100);
  await context.setOffline(false);
  await expect(page.getByRole("status")).toHaveText(/Ответ получен/);
  expect(page.url()).toBe(url);
  expect(posts).toBe(1);
  const recovered = (await (await request.get(chatPath)).json()) as GeneralChatDetailResponse;
  expect(recovered.messages.map((message) => [message.id, message.run_id])).toEqual([
    [accepted.user_message.id, accepted.run_id],
    [assistantId, accepted.run_id]
  ]);
  await expect(page.locator(".message.user")).toHaveCount(1);
  await expect(page.locator(".message.assistant")).toHaveCount(1);
  await expect(page.locator(".message.assistant")).toContainText("Часть 10.");
  expect(
    (await page.locator(".message.assistant").innerText()).match(/Начало ответа\./g)
  ).toHaveLength(1);
  await expect(otherTab.getByRole("status")).toHaveText(/Ответ получен/);
  await expect(otherTab.locator(".message.user")).toHaveCount(1);
  await expect(otherTab.locator(".message.assistant")).toHaveCount(1);
  await expect(otherTab.locator("#chat-message-" + assistantId)).toHaveText(
    await page.locator("#chat-message-" + assistantId).innerText(),
    { useInnerText: true }
  );
  await otherTab.close();
});

test("late history and stream cannot affect the newly selected chat", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Сообщение Kosmora").fill("Надёжность: восстановление потока");
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page.locator(".message.assistant")).toContainText("Начало ответа.");
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let intercepted!: () => void;
  const started = new Promise<void>((resolve) => {
    intercepted = resolve;
  });
  await page.route("**/api/v1/chats/*", async (route) => {
    if (route.request().method() !== "GET" || /\/messages$/.test(route.request().url())) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    intercepted();
    await held;
    await route.fulfill({ response });
  });
  await started;
  await page.locator(".sidebar").getByRole("button", { name: "Новый чат", exact: true }).click();
  await page.getByLabel("Сообщение Kosmora").fill("Новый черновик");
  release();
  await page.waitForTimeout(1100);
  await expect(page.getByLabel("Сообщение Kosmora")).toHaveValue("Новый черновик");
  await expect(page.locator(".message")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Отправить", exact: true })).toBeEnabled();
});

test("long Markdown retains the complete answer in copy and chat export", async ({
  page,
  context
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await page.getByLabel("Сообщение Kosmora").fill("Надёжность: длинный Markdown");
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(/Ответ получен/);
  const reply = page.locator(".message.assistant");
  await expect(reply.getByRole("heading", { name: "Большой результат" })).toBeVisible();
  await reply.getByRole("button", { name: "Копировать код", exact: true }).click();
  expect((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n")).toBe(
    "export const value = 42;\n".repeat(800)
  );
  await reply.getByRole("button", { name: "Копировать ответ", exact: true }).click();
  const copied = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n");
  expect(copied.length).toBeGreaterThan(35000);
  expect(copied).toContain("| Код | Готов |");
  await expect(reply.getByRole("button", { name: "Скачать ответ", exact: true })).toHaveCount(0);
  await page.getByLabel("Настройки чата", { exact: true }).click();
  const downloaded = page.waitForEvent("download");
  await page.getByLabel("Формат файла", { exact: true }).selectOption("markdown");
  await page.getByRole("button", { name: "Скачать переписку", exact: true }).click();
  const download = await downloaded;
  expect(download.suggestedFilename()).toMatch(/\.md$/);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    if (!Buffer.isBuffer(chunk)) throw new Error("Expected binary download");
    chunks.push(chunk);
  }
  expect(Buffer.concat(chunks).toString("utf8").replace(/\r\n/g, "\n")).toContain(copied);
});

test("ordinary-chat cancellation after reload restores a request without sending it", async ({
  page
}) => {
  await page.goto("/");
  await page.getByLabel("Сообщение Kosmora").fill("Останови этот тестовый запуск");
  await page.getByLabel("Текстовые файлы и код").setInputFiles(draftFiles);
  await expect(page.getByRole("list", { name: "Прикреплённые файлы" })).toContainText("draft.ts");
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page.locator(".message.assistant")).toContainText(
    "Тестовый запуск ожидает остановки."
  );
  await page.reload();
  await expect(page.getByRole("button", { name: "Остановить", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Остановить", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(/Остановлен/);
  let posts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST") posts++;
  });
  await page.getByRole("button", { name: "Вернуть запрос в редактор" }).click();
  await expect(page.getByLabel("Сообщение Kosmora")).toHaveValue("Останови этот тестовый запуск");
  await expect(page.getByRole("list", { name: "Прикреплённые файлы" })).toContainText("draft.ts");
  expect(posts).toBe(0);
});

test("a pre-completion history snapshot cannot reopen a completed run", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Сообщение Kosmora").fill("Надёжность: восстановление потока");
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page.locator(".message.assistant")).toContainText("Начало ответа.");
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let intercepted!: () => void;
  const started = new Promise<void>((resolve) => {
    intercepted = resolve;
  });
  let first = true;
  await page.route("**/api/v1/chats/*", async (route) => {
    if (route.request().method() !== "GET" || !first) {
      await route.continue();
      return;
    }
    first = false;
    const response = await route.fetch();
    intercepted();
    await held;
    await route.fulfill({ response });
  });
  await started;
  await expect(page.getByRole("status")).toHaveText(/Ответ получен/);
  release();
  await page.waitForTimeout(1100);
  await expect(page.getByRole("status")).toHaveText(/Ответ получен/);
  await expect(page.getByRole("button", { name: "Остановить", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Сообщение Kosmora")).toBeEnabled();
  await expect(page.locator(".message.assistant")).toHaveCount(1);
});

test("a lost acknowledgement reload restores the exact text action before retrying one request", async ({
  page,
  request
}) => {
  const created = await request.post("/api/v1/chats", {
    data: {
      initial_message: "История для восстановления действия",
      client_message_id: crypto.randomUUID()
    }
  });
  expect(created.status()).toBe(201);
  const { chat } = (await created.json()) as { chat: { id: string } };
  const posts: Array<Record<string, unknown>> = [];
  const statuses: number[] = [];
  await page.route("**/chat-send-receipts/*", (route) => route.abort("connectionreset"));
  await page.route(`**/api/v1/chats/${chat.id}/messages`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts.push(route.request().postDataJSON() as Record<string, unknown>);
    const response = await route.fetch();
    statuses.push(response.status());
    if (posts.length === 1) await route.abort("connectionreset");
    else await route.fulfill({ response });
  });
  await page.goto(`/?chat=${chat.id}`);
  const editor = page.getByLabel("Сообщение Kosmora");
  const send = page.getByRole("button", { name: "Отправить", exact: true });
  await editor.fill("Объясни тестовый пример 00123");
  await page.getByRole("button", { name: "Действие с текстом", exact: true }).click();
  await page.getByRole("menuitem", { name: "Объяснить тему", exact: true }).click();
  await send.click();
  await expect(page.locator(".composer").getByText(/результат запроса неизвестен/)).toBeVisible();
  expect(posts[0]).toMatchObject({ text_action: { kind: "explain" } });
  await page.reload();
  await expect(editor).toHaveValue("Объясни тестовый пример 00123");
  await expect(page.getByRole("button", { name: "Объяснить тему", exact: true })).toBeVisible();
  expect(posts).toHaveLength(1);
  await send.click();
  await expect.poll(() => statuses).toEqual([202, 200]);
  expect(posts[1]).toEqual(posts[0]);
  await expect(editor).toHaveValue("");
  await expect(
    page.locator(".message.user").filter({ hasText: "Объясни тестовый пример 00123" })
  ).toHaveCount(1);
});

test("a spoken request survives reload before the server acknowledgement", async ({ page }) => {
  const transcript = "Проверка сохранения голосовой фразы";
  await page.addInitScript((text) => {
    class FixtureSpeechRecognition {
      onresult?: (event: { results: { transcript: string }[][] }) => void;
      start() {
        queueMicrotask(() => this.onresult?.({ results: [[{ transcript: text }]] }));
      }
      stop() {}
      abort() {}
    }
    Object.defineProperty(window, "SpeechRecognition", { value: FixtureSpeechRecognition });
  }, transcript);
  const posts: unknown[] = [];
  const statuses: number[] = [];
  let releaseFirst!: () => void;
  const firstResponse = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  await page.route("**/api/v1/chats", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts.push(route.request().postDataJSON());
    const response = await route.fetch();
    statuses.push(response.status());
    if (posts.length === 1) {
      await firstResponse;
      // The reload tears down the held request. Tolerate only that specific
      // Playwright teardown; any other failure of abort() must fail the test.
      await settleRouteAction(route.abort("connectionreset"), () => page.isClosed());
    } else await route.fulfill({ response });
  });
  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Открыть голосового помощника", exact: true }).click();
    await page.getByRole("button", { name: "Говорить", exact: true }).click();
    await expect.poll(() => statuses).toEqual([201]);
    await page.reload();
  } finally {
    releaseFirst();
  }
  const editor = page.getByLabel("Сообщение Kosmora", { exact: true });
  await expect(editor).toHaveValue(transcript);
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(/Ответ получен/);
  expect(statuses).toEqual([201, 200]);
  expect(posts[1]).toEqual(posts[0]);
  await expect(page.locator(".message.user").filter({ hasText: transcript })).toHaveCount(1);
  await expect(editor).toHaveValue("");
});

test("reconciles an accepted new chat after losing the POST response without resending", async ({
  page
}) => {
  let sends = 0;
  await page.route("**/api/v1/chats", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    sends++;
    const accepted = await route.fetch();
    expect(accepted.status()).toBe(201);
    await route.abort("connectionreset");
  });
  await page.goto("/");
  const editor = page.getByLabel("Сообщение Kosmora");
  await editor.fill("Восстанови подтверждение без повтора запроса");
  const receipt = page.waitForResponse((r) => r.url().includes("/api/v1/chat-send-receipts/"));
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  expect((await receipt).status()).toBe(200);
  await expect(page.getByRole("status")).toHaveText(/Ответ получен/);
  await expect(editor).toHaveValue("");
  await expect(page.locator(".message.user")).toHaveCount(1);
  await expect(page.locator(".message.assistant")).toHaveCount(1);
  expect(sends).toBe(1);
});

test("never restores or persists a confidential chat draft in browser storage", async ({
  page,
  request
}) => {
  const created = await request.post("/api/v1/chats", {
    data: { initial_message: "Конфиденциальный чат", client_message_id: crypto.randomUUID() }
  });
  expect(created.status()).toBe(201);
  const result = (await created.json()) as { chat: { id: string }; stream_url: string };
  await request.get(result.stream_url);
  expect(
    (
      await request.patch("/api/v1/chats/" + result.chat.id, { data: { confidential: true } })
    ).status()
  ).toBe(200);
  const key = "cosmora:composer-draft:chat:" + result.chat.id;
  await page.addInitScript(
    (draftKey) => localStorage.setItem(draftKey, "Old unprotected text"),
    key
  );
  await page.goto("/?chat=" + result.chat.id);
  const editor = page.getByLabel("Сообщение Kosmora");
  await expect(editor).toBeEnabled();
  await expect(editor).toHaveValue("");
  await editor.fill("Text available only within the current tab");
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await expect
    .poll(() => page.evaluate((draftKey) => localStorage.getItem(draftKey), key))
    .toBeNull();
  await expect(editor).toHaveValue("Text available only within the current tab");
});

test("attaches a second draft during a running chat without changing the active request", async ({
  page
}) => {
  await page.goto("/");
  const input = page.getByLabel("Сообщение Kosmora");
  await input.fill("Останови этот тестовый запуск");
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page.locator(".message.assistant")).toContainText(
    "Тестовый запуск ожидает остановки."
  );
  const stop = page.getByRole("button", { name: "Остановить", exact: true });
  await expect(stop).toBeEnabled();
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/chats(?:\/[^/]+\/messages)?$/.test(r.url()))
      writes.push(r.url());
  });
  await input.fill("Второй черновик");
  await page.getByRole("button", { name: "Добавить в чат" }).click();
  const [dialog] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Прикрепить файл", exact: true }).click()
  ]);
  await dialog.setFiles(draftFiles);
  const files = page.getByRole("list", { name: "Прикреплённые файлы" });
  await expect(files).toContainText("draft.ts");
  await stop.click();
  await expect(page.getByRole("status")).toHaveText(/Остановлен/);
  await expect(input).toHaveValue("Второй черновик");
  await expect(files).toContainText("draft.ts");
  await page.reload();
  await expect(input).toHaveValue("Второй черновик");
  await expect(files).toContainText("draft.ts");
  expect(writes).toEqual([]);
});
