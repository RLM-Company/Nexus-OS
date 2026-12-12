import { expect, test } from "@playwright/test";

test("custom connector import previews locally, requires review and saves a scoped revision", async ({ page }) => {
  const project = "builder-fixture";
  const base = "/api/v1/projects/" + project + "/integrations/custom";
  const document = JSON.stringify({ openapi: "3.0.3", paths: { "/contacts": { get: {} } } });
  const digest = "a".repeat(64);
  const draft = {
    connector_id: "crm",
    base_url: "https://api.example.com",
    draft_sha256: digest,
    operations: [{ id: "op_" + "b".repeat(24), method: "GET", path: "/contacts", exact_auth: { kind: "none" }, parameters: [], body: null }],
    skipped: [],
    execution_enabled: false
  };
  let saved = false;
  let writes = 0;
  await page.route("**" + base + "**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === base && req.method() === "GET") {
      return route.fulfill({ json: { items: saved ? [{ connector_id: "crm", revision: 1, state: "draft", draft_sha256: digest }] : [] } });
    }
    if (path === base + "/builder" && req.method() === "GET")
      return route.fulfill({ json: { available: false } });
    if (path === base + "/preview" && req.method() === "POST") {
      expect(req.postDataJSON()).toEqual({ connector_id: "crm", base_url: "https://api.example.com", document });
      return route.fulfill({ json: draft });
    }
    if (path === base + "/crm" && req.method() === "PUT") {
      writes++;
      expect(req.postDataJSON()).toEqual({ expected_revision: 0, reviewed_draft_sha256: digest, base_url: "https://api.example.com", document });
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
  await expect(page.getByText("Черновик сохранён. Выполнение внешних запросов не включено.")).toBeVisible();
});
