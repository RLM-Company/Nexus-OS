import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

test("custom connector import previews locally, requires review and saves a scoped revision", async ({
  page
}) => {
  await page.route("**/api/v1/integrations/custom-readiness", (route) =>
    route.fulfill({ json: { wiring: { http: true } } })
  );
  const project = "builder-fixture";
  const base = "/api/v1/projects/" + project + "/integrations/custom";
  const document = JSON.stringify({ openapi: "3.0.3", paths: { "/contacts": { get: {} } } });
  const digest = "a".repeat(64);
  const draft = {
    connector_id: "crm",
    base_url: "https://api.example.com",
    draft_sha256: digest,
    operations: [
      {
        id: "op_" + "b".repeat(24),
        method: "GET",
        path: "/contacts",
        exact_auth: { kind: "none" },
        parameters: [],
        body: null
      }
    ],
    skipped: [],
    execution_enabled: false
  };
  let saved = false;
  let writes = 0;
  let modeGrants = 0;
  let externalGrant = false;
  let staleReview = false;
  let confirmations = 0;
  let submissions = 0;
  const grantGeneration = "f0000003-0000-4000-8000-000000000003";
  const planDigest = "d".repeat(64);
  const generation = "f0000001-0000-4000-8000-000000000001";
  const proposal = "f0000002-0000-4000-8000-000000000002";
  await page.route("**" + base + "**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === base + "-mode" && req.method() === "GET") {
      return route.fulfill({
        json: {
          execution_enabled: false,
          grants: modeGrants
            ? [
                {
                  connector_id: "crm",
                  mode: "chat",
                  revision: 1,
                  generation,
                  operations: [draft.operations[0]!.id],
                  available: true
                }
              ]
            : [],
          proposals: modeGrants
            ? [
                {
                  connector_id: "crm",
                  mode: "chat",
                  generation,
                  proposal_id: proposal,
                  operation_id: draft.operations[0]!.id
                }
              ]
            : []
        }
      });
    }
    if (path === base + "-mode/grants" && req.method() === "PUT") {
      modeGrants++;
      expect(req.headers()["x-kosmora-integration-consent"]).toBe("explicit");
      expect(req.postDataJSON()).toEqual({
        connector_id: "crm",
        mode: "chat",
        revision: 1,
        draft_sha256: digest,
        operations: [draft.operations[0]!.id],
        expected_generation: null,
        lifetime_seconds: 3600
      });
      return route.fulfill({ json: { generation } });
    }
    if (path === base + "-mode/proposals/" + generation + "/" + proposal)
      return route.fulfill({
        json: {
          proposal_id: proposal,
          project_id: project,
          project_title: staleReview ? "Старый проект" : "Проект CRM",
          generation: staleReview ? "stale" : generation,
          mode: "chat",
          subject_id: "",
          connector_id: "crm",
          revision: 1,
          operation_id: draft.operations[0]!.id,
          plan: { method: "GET", url: "https://api.example.com/contacts" },
          external_dispatched: false,
          execution_authorized: false
        }
      });
    if (path === base + "/crm/publication-preview") {
      submissions++;
      expect(req.headers()["x-kosmora-integration-consent"]).toBe("explicit");
      expect(req.postDataJSON()).toEqual({
        revision: 1,
        draft_sha256: digest,
        id: "fixture-crm",
        version: 1,
        title: "Fixture CRM",
        summary: "Public fixture",
        public_description_confirmed: true
      });
      return route.fulfill({
        json: {
          format: "kosmora.custom-catalog-submission.v1",
          entry: {
            id: "fixture-crm",
            version: 1,
            title: "Fixture CRM",
            summary: "Public fixture",
            package_json: "fixture-package"
          },
          published: false,
          submission_sha256: "e".repeat(64)
        }
      });
    }
    if (path === base + "/crm/grant") {
      if (req.method() === "POST") {
        expect(req.postDataJSON()).toEqual({
          revision: 1,
          draft_sha256: digest,
          operations: [draft.operations[0]!.id],
          credential: null,
          lifetime_seconds: 3600,
          max_calls: 1
        });
        externalGrant = true;
      }
      return route.fulfill({
        json: {
          connected: externalGrant,
          grant: externalGrant
            ? {
                generation: grantGeneration,
                revision: 1,
                operations: [draft.operations[0]!.id],
                expires_at: 9999999999999,
                max_calls: 1,
                calls_admitted: 0,
                credential_configured: false
              }
            : null
        }
      });
    }
    const proposalPath = base + "-mode/proposals/" + generation + "/" + proposal;
    if (path === proposalPath + "/execution-preview") {
      expect(externalGrant).toBe(true);
      expect(req.postDataJSON()).toEqual({ grant_generation: grantGeneration });
      return route.fulfill({
        json: {
          plan: { method: "GET", url: "https://api.example.com/contacts" },
          reviewed_plan_sha256: planDigest,
          request_id: proposal,
          grant_generation: grantGeneration,
          proposal_generation: generation
        }
      });
    }
    if (path === proposalPath + "/execute") {
      expect(req.postDataJSON()).toEqual({
        grant_generation: grantGeneration,
        reviewed_plan_sha256: planDigest
      });
      expect(req.headers()["x-kosmora-integration-consent"]).toBe("explicit");
      confirmations++;
      return route.fulfill({
        json:
          confirmations === 1
            ? { status: "WAITING_CONFIRMATION", confirmation_id: "fixture-confirmation" }
            : { status: "EXECUTED", replayed: false, response: { fixture: true } }
      });
    }
    if (path === base && req.method() === "GET") {
      return route.fulfill({
        json: {
          items: saved
            ? [{ connector_id: "crm", revision: 1, state: "draft", draft_sha256: digest }]
            : []
        }
      });
    }
    if (path === base + "/builder" && req.method() === "GET")
      return route.fulfill({ json: { available: false } });
    if (path === base + "/preview" && req.method() === "POST") {
      expect(req.postDataJSON()).toEqual({
        connector_id: "crm",
        base_url: "https://api.example.com",
        document
      });
      return route.fulfill({ json: { ...draft, compatibility: { can_save: true, issues: [] } } });
    }
    if (path === base + "/crm" && req.method() === "PUT") {
      writes++;
      expect(req.postDataJSON()).toEqual({
        expected_revision: 0,
        reviewed_draft_sha256: digest,
        base_url: "https://api.example.com",
        document
      });
      saved = true;
      return route.fulfill({ json: { revision: 1, state: "draft", draft } });
    }
    return route.fulfill({ status: 404, json: { error: "unexpected" } });
  });
  await page.goto("/custom-integrations/" + project);
  await page.getByLabel("Идентификатор").fill("crm");
  await page.getByLabel("Базовый HTTPS URL").fill("https://api.example.com");
  await page.getByLabel("JSON спецификации").fill(document);
  await page.getByRole("button", { name: "Проверить спецификацию" }).click();
  await expect(page.getByText("GET /contacts", { exact: true })).toBeVisible();
  const save = page.getByRole("button", { name: "Сохранить черновик" });
  await expect(save).toBeDisabled();
  await page.getByLabel("Проверил операции и адрес. Сохраняю только черновик.").check();
  await save.click();
  await expect(page.getByText("crm · v1 · черновик")).toBeVisible();
  expect(writes).toBe(1);
  const publication = page.getByRole("region", { name: "Подготовка публикации" });
  await publication.getByLabel("Идентификатор в каталоге").fill("fixture-crm");
  await publication.getByLabel("Название", { exact: true }).fill("Fixture CRM");
  await publication.getByLabel("Описание", { exact: true }).fill("Public fixture");
  const submit = publication.getByRole("button", { name: "Подготовить пакет публикации" });
  await expect(submit).toBeDisabled();
  await publication.getByLabel(/Я проверил публичные адреса/).check();
  await submit.click();
  await expect(
    publication.getByText("Не опубликовано. Проверьте содержимое файла перед передачей модератору.")
  ).toBeVisible();
  expect(submissions).toBe(1);
  const downloadPromise = page.waitForEvent("download");
  await publication.getByRole("button", { name: "Скачать пакет для модерации" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("fixture-crm.submission.json");
  expect(writes).toBe(1);
  const modes = page.getByRole("region", { name: "Интеграции в режимах" });
  await modes.getByLabel("GET /contacts", { exact: true }).check();
  const allow = modes.getByRole("button", { name: "Разрешить предложения" });
  await expect(allow).toBeDisabled();
  await modes.getByLabel(/Разрешаю модели выбранного режима/).check();
  await allow.click();
  await expect(modes.getByText("crm · Chat · v1 · активно")).toBeVisible();
  expect(modeGrants).toBe(1);
  await modes.getByRole("button", { name: "Проверить предложение" }).click();
  await expect(
    modes.getByText("План для ручной проверки. Внешний запрос не отправлен.")
  ).toBeVisible();
  const external = page.getByRole("region", { name: "Доступ к внешнему API" });
  await external.getByLabel("Операция API").selectOption(draft.operations[0]!.id);
  await external.getByLabel(/Разрешаю указанный доступ/).check();
  await external.getByRole("button", { name: "Выдать ограниченный доступ" }).click();
  await expect(external.getByText(/Доступ выдан/)).toBeVisible();
  const handoff = modes.getByRole("region", { name: "Подтверждённое исполнение предложения" });
  await handoff.getByRole("button", { name: "Проверить внешний план" }).click();
  const invoke = handoff.getByRole("button", { name: "Запросить подтверждение операции" });
  await expect(invoke).toBeDisabled();
  await handoff.getByLabel(/Проверил точный план/).check();
  staleReview = true;
  await modes.getByRole("button", { name: "Проверить предложение" }).click();
  await expect(modes.getByText(/Разрешение изменилось/)).toBeVisible();
  await expect(modes.getByText(/Старый проект/)).toHaveCount(0);
  await expect(handoff).toHaveCount(0);
  expect(confirmations).toBe(0);
  staleReview = false;
  await modes.getByRole("button", { name: "Проверить предложение" }).click();
  await handoff.getByRole("button", { name: "Проверить внешний план" }).click();
  await expect(invoke).toBeDisabled();
  await handoff.getByLabel(/Проверил точный план/).check();
  await invoke.click();
  await expect(handoff.getByText(/Ожидается подтверждение/)).toBeVisible();
  expect(confirmations).toBe(1);
  await handoff.getByLabel(/Проверил точный план/).check();
  await handoff.getByRole("button", { name: "Продолжить после подтверждения" }).click();
  await expect(handoff.getByText(/"status": "EXECUTED"/)).toBeVisible();
  expect(confirmations).toBe(2);
  await expect(
    page.getByText("Черновик сохранён. Выполнение внешних запросов не включено.")
  ).toBeVisible();
});

