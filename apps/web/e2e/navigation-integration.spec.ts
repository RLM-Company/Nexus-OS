import { expect, test, type Page } from "@playwright/test";
import { isWorkspaceWrite } from "./fixtures/navigation-writes";

// First-run profile onboarding has its own spec; its modal would intercept
// clicks here. Mark it done locally without changing product behaviour.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("kosmora:profile-onboarding.v1", "done");
    } catch {
      /* Storage may be unavailable; the tests still exercise the surface. */
    }
  });
});

const ids = ["ee120001-0001-4000-8000-000000000001", "ee120001-0001-4000-8000-000000000002"];
const projectId = "ee120001-0001-4000-8000-000000000003";
const at = "2026-10-12T10:00:00.000Z";
const chats = ids.map((id, index) => ({
  id,
  title: index ? "Старая беседа" : "Последняя беседа",
  created_at: at,
  updated_at: at,
  last_message_preview: "Заметка"
}));

async function fixture(page: Page, owner = "local-owner") {
  const writes: string[] = [];
  const pins = new Map<string, string[]>();
  let project = {
    id: projectId,
    title: "Проект задач",
    status: "ACTIVE",
    created_at: at,
    updated_at: at,
    last_message_preview: "План"
  };
  page.on("request", (request) => {
    if (isWorkspaceWrite(request))
      writes.push(request.method() + " " + new URL(request.url()).pathname);
  });
  const navigation = () => ({
    folders: [],
    assignments: [],
    chats: pins.get(owner) ?? [],
    projects: []
  });
  await page.route("**/api/v1/chat-navigation", (route) => route.fulfill({ json: navigation() }));
  await page.route("**/api/v1/chat-navigation/import-pins", (route) =>
    route.fulfill({ json: navigation() })
  );
  await page.route("**/api/v1/chat-navigation/pins/chats/*", (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-1)!;
    const current = pins.get(owner) ?? [];
    pins.set(
      owner,
      route.request().postDataJSON().pinned
        ? [...new Set([...current, id])]
        : current.filter((item) => item !== id)
    );
    return route.fulfill({ json: navigation() });
  });
  await page.route("**/api/v1/navigation-context", (route) =>
    route.fulfill({ json: { owner_id: owner } })
  );
  await page.route("**/api/v1/chats", (route) => route.fulfill({ json: { items: chats } }));
  await page.route("**/api/v1/projects", (route) => route.fulfill({ json: { items: [project] } }));
  await page.route(`**/api/v1/projects/${projectId}/integrations/services`, (route) =>
    route.fulfill({ json: { stopped: false, services: [] } })
  );
  await page.route("**/api/v1/chats/*", (route) => {
    const chat = chats.find((item) => new URL(route.request().url()).pathname.endsWith(item.id));
    return chat
      ? route.fulfill({
          json: {
            chat,
            messages: [
              {
                id: chat.id + "-1",
                chat_id: chat.id,
                role: "user",
                content_type: "text",
                content: "Сохранённое сообщение",
                status: "completed",
                run_id: null,
                error_code: null,
                created_at: at,
                updated_at: at
              }
            ]
          }
        })
      : route.continue();
  });
  await page.route(`**/api/v1/projects/${projectId}`, (route) => {
    if (route.request().method() === "PATCH") {
      project = {
        ...project,
        title: (route.request().postDataJSON() as { title: string }).title,
        updated_at: "2026-10-12T11:00:00.000Z"
      };
      return route.fulfill({ json: { project } });
    }
    return route.fulfill({ json: { project, chat_id: projectId, messages: [] } });
  });
  await page.goto(`/?chat=${ids[0]}`);
  await expect(page.locator(".topbar h1")).toHaveText(chats[0]!.title);
  return {
    writes,
    changeOwner: (next: string) => {
      owner = next;
    }
  };
}

