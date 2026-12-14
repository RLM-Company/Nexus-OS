import { expect, test } from "@playwright/test";

test("custom connector import previews locally, requires review and saves a scoped revision", async ({
  page
}) => {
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
      return route.fulfill({ json: draft });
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