test("OpenAPI compatibility explains blocked operations and preserves review-only access", async ({
  page
}) => {
  const project = "compatibility-fixture";
  const base = "/api/v1/projects/" + project + "/integrations/custom";
  const service = {
    openapi: "3.0.3",
    components: {
      securitySchemes: {
        token: { type: "http", scheme: "bearer" },
        login: { type: "http", scheme: "basic" }
      }
    },
    security: [{ token: [] }]
  };
  const paths = {
    "/contacts": { get: {} },
    "/private": { get: { security: [{ login: [] }] } }
  };
  const mixed = JSON.stringify({ ...service, paths: { ...paths, "/status": { head: {} } } });
  const corrected = JSON.stringify({ ...service, paths });
  const auth = {
    operation_index: 2,
    method: "GET",
    path: "/private",
    field_path: 'paths["/private"].get.security',
    reason: "CUSTOM_AUTH_REQUIREMENT_UNSUPPORTED",
    message: "Способ авторизации не поддерживается или задан неоднозначно.",
    remediation:
      "Сверьте требования сервиса. Поддерживаются Bearer, API-ключ в разрешённом заголовке и OAuth 2.0 Authorization Code. Не удаляйте обязательную авторизацию.",
    review_only: true
  };
  const method = {
    operation_index: 3,
    method: "HEAD",
    path: "/status",
    field_path: 'paths["/status"].head',
    reason: "CUSTOM_UNSUPPORTED_METHOD",
    message: "Метод HTTP не поддерживается.",
    remediation: "Оставьте в спецификации только операции GET, POST, PUT, PATCH или DELETE.",
    review_only: false
  };
  const operation = { method: "GET", parameters: [], body: null };
  const drafts = [mixed, corrected];
  const writes: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === base + "/preview" && request.method() === "POST") {
      const { document, connector_id, base_url } = request.postDataJSON();
      expect(document).toBe(drafts.shift());
      const blocked = document === mixed;
      return route.fulfill({
        json: {
          connector_id,
          base_url,
          draft_sha256: (blocked ? "a" : "b").repeat(64),
          operations: [
            { ...operation, id: "op_1", path: "/contacts", exact_auth: { kind: "bearer" } },
            { ...operation, id: "op_2", path: "/private", exact_auth: null, auth_kinds: ["basic"] }
          ],
          skipped: blocked ? [{ operation_index: 3, reason: method.reason }] : [],
          compatibility: { can_save: !blocked, issues: blocked ? [auth, method] : [auth] },
          execution_enabled: false
        }
      });
    }
    if (request.method() !== "GET") writes.push(path);
    if (path.endsWith("/custom-mode"))
      return route.fulfill({ json: { grants: [], proposals: [], execution_enabled: false } });
    if (path.endsWith("/custom-readiness"))
      return route.fulfill({ json: { wiring: { http: false } } });
    return route.fulfill({ json: { items: [], available: false } });
  });
  await page.goto("/custom-integrations/" + project);
  await page.getByLabel("Идентификатор").fill("crm");
  await page.getByLabel("Базовый HTTPS URL").fill("https://api.example.com");
  const source = page.getByLabel("JSON спецификации");
  await source.fill(mixed);
  const check = page.getByRole("button", { name: "Проверить спецификацию" });
  await expect(check).toBeEnabled();
  await check.press("Enter");
  const preview = page.getByRole("region", { name: "Предпросмотр" });
  const rows = preview.getByRole("listitem");
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: "GET /contacts" })).toContainText(
    "Поддерживается · токен Bearer"
  );
  for (const issue of [method, auth]) {
    const row = rows.filter({ hasText: issue.method + " " + issue.path });
    await expect(row).toContainText(
      issue.review_only ? "Только просмотр · HTTP Basic" : "Заблокирована"
    );
    for (const value of [issue.field_path, issue.message, issue.remediation])
      await expect(row.getByText(value, { exact: true })).toBeVisible();
  }
  const review = preview.getByRole("checkbox");
  const save = preview.getByRole("button", { name: "Сохранить черновик" });
  await expect(preview.getByRole("alert")).toContainText("исправьте заблокированные операции");
  await expect(review).toBeDisabled();
  await expect(save).toBeDisabled();
  const capture = process.env.KOSMORA_CAPTURE_COMPAT_FILE;
  const desktop = page.viewportSize();
  for (const narrow of [false, true]) {
    if (narrow) await page.setViewportSize({ width: 375, height: 812 });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(Array.from(document.images, (image) => image.decode()));
    });
    expect(await preview.evaluate((panel) => panel.scrollWidth <= panel.clientWidth)).toBe(true);
    if (capture)
      await preview.screenshot({
        path: narrow ? capture.replace(/\.png$/iu, "") + "-narrow.png" : capture,
        animations: "disabled"
      });
  }
  if (desktop) await page.setViewportSize(desktop);
  await source.fill(corrected);
  await expect(preview).toHaveCount(0);
  await check.click();
  await expect(rows).toHaveCount(2);
  const summary = preview.locator("summary").filter({ hasText: "GET /contacts" });
  await summary.press("Enter");
  await expect(preview.locator("pre:visible")).toContainText('"kind": "bearer"');
  await expect(review).toHaveAccessibleName(/«Только просмотр» нельзя вызвать/);
  await expect(save).toBeDisabled();
  await review.check();
  await expect(save).toBeEnabled();
  await source.fill(mixed);
  await expect(preview).toHaveCount(0);
  expect(drafts).toEqual([]);
  expect(writes).toEqual([]);
});