test("OAuth consent returns to the originating tab once, then chat access and disconnect are explicit", async ({
  page
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  const state = "s".repeat(43),
    proof = "p".repeat(43),
    base = `**/api/v1/projects/${projectId}/integrations/accounts`;
  let connected = false,
    chat = false,
    finishes = 0,
    toggles = 0,
    disconnects = 0;
  await page.route(`**/api/v1/projects/${projectId}/integrations/services`, (route) =>
    route.fulfill({
      json: {
        stopped: false,
        services: [
          {
            id: "gmail",
            app: "Gmail",
            configured: connected,
            operations: [],
            account: {
              oauth_available: true,
              managed: true,
              state: connected ? "connected" : "disconnected",
              can_disconnect: connected,
              chat_enabled: chat
            }
          }
        ]
      }
    })
  );
  await page.route(base + "/gmail/connect", (route) =>
    route.fulfill({
      json: {
        authorization_url: `https://accounts.google.com/o/oauth2/v2/auth?state=${state}`,
        state,
        proof,
        expires_at: Date.now() + 600000
      }
    })
  );
  await page.route("https://accounts.google.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Synthetic consent fixture</h1>" })
  );
  await page.route(base + "/finish", (route) => {
    finishes++;
    expect(route.request().postDataJSON()).toEqual({ state, proof, code: "synthetic-code" });
    connected = true;
    return route.fulfill({ json: { state: "connected" } });
  });
  await page.route(base + "/gmail/chat", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    toggles++;
    if (toggles === 1)
      return route.fulfill({ status: 503, json: { error: { code: "SYNTHETIC_SAVE_FAILURE" } } });
    chat = (route.request().postDataJSON() as { enabled: boolean }).enabled;
    return route.fulfill({ json: { chat_enabled: chat } });
  });
  await page.route(base + "/gmail/disconnect", (route) => {
    disconnects++;
    connected = false;
    chat = false;
    return route.fulfill({ json: { state: "disconnected" } });
  });
  await page.goto("/?surface=apps&integration_view=services");
  const accounts = page.getByRole("region", { name: "Аккаунты сервисов", exact: true });
  await accounts.getByRole("button", { name: "Подключить Gmail", exact: true }).click();
  await expect(page).toHaveURL(/https:\/\/accounts.google.com\//);
  await page.goto(
    `/?surface=apps#integration_state=${state}&integration_project=${projectId}&integration_code=synthetic-code`
  );
  await expect(accounts).toContainText("Вход подтверждён");
  expect(finishes).toBe(1);
  await expect(
    accounts.getByRole("checkbox", { name: "Использовать Gmail в чате проекта" })
  ).not.toBeChecked();
  expect(await page.evaluate(() => location.hash)).toBe("");
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain(proof);
  await accounts.getByRole("checkbox", { name: "Использовать Gmail в чате проекта" }).click();
  await expect(accounts).toContainText("Не удалось подтвердить изменение доступа");
  await expect(
    accounts.getByRole("checkbox", { name: "Использовать Gmail в чате проекта" })
  ).not.toBeChecked();
  expect(toggles).toBe(1);
  await accounts.getByRole("checkbox", { name: "Использовать Gmail в чате проекта" }).check();
  await expect(
    accounts.getByRole("checkbox", { name: "Использовать Gmail в чате проекта" })
  ).toBeChecked();
  await expect(accounts).toContainText("Настройка доступа сохранена");
  expect(toggles).toBe(2);
  expect(await accounts.evaluate((node) => node.scrollWidth > node.clientWidth + 1)).toBe(false);
  await accounts.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "../../qa/integration-accounts-mobile.png" });
  await page.reload();
  await expect(accounts).toContainText("Вход подтверждён");
  await expect(
    accounts.getByRole("checkbox", { name: "Использовать Gmail в чате проекта" })
  ).toBeChecked();
  await accounts.getByRole("checkbox", { name: "Использовать Gmail в чате проекта" }).uncheck();
  await expect(accounts).toContainText("Настройка доступа сохранена");
  expect(toggles).toBe(3);
  await page.reload();
  await expect(
    accounts.getByRole("checkbox", { name: "Использовать Gmail в чате проекта" })
  ).not.toBeChecked();
  expect(finishes).toBe(1);
  await accounts.getByRole("button", { name: "Отключить Gmail в Kosmora", exact: true }).click();
  await expect(accounts).toContainText("Доступ Kosmora отключён");
  await expect(accounts.getByRole("checkbox")).toHaveCount(0);
  expect(disconnects).toBe(1);
});

test("OAuth callback without originating tab proof never exchanges its code", async ({ page }) => {
  await fixture(page);
  let finishes = 0;
  await page.route(`**/api/v1/projects/${projectId}/integrations/services`, (route) =>
    route.fulfill({ json: { stopped: false, services: [] } })
  );
  await page.route(`**/api/v1/projects/${projectId}/integrations/accounts/finish`, (route) => {
    finishes++;
    return route.fulfill({ json: { state: "connected" } });
  });
  await page.goto(
    `/?surface=apps#integration_state=${"s".repeat(43)}&integration_project=${projectId}&integration_code=synthetic-code`
  );
  await expect(page.getByRole("region", { name: "Аккаунты сервисов", exact: true })).toContainText(
    "Не найдена вкладка"
  );
  expect(finishes).toBe(0);
  expect(await page.evaluate(() => location.hash)).toBe("");
});

test("integrations show the discovered MCP tool catalog and journal operation", async ({
  page
}) => {
  await fixture(page);
  const operation = "ef130001-0001-4000-8000-000000000001";
  await page.route(`**/api/v1/projects/${projectId}/integrations/mcp`, (route) =>
    route.fulfill({ json: { configured: true, stopped: false } })
  );
  await page.route(`**/api/v1/projects/${projectId}/integrations/mcp/discover`, (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toMatchObject({ request_id: expect.any(String) });
    return route.fulfill({
      json: {
        status: "EXECUTED",
        tools: ["read_fixture"],
        hasMore: false,
        operation_id: operation
      }
    });
  });
  await page.goto("/?surface=apps&integration_view=mcp");
  await expect(
    page.getByRole("combobox", { name: "Проект для интеграций" }).locator("..").locator("select")
  ).toHaveValue(projectId);
  const panel = page.getByRole("region", { name: "MCP", exact: true });
  await panel.getByRole("button", { name: "Проверить MCP и показать инструменты" }).click();
  await expect(panel.getByText("read_fixture", { exact: true })).toBeVisible();
  await expect(panel.getByText(operation, { exact: true })).toBeVisible();
});

