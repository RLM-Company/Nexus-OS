import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import type {
  CanvasArtifact,
  CanvasRevision,
  GeneralChatMessageAcceptedResponse
} from "@cosmora/contracts";

const name = "orbit-b7.md";
const first = "# Наблюдения\nВыбрать площадку";
const second = first + "\nСверить координаты — 55°";
const root = (project: string) => `/api/v1/projects/${project}/canvas`;
const button = (where: Page | Locator, label: string) =>
  where.getByRole("button", { name: label, exact: true });

async function createProject(request: APIRequestContext) {
  const project = randomUUID();
  const response = await request.post("/api/v1/projects/empty", {
    data: { title: "Наблюдения B7", client_project_id: project }
  });
  expect(response.status()).toBe(201);
  return project;
}

async function openChat(
  page: Page,
  request: APIRequestContext,
  project?: string,
  confidential = false
) {
  const response = await request.post("/api/v1/chats", {
    data: {
      initial_message: "Наблюдения " + randomUUID().slice(0, 6),
      client_message_id: randomUUID(),
      ...(project ? { project_id: project } : {})
    }
  });
  expect(response.status()).toBe(201);
  const { chat, stream_url } = (await response.json()) as GeneralChatMessageAcceptedResponse;
  expect(await (await request.get(stream_url)).text()).toContain("event: run.completed");
  if (confidential) {
    const updated = await request.patch("/api/v1/chats/" + chat.id, {
      data: { confidential: true }
    });
    expect(updated.status()).toBe(200);
  }
  await page.goto("/?chat=" + chat.id);
  await expect(page.locator("#workspace-title")).toHaveText(chat.title);
  await expect(page.locator("#task")).toBeEnabled();
}

async function openTabs(page: Page) {
  await button(page, "Показать вкладки").click();
  const panel = page.getByRole("dialog", { name: "Вкладки чата" });
  await expect(panel).toBeVisible();
  return panel;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
});

for (const width of [1440, 390]) {
  test(
    "B7 reopens saved revisions in a different project chat and protects concurrent edits at " +
      width,
    async ({ page, request }, info) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const project = await createProject(request);
      await openChat(page, request, project);
      const source = { name, mimeType: "text/plain", buffer: Buffer.from("# Черновик") };
      if (width === 1440) {
        await page.getByLabel("Текстовые файлы и код").setInputFiles(source);
        await expect(button(page, "Удалить " + name)).toBeVisible();
      }
      const panel = await openTabs(page);
      if (width === 1440) {
        await panel.getByRole("button", { name: /orbit-b7\.md Вложение/ }).click();
      } else {
        await panel.getByLabel("Открыть локальный файл").setInputFiles(source);
      }
      const editor = panel.getByRole("textbox", { name: /^Редактор / });
      await expect(editor).toHaveValue("# Черновик");
      await editor.fill(first);
      const writing = (path: string, method: "POST" | "PUT") =>
        page.waitForResponse(
          (r) => new URL(r.url()).pathname === path && r.request().method() === method
        );
      const creating = writing(root(project), "POST");
      await button(panel, "Сохранить в проект").click();
      const created = await creating;
      expect(created.status()).toBe(201);
      const { artifact, revision } = (await created.json()) as {
        artifact: CanvasArtifact;
        revision: CanvasRevision;
      };
      expect(artifact).toMatchObject({ project_id: project, version: 1 });
      expect(revision.content).toBe(first);
      const path = root(project) + "/" + artifact.id;
      const save = button(panel, "Сохранить версию");
      await expect(save).toBeVisible();
      await editor.fill(second);
      const saving = writing(path, "PUT");
      await save.click();
      const saved = await saving;
      expect(saved.status()).toBe(200);
      expect(saved.request().postDataJSON()).toMatchObject({ baseVersion: 1, content: second });
      expect(await saved.json()).toMatchObject({
        artifact: { version: 2 },
        revision: { content: second }
      });
      expect(await (await request.get(path + "/revisions/1")).json()).toMatchObject({
        content: first
      });

      await openChat(page, request, project);
      await openTabs(page);
      await expect(editor).toHaveCount(0);
      await button(panel, "Документы проекта").click();
      await panel.getByRole("button", { name: /orbit-b7/ }).click();
      await expect(editor).toHaveValue(second);
      await expect(panel).toContainText(/(?:v|версия\s*)2\b/i);
      await expect(save).toBeVisible();
      await page.screenshot({
        path: info.outputPath("reopened-" + width + ".png"),
        animations: "disabled"
      });

      const mine = second + "\nМоя запись";
      const theirs = second + "\nПравка коллеги";
      await editor.fill(mine);
      const other = await request.put(path, {
        data: { title: artifact.title, format: artifact.format, content: theirs, baseVersion: 2 }
      });
      expect(other.status()).toBe(200);
      const stale = writing(path, "PUT");
      await save.click();
      const conflict = await stale;
      expect(conflict.request().postDataJSON()).toMatchObject({ baseVersion: 2, content: mine });
      expect(conflict.status()).toBe(409);
      await expect(panel).toContainText(/версия изменилась/i);
      await expect(editor).toHaveValue(mine);
      expect(await (await request.get(path)).json()).toMatchObject({
        artifact: { version: 3 },
        revision: { content: theirs }
      });
      await button(panel, "Сравнить с проектом").click();
      await expect(panel.locator("pre")).toHaveText(theirs);
      await expect(editor).toHaveValue(mine);
      expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.screenshot({
        path: info.outputPath("conflict-" + width + ".png"),
        animations: "disabled"
      });
      page.once("dialog", (dialog) => void dialog.dismiss());
      await button(panel, "Загрузить версию проекта").click();
      await expect(editor).toHaveValue(mine);
      page.once("dialog", (dialog) => void dialog.accept());
      await button(panel, "Загрузить версию проекта").click();
      await expect(editor).toHaveValue(theirs);
      await expect(save).toBeDisabled();
    }
  );
}