test("owner binds nested order IDs to the declared reader and reviews the changed revision", async ({
  page
}) => {
  const project = "mapped-order-fixture";
  const base = "/api/v1/projects/" + project + "/integrations/custom";
  const post = {
    requestBody: {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            additionalProperties: false,
            properties: { quantity: { type: "integer" } }
          }
        }
      }
    }
  };
  const get = {
    parameters: [{ name: "orderId", in: "path", required: true, schema: { type: "string" } }]
  };
  const paths = { "/orders": { post }, "/orders/{orderId}": { get } };
  const spec = { openapi: "3.0.3", paths };
  const mapping = { parameter: "orderId", created_id: "data.id", read_id: "result.orderId" };
  const previous = {
    connector_id: "orders",
    base_url: "https://api.example.com",
    draft_sha256: "a".repeat(64),
    operations: [
      {
        id: "op_post",
        method: "POST",
        path: "/orders",
        parameters: [],
        body: { fields: [{ name: "quantity" }] },
        exact_auth: { kind: "none" }
      },
      {
        id: "op_get",
        method: "GET",
        path: "/orders/{orderId}",
        parameters: get.parameters,
        body: null,
        exact_auth: { kind: "none" }
      }
    ],
    skipped: [],
    execution_enabled: false
  };
  const after = {
    ...previous,
    draft_sha256: "b".repeat(64),
    operations: [{ ...previous.operations[0], record_readback: mapping }, previous.operations[1]]
  };
  let previews = 0;
  let writes = 0;
  let stale = true;
  const unexpected: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === base && req.method() === "GET")
      return route.fulfill({
        json: {
          items: [
            {
              connector_id: "orders",
              revision: writes + 1,
              state: "draft",
              draft_sha256: writes ? after.draft_sha256 : previous.draft_sha256
            }
          ]
        }
      });
    if (path === base + "/orders" && req.method() === "GET")
      return route.fulfill({ json: { revision: 1, state: "draft", draft: previous } });
    if (path === base + "/preview" && req.method() === "POST") {
      const doc = JSON.parse(req.postDataJSON().document);
      const configured = doc.paths["/orders"].post["x-kosmora-readback"];
      expect(doc).toEqual(
        configured
          ? {
              ...spec,
              paths: { ...paths, "/orders": { post: { ...post, "x-kosmora-readback": mapping } } }
            }
          : spec
      );
      previews++;
      return route.fulfill({
        json: {
          ...(configured && !stale ? after : previous),
          record_readers: [
            { operation_id: "op_post", read_operation_id: "op_get", parameter: "orderId" }
          ],
          compatibility: { can_save: true, issues: [] }
        }
      });
    }
    if (path === base + "/orders" && req.method() === "PUT") {
      expect(req.postDataJSON()).toMatchObject({
        expected_revision: 1,
        reviewed_draft_sha256: after.draft_sha256
      });
      expect(
        JSON.parse(req.postDataJSON().document).paths["/orders"].post["x-kosmora-readback"]
      ).toEqual(mapping);
      writes++;
      return route.fulfill({ json: { revision: 2, state: "draft", draft: after } });
    }
    if (req.method() !== "GET") unexpected.push(req.method() + " " + path);
    if (path.endsWith("/custom-mode"))
      return route.fulfill({ json: { grants: [], proposals: [], execution_enabled: false } });
    if (path.endsWith("/custom-readiness"))
      return route.fulfill({ json: { wiring: { http: false } } });
    return route.fulfill({ json: { items: [], available: false } });
  });
  await page.goto("/custom-integrations/" + project);
  await page.getByLabel("Идентификатор").fill("orders");
  await page.getByLabel("Базовый HTTPS URL").fill(previous.base_url);
  const source = page.getByLabel("JSON спецификации");
  await source.fill(JSON.stringify(spec));
  await page.getByRole("button", { name: "Проверить спецификацию" }).click();
  const preview = page.getByRole("region", { name: "Предпросмотр" });
  const review = preview.getByRole("checkbox");
  const save = preview.getByRole("button", { name: "Сохранить черновик" });
  const panel = preview.getByRole("region", { name: "Сверка /orders" });
  await review.check();
  await panel.getByRole("button", { name: "Настроить сверку" }).click();
  await expect(review).not.toBeChecked();
  await expect(review).toBeDisabled();
  await expect(save).toBeDisabled();
  const check = panel.getByRole("button", { name: "Проверить схему" });
  const created = panel.getByLabel("ID в ответе на создание");
  await created.fill("rows[0].id");
  await expect(check).toBeDisabled();
  await expect(panel.getByRole("alert")).toBeVisible();
  expect(previews).toBe(1);
  await created.fill(mapping.created_id);
  await panel.getByLabel("ID в ответе на чтение").fill(mapping.read_id);
  await expect(panel).toContainText("GET /orders/{orderId}");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1050 });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    expect(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (process.env.KOSMORA_CAPTURE_IMPORT)
      await preview.screenshot({
        path: process.env.KOSMORA_CAPTURE_IMPORT + "/readback-" + width + ".png",
        animations: "disabled"
      });
  }
  await check.click();
  await expect(page.getByText(/Действие не завершено/)).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(source).toHaveValue(JSON.stringify(spec));
  stale = false;
  await check.click();
  await expect(preview.getByText(/сверка записи/)).toBeVisible();
  await expect(review).not.toBeChecked();
  await expect(save).toBeDisabled();
  const edit = panel.getByRole("button", { name: "Изменить сверку" });
  await edit.click();
  await expect(created).toHaveValue(mapping.created_id);
  await panel.getByRole("button", { name: "Убрать сверку" }).click();
  await expect(source).toHaveValue(JSON.stringify(spec));
  await panel.getByRole("button", { name: "Настроить сверку" }).click();
  await created.fill(mapping.created_id);
  await panel.getByLabel("ID в ответе на чтение").fill(mapping.read_id);
  await check.click();
  await expect(review).toBeEnabled();
  expect(writes).toBe(0);
  await review.check();
  await save.click();
  await expect(preview).toHaveCount(0);
  expect(writes).toBe(1);
  expect(previews).toBe(5);
  expect(unexpected).toEqual([]);
});