test("approved MCP calls wait for confirmation and preserve one request across reload", async ({
  page
}) => {
  await fixture(page);
  const tool = "tool_" + "a".repeat(24),
    operation = "ef130001-0001-4000-8000-000000000009";
  await page.route(`**/api/v1/projects/${projectId}/integrations/mcp`, (route) =>
    route.fulfill({
      json: {
        configured: true,
        stopped: false,
        approved_tools: [{ id: tool, name: "create_task", kind: "write" }]
      }
    })
  );
  const requests: string[] = [];
  await page.route(
    `**/api/v1/projects/${projectId}/integrations/mcp/tools/${tool}/call`,
    (route) => {
      const payload = route.request().postDataJSON() as { request_id: string; arguments: unknown };
      expect(payload.arguments).toEqual({ title: "Тестовая задача" });
      requests.push(payload.request_id);
      return route.fulfill({
        json:
          requests.length === 1
            ? { status: "WAITING_CONFIRMATION", operation_id: operation }
            : {
                status: "EXECUTED",
                operation_id: operation,
                result: { text: "Синтетическая задача создана" }
              }
      });
    }
  );
  await page.goto("/?surface=apps&integration_view=mcp");
  const panel = page.getByRole("region", { name: "Инструменты сервиса", exact: true });
  await panel.getByLabel("Аргументы JSON").fill('{"title":"Тестовая задача"}');
  await panel.getByRole("button", { name: "Выполнить операцию", exact: true }).click();
  await expect(panel.getByRole("link", { name: "Открыть подтверждения" })).toHaveAttribute(
    "href",
    `/control-center?project=${projectId}#pending-confirmations`
  );
  await page.reload();
  await expect(panel).toBeVisible();
  expect(requests).toHaveLength(1);
  await panel.getByLabel("Аргументы JSON").fill('{"title":"Тестовая задача"}');
  await panel.getByRole("button", { name: "Выполнить операцию", exact: true }).click();
  await expect(panel).toContainText("Синтетическая задача создана");
  expect(requests[1]).toBe(requests[0]);
  await panel.getByRole("button", { name: "Новая операция", exact: true }).click();
  await panel.getByRole("button", { name: "Выполнить операцию", exact: true }).click();
  await expect.poll(() => requests.length).toBe(3);
  expect(requests[2]).not.toBe(requests[1]);
  const stored = await page.evaluate(() => JSON.stringify(sessionStorage));
  expect(stored).not.toContain("Тестовая задача");
});