test("B7 keeps documents scoped to the current project and out of confidential and unlinked chats", async ({
  page,
  request
}) => {
  const project = await createProject(request);
  const other = await createProject(request);
  const created = await request.post(root(project), {
    data: { title: name, format: "markdown", content: second }
  });
  expect(created.status()).toBe(201);
  const { artifact } = (await created.json()) as { artifact: CanvasArtifact };
  const foreign = await request.get(root(project) + "/" + artifact.id, {
    headers: { "x-kosmora-e2e-chat-owner": "b" }
  });
  expect(foreign.status()).toBe(404);
  expect((await request.get(root(other) + "/" + artifact.id)).status()).toBe(404);
  const sibling = await request.post(root(other), {
    data: { title: name, format: "markdown", content: "Другой проект" }
  });
  expect(sibling.status()).toBe(201);
  await openChat(page, request, other);
  const panel = await openTabs(page);
  await button(panel, "Документы проекта").click();
  await panel.getByRole("button", { name: /orbit-b7/ }).click();
  await expect(panel.getByRole("textbox", { name: /^Редактор / })).toHaveValue("Другой проект");
  for (const id of [project, undefined]) {
    await openChat(page, request, id, Boolean(id));
    await openTabs(page);
    await expect(button(panel, "Документы проекта")).toHaveCount(0);
    await expect(panel.getByRole("button", { name: /orbit-b7/ })).toHaveCount(0);
    await button(panel, "Новая заметка").click();
    await expect(panel.getByRole("textbox", { name: /^Редактор / })).toHaveValue("");
    await expect(button(panel, "Сохранить в проект")).toHaveCount(0);
  }
});

test("B7 reconciles a committed document before the first message without repeating a write", async ({
  page,
  request
}) => {
  const project = randomUUID();
  const title = "Версии " + project.slice(0, 8);
  expect(
    (
      await request.post("/api/v1/projects/empty", { data: { title, client_project_id: project } })
    ).status()
  ).toBe(201);
  await page.goto("/");
  const list = page.locator("#sidebar-project-list");
  await list.getByRole("button", { name: new RegExp(title) }).click();
  await button(list, "+ Новый чат в проекте").click();
  await expect(page.getByLabel("Сообщение Kosmora")).toBeEnabled();
  const panel = await openTabs(page);
  await button(panel, "Новая заметка").click();
  const editor = panel.getByRole("textbox", { name: /^Редактор / });
  await editor.fill(first);
  const path = root(project);
  let posts = 0,
    reads = 0;
  await page.route("**" + path + "**", async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      posts++;
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      await route.abort("failed");
    } else if (req.method() === "GET" && new URL(req.url()).pathname.startsWith(path + "/")) {
      reads++;
      if (reads === 1) await route.fulfill({ status: 503, json: { error: { code: "OFFLINE" } } });
      else await route.continue();
    } else await route.continue();
  });
  await button(panel, "Сохранить в проект").click();
  await expect(panel.getByRole("status")).toContainText("Сохранение не подтверждено");
  await editor.fill(second);
  await button(panel, "Сверить сохранение").click();
  await expect(panel.getByRole("status")).toContainText("сохранена версия 1");
  await expect(editor).toHaveValue(second);
  expect(posts).toBe(1);
  expect(reads).toBe(2);
  await button(panel, "Сохранить версию").click();
  await expect(panel.getByRole("status")).toContainText("сохранена версия 2");
  const documents = (await (await request.get(path)).json()) as { items: CanvasArtifact[] };
  expect(documents.items).toHaveLength(1);
  expect(await (await request.get(path + "/" + documents.items[0]!.id)).json()).toMatchObject({
    revision: { version: 2, content: second }
  });
});