test("local API persists the owner mapping and reimports the downloaded package without a grant", async ({
  page,
  request
}) => {
  const project = randomUUID();
  const created = await request.post("/api/v1/projects/empty", {
    data: { title: "Сверка заказов", client_project_id: project }
  });
  expect(created.status()).toBe(201);
  const schema = {
    openapi: "3.0.3",
    info: { title: "Order verification fixture", version: "1.0" },
    paths: {
      "/orders": {
        post: {
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  additionalProperties: false,
                  required: ["quantity"],
                  properties: { quantity: { type: "integer" } }
                }
              }
            }
          },
          responses: { "201": { description: "Created" } }
        }
      },
      "/orders/{orderId}": {
        get: {
          parameters: [{ name: "orderId", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Order" } }
        }
      }
    }
  };
  const expected = { parameter: "orderId", created_id: "data.id", read_id: "result.orderId" };
  const base = "/api/v1/projects/" + project + "/integrations/custom";
  const methods: string[] = [];
  const recipient = randomUUID();
  const otherBase = "/api/v1/projects/" + recipient + "/integrations/custom";
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (req.method() === "GET") return;
    if (url.pathname.startsWith(base))
      methods.push(req.method() + " " + url.pathname.slice(base.length));
    if (url.pathname.startsWith(otherBase))
      methods.push(req.method() + " recipient" + url.pathname.slice(otherBase.length));
  });
  await page.goto("/custom-integrations/" + project);
  const form = page.getByRole("region", { name: "Новый коннектор" });
  await form.getByLabel("Идентификатор").fill("orders");
  await form.getByLabel("Базовый HTTPS URL").fill("https://api.example.com");
  await form.getByLabel("JSON спецификации").fill(JSON.stringify(schema));
  const preview = page.getByRole("region", { name: "Предпросмотр" });
  const check = page.waitForResponse((r) => r.url().endsWith(base + "/preview"));
  await form.getByRole("button", { name: "Проверить спецификацию" }).click();
  expect((await check).status()).toBe(200);
  await preview.getByRole("button", { name: "Настроить сверку" }).click();
  await preview.getByLabel("ID в ответе на создание").fill(expected.created_id);
  await preview.getByLabel("ID в ответе на чтение").fill(expected.read_id);
  await preview.getByRole("button", { name: "Проверить схему" }).click();
  await expect(preview.getByText(/Сверка ID/)).toContainText(
    "data.id → {orderId} → result.orderId"
  );
  await preview.getByRole("checkbox").check();
  await preview.getByRole("button", { name: "Сохранить черновик" }).click();
  const library = page.getByRole("region", { name: "Библиотека интеграций" });
  await expect(library.getByText("orders · v1 · черновик")).toBeVisible();
  await page.reload();
  await library.getByRole("button", { name: "Открыть", exact: true }).click();
  const saved = JSON.parse(await library.locator("pre").innerText());
  expect(saved).toMatchObject({
    connector_id: "orders",
    execution_enabled: false,
    operations: [
      { method: "POST", record_readback: expected },
      { method: "GET", path: "/orders/{orderId}" }
    ]
  });
  expect(saved).not.toHaveProperty("record_readers");
  page.once("dialog", (dialog) => dialog.accept());
  const pending = page.waitForEvent("download");
  await library.getByRole("button", { name: "Экспорт пакета" }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe("orders.kosmora.json");
  const packagePath = await download.path();
  const raw = await readFile(packagePath, "utf8");
  const portable = JSON.parse(raw);
  expect(portable.executable).toBe(false);
  expect(JSON.parse(portable.document).paths["/orders"].post["x-kosmora-readback"]).toEqual(
    expected
  );
  const second = await request.post("/api/v1/projects/empty", {
    data: { title: "Другой проект", client_project_id: recipient }
  });
  expect(second.status()).toBe(201);
  await page.goto("/custom-integrations/" + recipient);
  await expect(library.getByText("Пока нет черновиков.")).toBeVisible();
  await form.getByLabel("Источник").selectOption("portable");
  await form.getByLabel("JSON пакета").fill(raw);
  await form.getByRole("button", { name: "Проверить пакет" }).click();
  await expect(preview.getByText(/Сверка ID/)).toContainText(
    "data.id → {orderId} → result.orderId"
  );
  await expect(preview.getByRole("checkbox")).not.toBeChecked();
  await expect(preview.getByRole("button", { name: "Сохранить черновик" })).toBeDisabled();
  await preview.getByRole("checkbox").check();
  await preview.getByRole("button", { name: "Сохранить черновик" }).click();
  await expect(library.getByText("orders · v1 · черновик")).toBeVisible();
  const imported = JSON.parse(await library.locator("pre").innerText());
  expect(imported).toMatchObject({
    operations: saved.operations,
    execution_enabled: false,
    credentials_imported: false
  });
  expect(methods).toEqual([
    "POST /preview",
    "POST /preview",
    "PUT /orders",
    "POST recipient/portable-preview",
    "PUT recipient/orders"
  ]);
  if (process.env.KOSMORA_CAPTURE_IMPORT) {
    await mkdir(process.env.KOSMORA_CAPTURE_IMPORT, { recursive: true });
    await download.saveAs(process.env.KOSMORA_CAPTURE_IMPORT + "/orders.kosmora.json");
  }
});