test("native service search is explicit, escapes supplier text and fits mobile", async ({
  page
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  let calls = 0;
  await page.route(`**/api/v1/projects/${projectId}/integrations/services`, (route) =>
    route.fulfill({
      json: {
        stopped: false,
        services: [
          {
            id: "gmail",
            app: "Gmail",
            configured: true,
            operations: [{ id: "search", kind: "read" }]
          }
        ]
      }
    })
  );
  await page.route(
    `**/api/v1/projects/${projectId}/integrations/services/gmail/tools/search/call`,
    (route) => {
      calls++;
      expect(route.request().postDataJSON()).toMatchObject({ arguments: { query: "план" } });
      return route.fulfill({
        json: {
          status: "EXECUTED",
          operation_id: projectId,
          result: {
            data: {
              snippet:
                '<img src=x onerror="window.INTEGRATION_XSS=1">' + "длинное_название_".repeat(20)
            }
          }
        }
      });
    }
  );
  await page.goto("/?surface=apps&integration_view=services");
  const services = page.getByRole("region", { name: "Подключения сервисов проекта", exact: true });
  await expect(services).toContainText("Доступ настроен");
  expect((await services.boundingBox())!.width).toBeGreaterThan(200);
  expect(calls).toBe(0);
  await services.getByText("Поиск", { exact: true }).click();
  await services.getByLabel("Поисковый запрос").fill("план");
  await services.getByRole("button", { name: "Выполнить операцию", exact: true }).click();
  await expect(services).toContainText("Операция выполнена");
  expect(calls).toBe(1);
  expect(await page.evaluate(() => "INTEGRATION_XSS" in window)).toBe(false);
  const overflow = await services.evaluate((node) => node.scrollWidth > node.clientWidth + 1);
  expect(overflow).toBe(false);
  await page.evaluate(() => document.fonts.ready);
  await services.screenshot({ path: "../../qa/integration-tools-mobile.png" });
  await services.getByRole("button", { name: "Создать чат с результатом", exact: true }).click();
  await expect(page.getByLabel("Сообщение Kosmora", { exact: true })).toHaveValue(
    /Проанализируй приложенный результат/
  );
  await expect(
    page.getByRole("list", { name: "Прикреплённые файлы", exact: true }).getByRole("listitem")
  ).toContainText("integration-search.json");
  await expect(
    page.getByRole("button", { name: "Удалить integration-search.json", exact: true })
  ).toBeVisible();
  expect(calls).toBe(1);
});

test("planned directory entries never pretend to be connected or expose a launch action", async ({
  page
}) => {
  await fixture(page);
  await page.goto("/?surface=apps");
  await page.getByLabel("Поиск приложений").fill("Figma");
  const card = page
    .getByRole("article")
    .filter({ has: page.getByRole("heading", { name: "Figma", exact: true }) });
  await expect(card).toContainText("В планах");
  await expect(card.getByRole("button")).toHaveCount(0);
  await expect(card.getByRole("link")).toHaveCount(0);
  await page.getByRole("button", { name: "Доступные", exact: true }).click();
  await expect(card).toHaveCount(0);
});

test("native integrations without projects lead to project selection rather than an absent anchor", async ({
  page
}) => {
  await fixture(page);
  await page.route("**/api/v1/projects", (route) => route.fulfill({ json: { items: [] } }));
  await page.goto("/?surface=apps");
  const card = page
    .getByRole("article")
    .filter({ has: page.getByRole("heading", { name: "Gmail", exact: true }) });
  await expect(card.getByRole("link", { name: "Выбрать проект", exact: true })).toHaveAttribute(
    "href",
    "/?surface=work"
  );
  await expect(
    page.getByRole("region", { name: "Подключения сервисов проекта", exact: true })
  ).toHaveCount(0);
});

test("imports a reviewed MCP document and explains access loss", async ({ page }) => {
  await fixture(page);
  const base = `**/api/v1/projects/${projectId}/integrations/mcp`;
  const id = "ef130001-0001-4000-8000-000000000002";
  const report = "a".repeat(32),
    notes = "b".repeat(32);
  const source = "fixture://workspace/report";
  let revoked = false;
  let stopped = false;
  let writes = 0;
  let saves = 0;
  let copyAttempts = 0;
  let copyRequest = "";
  let interruptedRequest = "";
  let receiptChecks = 0;
  let olderLoads = 0;
  await page.route(base, (route) =>
    route.fulfill({
      json: {
        configured: true,
        stopped,
        ...(stopped
          ? { document: "report.txt", document_id: report }
          : {
              documents: [
                { id: report, name: "report.txt" },
                { id: notes, name: "notes.txt" }
              ]
            })
      }
    })
  );
  await page.route(base + "/document/preview", (route) => {
    const selected = (route.request().postDataJSON() as { document_id: string }).document_id;
    expect([report, notes]).toContain(selected);
    return route.fulfill(
      revoked
        ? {
            status: 409,
            json: { status: "RECOVERY_REQUIRED", operation_id: id }
          }
        : {
            json: {
              status: "EXECUTED",
              preview_id: id,
              operation_id: id,
              name: selected === notes ? "notes.txt" : "report.txt",
              source: selected === notes ? "fixture://workspace/notes" : source,
              text:
                selected === notes
                  ? "Отдельные заметки."
                  : saves >= 2
                    ? "Обновлённый отчёт."
                    : "19 700 ₽, артикул 00123, кроме доставки."
            }
          }
    );
  });
  await page.route(base + "/document/imports", (route) =>
    route.fulfill({
      json: {
        items: writes
          ? [
              {
                operation_id: id,
                name: "report.txt",
                source,
                sha256: "c".repeat(64),
                version: 2,
                copy: "matched"
              }
            ]
          : [],
        ...(writes ? { next_cursor: id } : {})
      }
    })
  );
  await page.route(base + "/document/imports?*", (route) => {
    const request = route.request();
    expect(request.method()).toBe("GET");
    expect(new URL(request.url()).searchParams.get("before")).toBe(id);
    if (++olderLoads === 1) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({
      json: {
        items: [
          {
            operation_id: "ef130001-0001-4000-8000-000000000001",
            name: "older-report.txt",
            source,
            sha256: "d".repeat(64),
            version: 1,
            copy: "changed"
          }
        ]
      }
    });
  });
  await page.route(base + "/document/save", (route) => {
    saves++;
    expect(route.request().postDataJSON()).toEqual({
      preview_id: id,
      document_id: report,
      request_id: expect.any(String)
    });
    if (saves === 2)
      return route.fulfill({
        json: { status: "EXECUTED", operation_id: id, version: 2, already_present: true }
      });
    if (saves === 3)
      return route.fulfill({
        status: 409,
        json: { error: { code: "MCP_DOCUMENT_NAME_CONFLICT" }, copy_name: "report-mcp-1.txt" }
      });
    if (saves === 4)
      return route.fulfill({
        json: {
          status: "EXECUTED",
          operation_id: id,
          version: 3,
          already_present: true,
          existing_name: "report-mcp-1.txt"
        }
      });
    if (saves === 5) {
      interruptedRequest = (route.request().postDataJSON() as { request_id: string }).request_id;
      return route.abort();
    }
    if (saves === 6) {
      expect((route.request().postDataJSON() as { request_id: string }).request_id).toBe(
        interruptedRequest
      );
      return route.fulfill({
        status: 409,
        json: { error: { code: "MCP_SAVE_CONFIGURATION_CHANGED" } }
      });
    }
    writes++;
    return route.fulfill({ json: { status: "EXECUTED", operation_id: id, version: 2 } });
  });
  await page.route(base + "/document/status?*", (route) => {
    receiptChecks++;
    expect(route.request().method()).toBe("GET");
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("request_id")).toBe(interruptedRequest);
    expect(query.get("document_id")).toBe(report);
    if (receiptChecks === 1) return route.fulfill({ json: { status: "UNKNOWN" } });
    return route.fulfill({
      json: { status: "EXECUTED", operation_id: id, version: 4, copy_name: "report.txt" }
    });
  });
  await page.route(base + "/document/save-copy", (route) => {
    copyAttempts++;
    const payload = route.request().postDataJSON() as { request_id: string };
    expect(payload).toEqual({
      preview_id: id,
      document_id: report,
      request_id: expect.any(String)
    });
    if (!copyRequest) {
      copyRequest = payload.request_id;
      return route.abort();
    }
    expect(payload.request_id).toBe(copyRequest);
    if (copyAttempts === 2)
      return route.fulfill({ status: 504, json: { message: "Gateway timeout" } });
    return route.fulfill({
      json: { status: "EXECUTED", operation_id: id, version: 3, copy_name: "report-mcp-1.txt" }
    });
  });
  await page.goto("/?surface=apps&integration_view=mcp");
  const selector = page.getByRole("combobox", { name: "Документ для импорта" });
  await selector.click();
  await page.getByRole("option", { name: /notes\.txt/ }).click();
  const document = page.getByRole("region", { name: "Документ MCP", exact: true });
  await document.getByRole("button", { name: "Предпросмотр документа" }).click();
  await expect(document).toContainText("Отдельные заметки.");
  await selector.click();
  await page.getByRole("option", { name: /report\.txt/ }).click();
  await expect(
    document.getByRole("button", { name: "Подтвердить сохранение в материалы" })
  ).toHaveCount(0);
  await document.getByRole("button", { name: "Предпросмотр документа" }).click();
  await expect(document).toContainText("19 700 ₽, артикул 00123, кроме доставки.");
  await expect(document).toContainText(source);
  expect(writes).toBe(0);
  await document.getByRole("button", { name: "Подтвердить сохранение в материалы" }).click();
  await expect(document).toContainText("Документ сохранён. Версия материалов: 2.");
  expect(writes).toBe(1);
  await document.getByRole("button", { name: "Предпросмотр документа" }).click();
  await document.getByRole("button", { name: "Подтвердить сохранение в материалы" }).click();
  await expect(document).toContainText("Точная копия уже в материалах.");
  await document.getByRole("button", { name: "Предпросмотр документа" }).click();
  await document.getByRole("button", { name: "Подтвердить сохранение в материалы" }).click();
  await expect(document).toContainText("Существующая копия сохранена.");
  expect(writes).toBe(1);
  expect(copyRequest).toBe("");
  await expect(document).toContainText("Обновлённый отчёт.");
  const saveCopy = document.getByRole("button", { name: "Сохранить как report-mcp-1.txt" });
  await saveCopy.click();
  await expect(document).toContainText("Ответ потерян.");
  await saveCopy.click();
  await expect(document).toContainText("Результат запроса неизвестен.");
  await saveCopy.click();
  await expect(document).toContainText(
    "Документ сохранён как report-mcp-1.txt. Версия материалов: 3."
  );
  expect(copyAttempts).toBe(3);
  await document.getByRole("button", { name: "Предпросмотр документа" }).click();
  await document.getByRole("button", { name: "Подтвердить сохранение в материалы" }).click();
  await expect(document).toContainText("Точная копия уже в материалах (report-mcp-1.txt).");
  await expect(saveCopy).toHaveCount(0);
  await document.getByRole("button", { name: "Предпросмотр документа" }).click();
  await document.getByRole("button", { name: "Подтвердить сохранение в материалы" }).click();
  await expect(document).toContainText("Ответ потерян.");
  await document.getByRole("button", { name: "Подтвердить сохранение в материалы" }).click();
  await expect(document).toContainText("Настройки MCP изменились.");
  await expect(
    document.getByRole("button", { name: "Проверить результат сохранения" })
  ).toBeVisible();
  stopped = true;
  await page.reload();
  await expect(document).not.toContainText("Обновлённый отчёт.");
  const receipt = document.getByRole("button", { name: "Проверить результат сохранения" });
  await receipt.click();
  await expect(selector).toHaveCount(0);
  await expect(document.getByRole("button", { name: "Предпросмотр документа" })).toHaveCount(0);
  await expect(document).toContainText("Журнал пока не подтверждает исход сохранения.");
  await receipt.click();
  await expect(document).toContainText("Документ сохранён как report.txt. Версия материалов: 4.");
  await expect(receipt).toHaveCount(0);
  expect(saves).toBe(6);
  expect(receiptChecks).toBe(2);
  stopped = false;
  revoked = true;
  await page.reload();
  await document.getByRole("button", { name: "Предпросмотр документа" }).click();
  await expect(document).toContainText("Документ недоступен.");
  await expect(
    document.getByRole("button", { name: "Подтвердить сохранение в материалы" })
  ).toHaveCount(0);
  await page.reload();
  const history = page.getByRole("region", { name: "История импорта MCP", exact: true });
  await history.getByRole("button", { name: "История импорта MCP" }).click();
  await expect(history).toContainText(source);
  await expect(history).toContainText("Версия материалов: 2. В материалах есть точная копия.");
  await expect(history).toContainText("c".repeat(64));
  const more = history.getByRole("button", { name: "Показать более ранние импорты" });
  await more.click();
  await expect(history).toContainText("Более ранние записи недоступны.");
  await expect(history).toContainText("Версия материалов: 2. В материалах есть точная копия.");
  await history.getByRole("button", { name: "Повторить загрузку" }).click();
  await expect(history).toContainText("older-report.txt");
  await expect(history).toContainText("Версия материалов: 1. Файл с этим именем изменён.");
  await expect(history.getByRole("listitem")).toHaveCount(2);
  await expect(more).toHaveCount(0);
  expect(olderLoads).toBe(2);
  expect(writes).toBe(1);
});