test("custom API infers a nested request locally and sends only a schema for review", async ({
  page
}) => {
  const requests: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() !== "GET") requests.push(req.postData() ?? "");
    if (path.endsWith("/custom-mode"))
      return route.fulfill({ json: { grants: [], proposals: [], execution_enabled: false } });
    if (path.endsWith("/custom-readiness"))
      return route.fulfill({ json: { wiring: { http: false } } });
    if (path.endsWith("/custom/preview"))
      return route.fulfill({
        json: {
          connector_id: "orders",
          base_url: "https://api.example.com",
          draft_sha256: "a".repeat(64),
          operations: [
            {
              id: "op_1",
              method: "POST",
              path: "/orders",
              exact_auth: { kind: "none" },
              parameters: [],
              body: null
            }
          ],
          skipped: [],
          compatibility: { can_save: true, issues: [] },
          execution_enabled: false
        }
      });
    return route.fulfill({ json: { items: [], available: false } });
  });
  await page.goto("/custom-integrations/quick-fixture");
  const quick = page.getByRole("region", { name: "Быстрая настройка" });
  await quick.getByRole("button", { name: /Свой сервис/ }).click();
  await quick.getByLabel("Имя подключения").fill("orders");
  await quick.getByLabel("Адрес API").fill("https://api.example.com");
  await quick.getByLabel("Метод 1").selectOption("POST");
  await quick.getByLabel("Путь 1").fill("/orders");
  const body = quick.getByLabel("Поля JSON 1");
  await body.fill('{"items":[]}');
  await quick.getByText("Проверить действия").click();
  await expect(quick.getByRole("alert")).toContainText("один пример");
  expect(requests).toHaveLength(0);
  await body.fill('{"items":[{"sku":"local-sample","quantity":1729}]}');
  await quick.getByText("Проверить действия").click();
  await expect(page.getByText(/Предпросмотр — orders/)).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0]).not.toMatch(/local-sample|1729/);
  const doc = JSON.parse(JSON.parse(requests[0]!).document);
  expect(
    doc.paths["/orders"].post.requestBody.content["application/json"].schema.properties.items
  ).toMatchObject({
    type: "array",
    items: {
      type: "object",
      required: ["quantity", "sku"],
      properties: { sku: { type: "string" }, quantity: { type: "integer" } }
    }
  });
  await body.fill('{"other":1}');
  await expect(page.getByText(/Предпросмотр — orders/)).toHaveCount(0);
});

test("owner opts in to a fixed GitLab account check and can resume or revoke it", async ({
  page
}) => {
  const project = "identity-fixture";
  const base = "/api/v1/projects/" + project + "/integrations/custom";
  const connector = base + "/gl-724";
  const draft = {
    connector_id: "gl-724",
    base_url: "https://gitlab.com/api/v4/projects/724",
    draft_sha256: "a".repeat(64),
    operations: [
      {
        id: "op_" + "b".repeat(24),
        method: "POST",
        path: "/issues",
        parameters: [],
        body: null,
        exact_auth: { kind: "bearer" }
      }
    ],
    skipped: []
  };
  const generation = "f0000003-0000-4000-8000-000000000003";
  let connected = false,
    checks = 0;
  const status = () =>
    connected
      ? {
          connected: true,
          grant: {
            check_account: true,
            generation,
            operations: [draft.operations[0]!.id],
            revision: 1,
            calls_admitted: checks === 2 ? 1 : 0,
            max_calls: 3
          },
          account_check: {
            provider: "GitLab",
            status: ["UNVERIFIED", "WAITING_CONFIRMATION", "VERIFIED"][checks],
            ...(checks === 1 ? { confirmation_id: "check-1" } : {}),
            ...(checks === 2
              ? { account: { provider: "GitLab", login: "sample-user", id: 81 } }
              : {})
          }
        }
      : { connected: false, grant: null };
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    const send = (json: object) => route.fulfill({ json });
    if (path.endsWith("custom-readiness")) return send({ wiring: { http: true } });
    if (path === base + "-mode") return send({ grants: [], proposals: [] });
    if (path === base)
      return send({ items: [{ connector_id: "gl-724", revision: 1, state: "draft" }] });
    if (path === connector) return send({ revision: 1, state: "draft", draft });
    if (path === connector + "/grant") {
      if (req.method() === "POST") {
        expect(req.postDataJSON()).toMatchObject({ check_account: true, max_calls: 3 });
        connected = true;
      }
      return send(status());
    }
    if (path === connector + "/grant/account") {
      expect(req.headers()["x-kosmora-integration-consent"]).toBe("explicit");
      expect(req.postDataJSON()).toEqual({ revision: 1, generation, provider: "GitLab" });
      checks++;
      return send({ ok: true });
    }
    if (path === connector + "/grant/revoke") {
      connected = false;
      return send({ connected: false });
    }
    return send({ available: false, items: [] });
  });
  const open = () =>
    page
      .getByRole("region", { name: "Библиотека интеграций" })
      .getByRole("button", { name: "Открыть", exact: true })
      .click();
  await page.goto("/custom-integrations/" + project);
  await open();
  const grant = page.getByRole("region", { name: "Доступ к внешнему API" });
  await grant.getByLabel("Операция API").selectOption(draft.operations[0]!.id);
  const opt = grant.getByLabel(/Проверить аккаунт GitLab/);
  await expect(opt).not.toBeChecked();
  await grant.getByLabel(/Ключ или токен/).fill("synthetic-value");
  await grant.getByLabel(/Разрешаю указанный доступ/).check();
  await opt.check();
  await expect(grant.getByLabel(/Разрешаю указанный доступ/)).not.toBeChecked();
  await grant.getByLabel(/Лимит попыток/).fill("3");
  await grant.getByLabel(/Разрешаю указанный доступ/).check();
  await grant.getByRole("button", { name: "Выдать ограниченный доступ" }).click();
  const account = grant.getByRole("region", { name: "Проверка аккаунта" });
  await expect(account).toContainText("https://gitlab.com/api/v4/user");
  expect(checks).toBe(0);
  await account.getByRole("button", { name: "Запросить проверку аккаунта" }).click();
  await expect(account.getByRole("link")).toHaveAttribute(
    "href",
    "/control-center?project=" + project + "#confirmation-check-1"
  );
  await page.reload();
  await open();
  await account.getByRole("button", { name: "Продолжить проверку аккаунта" }).click();
  await expect(account).toContainText("@sample-user");
  await expect(account).toContainText("ID 81");
  await expect(grant).not.toContainText("synthetic-value");
  expect(checks).toBe(2);
  if (process.env.KOSMORA_CAPTURE_ACCOUNT)
    await account.screenshot({ path: process.env.KOSMORA_CAPTURE_ACCOUNT });
  page.once("dialog", (dialog) => dialog.accept());
  await grant.getByRole("button", { name: "Отозвать внешний доступ" }).click();
  await expect(account).toHaveCount(0);
});