test("pins persist per owner, reorder only on pinning and survive ordinary chat reads", async ({
  page
}) => {
  const { writes, changeOwner } = await fixture(page);
  const labels = page.locator("#sidebar-chat-list .chat-item strong");
  await expect(labels).toHaveText(chats.map((chat) => chat.title));
  await page.getByLabel(`Действия с чатом «${chats[1]!.title}»`, { exact: true }).click();
  await page
    .getByRole("dialog", { name: `Меню чата «${chats[1]!.title}»`, exact: true })
    .getByRole("button", { name: "Закрепить", exact: true })
    .click();
  await expect(labels).toHaveText([chats[1]!.title, chats[0]!.title]);
  await page.locator("#sidebar-chat-list .chat-item").filter({ hasText: chats[0]!.title }).click();
  await expect(labels).toHaveText([chats[1]!.title, chats[0]!.title]);
  await page.reload();
  await expect(labels).toHaveText([chats[1]!.title, chats[0]!.title]);
  changeOwner("other-owner");
  await page.reload();
  await expect(labels).toHaveText(chats.map((chat) => chat.title));
  expect(writes).toEqual([`PUT /api/v1/chat-navigation/pins/chats/${ids[1]}`]);
});

test("Ctrl K searches and navigates without losing the draft; other dialogs keep their boundary", async ({
  page
}) => {
  const { writes } = await fixture(page);
  const composer = page.getByLabel("Сообщение Kosmora", { exact: true });
  await composer.fill("Мой черновик");
  await composer.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Быстрый переход", exact: true });
  const input = dialog.getByLabel("Найти чат, проект или раздел");
  await expect(input).toBeFocused();
  await input.fill("старая");
  await input.press("ArrowDown");
  await expect(dialog.getByRole("button", { name: /Старая беседа/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("Мой черновик");
  await page.getByLabel("Настройки чата", { exact: true }).click();
  await page.getByRole("button", { name: "Найти в переписке", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Поиск в переписке" });
  await search.getByLabel("Найти в этой переписке").press("Control+k");
  await expect(dialog).toBeHidden();
  await expect(search).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await input.fill("старая");
  await input.press("Enter");
  await expect(page.locator(".topbar h1")).toHaveText("Старая беседа");
  expect(writes).toEqual([]);
});

test("renames a project, keeps pins and restores title on reload with one PATCH", async ({
  page
}) => {
  const { writes } = await fixture(page);
  await page.goto(`/?project=${projectId}&view=project`);
  const panel = page.getByRole("tabpanel", { name: "Проект", exact: true });
  await panel.getByRole("button", { name: "Переименовать проект" }).click();
  await panel.getByLabel("Название проекта", { exact: true }).fill("Новое название проекта");
  await panel.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(page.locator(".topbar h1")).toHaveText("Новое название проекта");
  await expect(page.locator("#sidebar-project-list strong")).toHaveText("Новое название проекта");
  await page.reload();
  await expect(page.locator(".topbar h1")).toHaveText("Новое название проекта");
  expect(writes).toEqual([`PATCH /api/v1/projects/${projectId}`]);
});

test("quick switcher fits mobile and empty searches never dispatch actions", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { writes } = await fixture(page);
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Быстрый переход", exact: true });
  await dialog.getByLabel("Найти чат, проект или раздел").fill("Нет такого результата");
  await expect(dialog).toContainText("Совпадений нет");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "../../qa/kosmora-quick-switcher-mobile.png" });
  expect(writes).toEqual([]);
});

for (const [service, app, title, inputLabel, effect] of [
  [
    "gmail",
    "Gmail",
    "Gmail · Установить или снять звезду",
    "Идентификатор письма",
    "со звездой → без звезды"
  ],
  [
    "google-calendar",
    "Google Calendar",
    "Google Calendar · Изменить занятость",
    "Идентификатор события",
    "занят → свободен"
  ]
] as const) {
  test(`${app} keeps the reviewed version, receipt and revoke state after reload`, async ({
    page
  }) => {
    await fixture(page);
    const account = `**/api/v1/projects/${projectId}/integrations/accounts/${service}`;
    const base = account + "/writes";
    const operationId = "ee120001-0001-4000-8000-000000000005";
    const receiptUrl = `/?surface=apps#integration_project=${projectId}&service_write=${operationId}`;
    let requestId: string | undefined;
    let version = 0;
    let value = true;
    let status: "preview" | "completed" | "uncertain" | "observed" = "preview";
    let connected = true;
    let confirms = 0;
    let readbacks = 0;
    const receipt = () => ({
      operation_id: operationId,
      receipt_url: receiptUrl,
      request_id: requestId,
      argument_version: version,
      status,
      arguments: { target_id: "mail_123", value },
      previous_value: true,
      reason: null,
      automation_inbox_id: null
    });
    await page.route(`**/api/v1/projects/${projectId}/integrations/services`, (route) =>
      route.fulfill({
        json: {
          stopped: false,
          services: [
            {
              id: service,
              app,
              configured: connected,
              operations: [],
              account: {
                oauth_available: true,
                managed: true,
                state: connected ? "connected" : "disconnected",
                can_disconnect: connected,
                write_available: true,
                write_enabled: connected
              }
            }
          ]
        }
      })
    );
    await page.route(account + "/disconnect", (route) => {
      connected = false;
      return route.fulfill({ json: { state: "disconnected" } });
    });
    await page.route(base, (route) =>
      route.fulfill({ json: { operations: requestId ? [receipt()] : [] } })
    );
    await page.route(base + "/preview", (route) => {
      const input = route.request().postDataJSON() as {
        request_id: string;
        arguments: { value: boolean };
      };
      expect(input.request_id).toBe(requestId ?? input.request_id);
      requestId = input.request_id;
      value = input.arguments.value;
      version++;
      return route.fulfill({ json: receipt() });
    });
    await page.route(base + "/*/confirm", (route) => {
      expect(route.request().postDataJSON()).toEqual({ argument_version: 2 });
      confirms++;
      if (service === "google-calendar") {
        status = "uncertain";
        return route.abort("connectionreset");
      }
      status = "completed";
      return route.fulfill({ json: receipt() });
    });
    await page.route(base + "/*/reconcile", (route) => {
      expect(route.request().postDataJSON()).toEqual({ argument_version: 2 });
      readbacks++;
      status = "observed";
      return route.fulfill({ json: receipt() });
    });
    await page.goto("/?surface=apps&integration_view=services");
    const journal = page.locator("details").filter({ has: page.getByText(title, { exact: true }) });
    await journal.locator("summary").click();
    await journal.getByLabel(inputLabel).fill("mail_123");
    await journal.getByRole("button", { name: "Предпросмотр изменения" }).click();
    const confirm = journal.getByRole("button", { name: "Подтвердить изменение" });
    await expect(confirm).toBeEnabled();
    expect(confirms).toBe(0);
    await journal.getByRole("combobox", { name: "Новое состояние" }).click();
    await page
      .getByRole("option", { name: service === "gmail" ? "без звезды" : "свободен", exact: true })
      .click();
    await expect(confirm).toBeDisabled();
    await journal.getByRole("button", { name: "Предпросмотр изменения" }).click();
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(journal).toContainText(
      service === "gmail" ? effect + " · Подтверждено" : "Ответ потерян"
    );
    await page.goto(receiptUrl);
    await page.reload();
    if (service === "google-calendar") {
      await expect(journal).toContainText("Результат неизвестен · требуется сверка");
      expect(confirms).toBe(1);
      expect(readbacks).toBe(0);
      await journal.getByRole("button", { name: "Сверить с сервисом", exact: true }).click();
      await expect(journal).toContainText("Нужное состояние наблюдается, ответ провайдера потерян");
    }
    await expect(journal.getByRole("link", { name: `Операция ${operationId}` })).toHaveAttribute(
      "href",
      receiptUrl
    );
    await expect(journal).toContainText(effect);
    await page.getByRole("button", { name: `Отключить ${app} в Kosmora`, exact: true }).click();
    await expect(
      page.getByRole("region", { name: "Аккаунты сервисов", exact: true })
    ).toContainText("Доступ Kosmora отключён");
    await page.reload();
    await expect(journal).toContainText(effect);
    await expect(journal.getByRole("button", { name: "Предпросмотр изменения" })).toHaveCount(0);
    expect(confirms).toBe(1);
    expect(readbacks).toBe(service === "gmail" ? 0 : 1);
  });
}

test("distinguishes revoked service access from provider refusal and an unknown effect", async ({
  page
}) => {
  await fixture(page);
  const api = `**/api/v1/projects/${projectId}/integrations`;
  await page.route(api + "/services", (route) =>
    route.fulfill({
      json: {
        stopped: false,
        services: [
          {
            id: "gmail",
            app: "Gmail",
            configured: false,
            operations: [],
            account: {
              oauth_available: true,
              managed: true,
              state: "disconnected",
              can_disconnect: false,
              write_available: true,
              write_enabled: false
            }
          }
        ]
      }
    })
  );
  const operations = [
    { target: "fixture_unsubmitted", status: "rejected", reason: "SERVICE_RECONNECT_REQUIRED" },
    { target: "fixture_denied", status: "rejected", reason: "SERVICE_PROVIDER_REFUSED" },
    { target: "fixture_ambiguous", status: "uncertain", reason: "SERVICE_RECONNECT_REQUIRED" }
  ].map(({ target, ...status }, index) => {
    const operation_id = `ee120001-0001-4000-8000-00000000001${index}`;
    return {
      ...status,
      operation_id,
      receipt_url: `/?surface=apps#integration_project=${projectId}&service_write=${operation_id}`,
      request_id: operation_id,
      argument_version: 1,
      arguments: { target_id: target, value: true },
      previous_value: false,
      readback: null,
      automation_inbox_id: null
    };
  });
  await page.route(api + "/accounts/gmail/writes", (route) =>
    route.fulfill({ json: { operations } })
  );
  await page.goto(operations[2]!.receipt_url);
  await page.reload();
  const journal = page.locator("details").filter({
    has: page.getByText("Gmail · Установить или снять звезду", { exact: true })
  });
  await expect(
    journal.getByText(/fixture_unsubmitted.*Доступ отозван · изменение не отправлено/)
  ).toBeVisible();
  await expect(journal.getByText(/fixture_denied.*Провайдер отклонил изменение/)).toBeVisible();
  await expect(
    journal.getByText(/fixture_ambiguous.*Результат неизвестен · доступ к сверке отозван/)
  ).toBeVisible();
  await expect(journal.getByRole("button", { name: "Сверить с сервисом" })).toBeDisabled();
  await expect(journal.getByRole("button", { name: "Подтвердить изменение" })).toHaveCount(0);
});

test("MCP access stays revoked after reload and its journal link remains available", async ({
  page
}) => {
  await fixture(page);
  const base = `**/api/v1/projects/${projectId}/integrations/mcp`;
  let connected = true;
  let changes = 0;
  await page.route(base, (route) =>
    route.fulfill({ json: { assigned: true, configured: connected, stopped: false } })
  );
  await page.route(base + "/connection", (route) => {
    connected = (route.request().postDataJSON() as { enabled: boolean }).enabled;
    changes++;
    return route.fulfill({ json: { configured: connected } });
  });
  await page.goto("/?surface=apps&integration_view=mcp");
  const panel = page.getByRole("region", { name: "MCP", exact: true });
  await panel.getByRole("button", { name: "Отозвать доступ MCP" }).click();
  await expect(panel).toContainText("Доступ MCP для проекта отозван.");
  await page.reload();
  await expect(panel).toContainText("Доступ MCP для проекта отозван.");
  await expect(panel.getByRole("link", { name: "Журнал операций MCP" })).toHaveAttribute(
    "href",
    `/control-center?project=${projectId}#policy-decision-trace-title`
  );
  await expect(
    panel.getByRole("button", { name: "Проверить MCP и показать инструменты" })
  ).toHaveCount(0);
  await panel.getByRole("button", { name: "Подключить MCP" }).click();
  await expect(
    panel.getByRole("button", { name: "Проверить MCP и показать инструменты" })
  ).toBeVisible();
  expect(changes).toBe(2);
});

test("Kosmora rail aligns icons and labels including actual chats and projects", async ({
  page
}) => {
  await page.setViewportSize({ width: 1366, height: 880 });
  await fixture(page);
  await expect(page.locator("#sidebar-project-list .project-item").first()).toBeVisible();
  await expect(page.locator(".sidebar .chat-item").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  for (const width of [268, 224, 344]) {
    await page
      .locator(".product-shell")
      .evaluate((el, w) => el.style.setProperty("--sidebar-width", w + "px"), width);
    await page.screenshot({ path: "../../qa/rail-" + width + ".png" });
    const points = await page
      .locator(
        ".sidebar :is(.brand,.new-project,.sidebar-section-toggle,.sidebar-tool,.sidebar-create-project,.project-item,.account-trigger,.k-stars)"
      )
      .evaluateAll((rows) =>
        rows
          .filter((row) => row.clientWidth)
          .map((row) => {
            const glyph = row.querySelector("svg,.avatar")!.getBoundingClientRect();
            const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
            let start = 0;
            while (walker.nextNode()) {
              const n = walker.currentNode;
              if (!n.textContent?.trim()) continue;
              const rect = new Range();
              rect.selectNode(n);
              if (rect.getBoundingClientRect().width) {
                start = rect.getBoundingClientRect().left;
                break;
              }
            }
            return { label: row.className, icon: glyph.x + glyph.width / 2, text: start };
          })
      );
    for (const k of ["icon", "text"] as const) {
      const values = points.map((row) => row[k]);
      expect
        .soft(Math.max(...values) - Math.min(...values), JSON.stringify(points))
        .toBeLessThanOrEqual(1);
    }
  }
});