test("GitLab preset uses only the chosen project and starts read-only", async ({ page }) => {
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/custom-mode"))
      return route.fulfill({ json: { grants: [], proposals: [], execution_enabled: false } });
    if (path.endsWith("/custom-readiness"))
      return route.fulfill({ json: { wiring: { http: false } } });
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: { items: [], available: false } });
  });
  await page.goto("/custom-integrations/quick-fixture?preset=gitlab&access=write&project=7");
  const quick = page.getByRole("region", { name: "Быстрая настройка" });
  const project = quick.getByLabel("ID проекта GitLab.com");
  await expect(project).toHaveValue("");
  await expect(quick.getByLabel("Доступ к проекту GitLab")).toHaveValue("public");
  await project.fill("42/other");
  await quick.getByText("Проверить действия").click();
  await expect(quick.getByRole("alert")).toContainText("числовой ID");
  await quick.getByLabel("Доступ к проекту GitLab").selectOption("write");
  await expect(quick.getByText(/Список исполнителей заменяет/)).toBeVisible();
  await quick.getByRole("button", { name: /GitHub/ }).click();
  await expect(quick.getByLabel("Доступ к репозиторию")).toHaveValue("public");
});

test("quick connection checks the repository and keeps unavailable credentials out of the form", async ({
  page
}) => {
  let actions = 0;
  const base = "/api/v1/projects/quick-fixture/integrations/custom";
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith("/custom-mode"))
      return route.fulfill({ json: { grants: [], proposals: [], execution_enabled: false } });
    if (path.endsWith("/custom-readiness"))
      return route.fulfill({ json: { wiring: { http: false } } });
    if (path === base + "/preview") {
      const input = req.postDataJSON();
      const doc = JSON.parse(input.document);
      expect(input.base_url).toBe("https://api.github.com/repos/acme/demo");
      expect(doc.paths["/contents/src/ui/{file}"].put).toBeDefined();
      const operations = Object.entries(doc.paths).flatMap(([key, methods]) =>
        Object.keys(methods as object).map((method) => ({
          id: "op_" + ++actions,
          path: key,
          method: method.toUpperCase(),
          exact_auth: { kind: "bearer" },
          parameters: [],
          body: null
        }))
      );
      return route.fulfill({
        json: {
          connector_id: input.connector_id,
          base_url: input.base_url,
          draft_sha256: "a".repeat(64),
          operations,
          skipped: [],
          compatibility: { can_save: true, issues: [] },
          execution_enabled: false
        }
      });
    }
    expect(req.method()).toBe("GET");
    return route.fulfill({ json: { items: [], available: false } });
  });
  await page.goto("/custom-integrations/quick-fixture");
  await expect(page.getByText(/Внешние вызовы из конструктора отключены/)).toBeVisible();
  const quick = page.getByRole("region", { name: "Быстрая настройка" });
  await quick.getByRole("button", { name: /GitHub/ }).click();
  await quick.getByLabel("Репозиторий GitHub").fill("acme/demo");
  await quick.getByLabel(/Папка для операций/).fill("src/ui");
  await quick.getByLabel("Доступ к репозиторию").selectOption("write");
  await quick.getByText("Проверить действия").click();
  await expect(page.getByText(/Предпросмотр — gh-acme-demo/)).toBeVisible();
  expect(actions).toBe(31);
  await expect(page.getByLabel("Ключ или токен")).toHaveCount(0);
  await quick.getByLabel("Репозиторий GitHub").fill("acme/other");
  await expect(page.getByText(/Предпросмотр — gh-acme-demo/)).toHaveCount(0);
});
