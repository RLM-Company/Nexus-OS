import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { GeneralChatMessageAcceptedResponse } from "@cosmora/contracts";

async function createChat(page: Page, request: APIRequestContext, message: string) {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  const project = randomUUID();
  const created = await request.post("/api/v1/projects/empty", {
    data: { title: "Тестовый проект", client_project_id: project }
  });
  expect(created.status()).toBe(201);
  const chat = await request.post("/api/v1/chats", {
    data: { initial_message: message, client_message_id: randomUUID(), project_id: project }
  });
  expect(chat.status()).toBe(201);
  const first = (await chat.json()) as GeneralChatMessageAcceptedResponse;
  await request.get(first.stream_url);
  return { project, first };
}

test("a single POST without readback recovers a lost reply and never replays on reload", async ({
  page,
  request
}) => {
  const { project, first } = await createChat(page, request, "Создай контакт после проверки");
  const base = "/api/v1/projects/" + project + "/integrations/custom";
  const entry = {
    connector_id: "crm",
    mode: "chat",
    subject_id: "",
    proposal_id: first.run_id,
    generation: randomUUID(),
    operation_id: "add-contact",
    variant_count: 1
  };
  const detail = base + "-mode/proposals/" + entry.generation + "/" + entry.proposal_id;
  const plan = { method: "POST", url: "https://api.example.com/contacts" };
  const grant = randomUUID();
  const digest = "d".repeat(64);
  let stale = true;
  let attempts = 0;
  let writes = 0;
  await page.route("**" + base + "**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const send = (json: object) => route.fulfill({ json });
    if (path === base + "-mode") return send({ grants: [], proposals: [entry] });
    if (path === detail)
      return send({
        ...entry,
        project_id: stale ? "another-project" : project,
        project_title: stale ? "Чужой проект" : "Проект CRM",
        revision: 1,
        execution_authorized: false,
        plan,
        ...(writes ? { decision: { variant: "single", status: "SUCCEEDED" } } : {})
      });
    if (path === base + "/crm/grant")
      return send({ grant: { generation: grant, revision: 1, operations: [entry.operation_id] } });
    if (path === detail + "/execution-preview")
      return send({
        request_id: entry.proposal_id,
        grant_generation: grant,
        proposal_generation: entry.generation,
        reviewed_plan_sha256: digest,
        plan
      });
    if (path === detail + "/execute") {
      attempts++;
      expect(req.postDataJSON()).toEqual({ grant_generation: grant, reviewed_plan_sha256: digest });
      if (attempts === 1) return send({ status: "WAITING_CONFIRMATION", confirmation_id: "one" });
      writes++;
      return route.abort("failed");
    }
    throw Error("Unexpected request " + path);
  });
  const open = page.getByText("Проверить предложение · crm", { exact: true });
  const panel = page.getByRole("region", { name: "Подтверждённое исполнение предложения" });
  await page.goto("/?chat=" + first.chat.id);
  await open.click();
  await expect(page.getByText(/Предложение недоступно/)).toBeVisible();
  await expect(page.getByText(/Чужой проект/)).toHaveCount(0);
  await expect(panel).toHaveCount(0);
  stale = false;
  await page.reload();
  await open.click();
  await expect(panel.getByText("Проект CRM")).toBeVisible();
  const prepare = panel.getByRole("button", { name: "Проверить внешний план" });
  await prepare.click();
  const consent = panel.getByLabel(/Проверил точный план/);
  await consent.check();
  await panel.getByRole("button", { name: "Запросить подтверждение операции" }).click();
  await expect(panel.getByText(/Ожидается подтверждение/)).toBeVisible();
  await consent.check();
  await panel.getByRole("button", { name: "Продолжить после подтверждения" }).click();
  await expect(panel.getByText(/Не создавайте новое предложение/)).toBeVisible();
  await page.reload();
  await open.click();
  await expect(panel.getByText(/Запрос уже отправлен/)).toBeVisible();
  await expect(prepare).toBeDisabled();
  await expect(consent).toHaveCount(0);
  expect({ attempts, writes }).toEqual({ attempts: 2, writes: 1 });
});

for (const flow of ["unprotected", "protected", "late", "early", "busy"] as const)
  test(
    flow === "early"
      ? "chat discards a stale read preview when the write was rejected before opening it"
      : flow === "busy"
        ? "chat preserves a manually retryable read while the connector is busy"
        : flow === "late"
          ? "chat discards a late read when the write is rejected and reopens the conflict"
          : flow === "protected"
            ? "chat locks a reviewed record version and refuses a stale write after reload"
            : "chat compares two plans without a write, invalidates stale consent and sends only the selected variant",
    async ({ page, request }) => {
      const guarded = flow === "protected";
      const { project, first } = await createChat(page, request, "Сравни два варианта заказа A1");
      const base = "/api/v1/projects/" + project + "/integrations/custom";
      const generation = randomUUID(),
        grant = randomUUID();
      const entry = {
        mode: "chat",
        connector_id: "warehouse",
        proposal_id: first.run_id,
        subject_id: "",
        generation,
        operation_id: "update",
        variant_count: 2
      };
      const detail = base + "-mode/proposals/" + generation + "/" + entry.proposal_id;
      const plan = (quantity: number) => ({
        method: "PATCH",
        url: "https://api.example.com/orders/A1",
        body: JSON.stringify({
          quantity,
          assignee: quantity === 5 ? "Анна" : "Иван",
          product: "A1"
        })
      });
      const digest = "d".repeat(64);
      const readDigest = "f".repeat(64);
      const snapshotDigest = "c".repeat(64);
      const guardedDigest = "b".repeat(64);
      const conflictDigest = "9".repeat(64);
      const conflictSummary = {
        status: "EXECUTED",
        receipt: { readback: { state: "different", different: 1, missing: 0 } },
        response_comparison: { state: "different", different: ["quantity"], missing: [] }
      };
      let captures = 0;
      let checks = 0;
      let readPlans = 0;
      let opens = 0,
        dispatch = 0,
        previews = 0;
      await page.route("**" + base + "**", async (route) => {
        const req = route.request(),
          path = new URL(req.url()).pathname;
        if (path === base + "-mode")
          return route.fulfill({
            json: {
              grants: [],
              proposals: [
                entry,
                { ...entry, mode: "stars", connector_id: "wrong-mode" },
                { ...entry, proposal_id: randomUUID(), connector_id: "wrong-chat" }
              ]
            }
          });
        if (path === detail) {
          opens++;
          return route.fulfill({
            json: {
              ...entry,
              project_id: project,
              project_title: guarded ? "Поставки-" + "А".repeat(145) : "Тестовый проект",
              revision: 1,
              execution_authorized: false,
              readback_operation_id: "get-order",
              ...(guarded && checks
                ? { conflict_check: checks === 1 ? { status: "READY" } : conflictSummary }
                : {}),
              ...(captures === 2
                ? { snapshot: { status: "SUCCEEDED", version_available: true } }
                : {}),
              ...(flow === "late" || flow === "early" || flow === "busy"
                ? {
                    decision: {
                      variant: "alternative",
                      status:
                        flow === "busy"
                          ? "SUCCEEDED"
                          : (flow === "early" ? readPlans > 0 : checks === 2)
                            ? "VERSION_CONFLICT"
                            : "RESERVED"
                    }
                  }
                : dispatch
                  ? {
                      decision: {
                        variant: "alternative",
                        status:
                          dispatch === 1 ? "READY" : guarded ? "VERSION_CONFLICT" : "SUCCEEDED"
                      }
                    }
                  : {}),
              plan: plan(5),
              alternative_plan: plan(8)
            }
          });
        }
        if (path === base + "/warehouse/grant")
          return route.fulfill({
            json: { grant: { generation: grant, revision: 1, operations: ["update", "get-order"] } }
          });
        if (path === detail + "/snapshot-preview") {
          expect(req.postDataJSON()).toEqual({ grant_generation: grant });
          return route.fulfill({
            json: {
              snapshot: true,
              request_id: first.run_id,
              proposal_generation: generation,
              grant_generation: grant,
              reviewed_plan_sha256: snapshotDigest,
              plan: { method: "GET", url: plan(8).url }
            }
          });
        }
        if (path === detail + "/snapshot") {
          expect(req.postDataJSON()).toEqual({
            grant_generation: grant,
            reviewed_plan_sha256: snapshotDigest
          });
          captures++;
          return route.fulfill({
            json:
              captures === 1
                ? { status: "WAITING_CONFIRMATION", confirmation_id: "version-read" }
                : {
                    status: "EXECUTED",
                    version_available: true,
                    before: { quantity: 3, assignee: "Нина" }
                  }
          });
        }
        if (path === detail + (guarded ? "/conflict-preview" : "/readback-preview")) {
          expect(req.postDataJSON()).toEqual({ grant_generation: grant });
          readPlans++;
          if (flow === "early" || (flow === "busy" && readPlans === 1)) {
            return route.fulfill({
              status: 409,
              json: {
                error: {
                  code: flow === "early" ? "CUSTOM_READBACK_NOT_READY" : "CUSTOM_CONCURRENCY_LIMIT"
                }
              }
            });
          }
          if (guarded) expect(dispatch).toBe(2);
          return route.fulfill({
            json: {
              ...(guarded ? { conflict_check: true } : {}),
              variant: "alternative",
              plan: { method: "GET", url: plan(8).url },
              request_id: first.run_id,
              reviewed_plan_sha256: guarded ? conflictDigest : readDigest,
              grant_generation: grant,
              proposal_generation: generation
            }
          });
        }
        if (path === detail + (guarded ? "/conflict" : "/readback")) {
          checks++;
          expect(req.postDataJSON()).toEqual({
            grant_generation: grant,
            reviewed_plan_sha256: guarded ? conflictDigest : readDigest
          });
          if (flow === "busy" && checks === 2)
            return route.fulfill({
              status: 409,
              json: { error: { code: "CUSTOM_CONCURRENCY_LIMIT" } }
            });
          if (flow === "late" && checks === 2)
            return route.fulfill({
              status: 409,
              json: { error: { code: "CUSTOM_READBACK_NOT_READY" } }
            });
          return route.fulfill({
            json:
              checks === 1
                ? { status: "WAITING_CONFIRMATION", confirmation_id: "order-read" }
                : guarded
                  ? conflictSummary
                  : {
                      status: "EXECUTED",
                      receipt: { readback: { state: "partial", missing: 1, different: 0 } },
                      response_comparison: {
                        state: "partial",
                        missing: ["assignee"],
                        different: []
                      }
                    }
          });
        }
        if (path === detail + "/execution-preview") {
          previews++;
          const { variant } = req.postDataJSON() as { variant: string };
          expect(req.postDataJSON()).toEqual({ variant, grant_generation: grant });
          return route.fulfill({
            json: {
              variant,
              plan: plan(variant === "primary" || previews === 2 ? 5 : 8),
              reviewed_plan_sha256: captures === 2 ? guardedDigest : digest,
              protected_write: captures === 2,
              request_id: first.run_id,
              grant_generation: grant,
              proposal_generation: generation
            }
          });
        }
        if (path === detail + "/execute") {
          expect(req.postDataJSON()).toEqual({
            variant: "alternative",
            grant_generation: grant,
            reviewed_plan_sha256: guarded ? guardedDigest : digest
          });
          dispatch++;
          return route.fulfill({
            json:
              dispatch === 1
                ? { status: "WAITING_CONFIRMATION", confirmation_id: "order-fixture" }
                : guarded
                  ? { status: "VERSION_CONFLICT" }
                  : {
                      status: "EXECUTED",
                      response_comparison: {
                        state: "different",
                        different: ["quantity"],
                        missing: ["assignee"]
                      }
                    }
          });
        }
        return route.fulfill({ status: 404, json: {} });
      });
      await page.goto("/?chat=" + first.chat.id);
      const open = page.getByText("Сравнить два варианта · warehouse", { exact: true });
      await expect(open).toBeVisible();
      await expect(page.getByText(/wrong-mode|wrong-chat/)).toHaveCount(0);
      expect(opens).toBe(0);
      await open.click();
      const panel = page.getByRole("region", { name: "Подтверждённое исполнение предложения" });
      const origin = panel.locator("dl", { hasText: "Инициатор" });
      await expect(origin).toContainText(
        guarded ? "Поставки-" + "А".repeat(145) : "Тестовый проект"
      );
      await expect(origin).toContainText("Чат Kosmora");
      await expect(origin).toContainText("api.example.com");
      await expect(panel.getByRole("row", { name: "quantity 5 8" })).toBeVisible();
      if (flow === "busy") {
        const prepareRead = panel.getByRole("button", { name: "Сверить сохранённые поля" });
        const resume = panel.getByRole("button", { name: "Продолжить сверку" });
        const busy = panel.getByText(/Слишком много одновременных запросов/);
        await prepareRead.click();
        await expect(busy).toBeVisible({ timeout: 5000 });
        expect({ readPlans, checks, dispatch }).toEqual({ readPlans: 1, checks: 0, dispatch: 0 });
        await prepareRead.click();
        await panel.getByRole("button", { name: "Запросить подтверждение чтения" }).click();
        await resume.click();
        await expect(busy).toBeVisible();
        await expect(resume).toBeEnabled();
        expect({ readPlans, checks, dispatch }).toEqual({ readPlans: 2, checks: 2, dispatch: 0 });
        await resume.click();
        await expect(panel.getByText("Запись подтверждена частично")).toBeVisible();
        await expect(busy).toHaveCount(0);
        expect({ readPlans, checks, dispatch }).toEqual({ readPlans: 2, checks: 3, dispatch: 0 });
        return;
      }
      if (flow === "late" || flow === "early") {
        await panel.getByRole("button", { name: "Сверить сохранённые поля" }).click();
        if (flow === "late") {
          await panel.getByRole("button", { name: "Запросить подтверждение чтения" }).click();
          await panel.getByRole("button", { name: "Продолжить сверку" }).click();
        }
        await expect(panel.getByText(/Закройте и заново откройте предложение/)).toBeVisible();
        await expect(
          panel.getByRole("button", {
            name: /Сверить сохранённые поля|Продолжить сверку|Повторить только чтение/
          })
        ).toHaveCount(0);
        await open.click();
        await expect(panel).toHaveCount(0);
        await open.click();
        await expect(panel.getByRole("alert")).toContainText("Сервис отклонил запись");
        await expect(panel.getByRole("button", { name: "Сверить актуальные поля" })).toBeVisible();
        expect(checks).toBe(flow === "late" ? 2 : 0);
        expect(readPlans).toBe(1);
        expect(dispatch).toBe(0);
        return;
      }
      const a = panel.getByRole("radio", { name: "Вариант А" }),
        b = panel.getByRole("radio", { name: "Вариант Б" });
      const prepare = panel.getByRole("button", { name: "Проверить внешний план" });
      const consent = panel.getByLabel(/Проверил точный план/);
      await expect(prepare).toBeDisabled();
      await a.check();
      if (!guarded && process.env.KOSMORA_CAPTURE_FILE)
        await panel.screenshot({ path: process.env.KOSMORA_CAPTURE_FILE, animations: "disabled" });
      await page.setViewportSize({ width: 390, height: 1100 });
      await expect(panel).toBeVisible();
      await expect
        .poll(() => panel.evaluate((el) => el.scrollWidth - el.clientWidth))
        .toBeLessThanOrEqual(1);
      // Exercise the real composer overlap before using a taller viewport to capture the entire card.
      await page.setViewportSize({ width: 390, height: 844 });
      await prepare.click({ trial: true });
      expect(previews).toBe(0);
      if (!guarded && process.env.KOSMORA_CAPTURE_FILE) {
        await page.setViewportSize({ width: 390, height: 1580 });
        await panel.evaluate((element) =>
          element.scrollIntoView({ block: "start", behavior: "instant" })
        );
        await panel.screenshot({
          path: process.env.KOSMORA_CAPTURE_FILE.replace(/\.png$/u, "-narrow.png"),
          animations: "disabled"
        });
      }
      await page.setViewportSize({ width: 1440, height: 1100 });
      await prepare.click();
      await consent.check();
      await b.check();
      await expect(consent).toHaveCount(0);
      await prepare.click();
      await expect(panel.getByText(/План изменился/)).toBeVisible();
      await expect(consent).toHaveCount(0);
      await prepare.click();
      await expect(consent).not.toBeChecked();
      expect(dispatch).toBe(0);
      await consent.check();
      if (guarded) {
        await panel.getByRole("button", { name: "Защитить от перезаписи" }).click();
        await expect(consent).toHaveCount(0);
        await expect(prepare).toBeDisabled();
        expect(captures).toBe(0);
        await panel.getByRole("button", { name: "Запросить подтверждение версии" }).click();
        await expect(panel.getByRole("link", { name: "центре управления" })).toHaveAttribute(
          "href",
          "/control-center?project=" + project + "#confirmation-version-read"
        );
        await expect(prepare).toBeDisabled();
        await panel.getByRole("button", { name: "Продолжить проверку версии" }).click();
        await expect(panel.getByText("Версия зафиксирована")).toBeVisible();
        await expect(panel.getByText(/Нина/)).toBeVisible();
        expect(captures).toBe(2);
        expect(dispatch).toBe(0);
        if (process.env.KOSMORA_CAPTURE_VERSION_FILE)
          await panel.screenshot({
            path: process.env.KOSMORA_CAPTURE_VERSION_FILE,
            animations: "disabled"
          });
        await prepare.click();
        await expect(consent).not.toBeChecked();
        await consent.check();
      }
      await panel.getByRole("button", { name: "Запросить подтверждение операции" }).click();
      await expect(panel.getByText(/Ожидается подтверждение/)).toBeVisible();
      await expect(panel.getByRole("link", { name: "центре управления" })).toHaveAttribute(
        "href",
        "/control-center?project=" + project + "#confirmation-order-fixture"
      );
      await expect(a).toBeDisabled();
      expect(dispatch).toBe(1);
      await page.reload();
      await open.click();
      await expect(panel.getByText(/Владелец подтвердил выбор/)).toBeVisible();
      await expect(a).toBeDisabled();
      await expect(b).toBeChecked();
      await expect(consent).toHaveCount(0);
      await prepare.click();
      await expect(consent).not.toBeChecked();
      expect(dispatch).toBe(1);
      await consent.check();
      await panel.getByRole("button", { name: "Продолжить после подтверждения" }).click();
      if (guarded) {
        await expect(panel.getByRole("alert")).toContainText("Версия изменилась");
        await expect(prepare).toHaveCount(0);
        await page.reload();
        await open.click();
        await expect(panel.getByRole("alert")).toContainText("Сервис отклонил запись");
        await expect(prepare).toHaveCount(0);
        await expect(consent).toHaveCount(0);
        expect(dispatch).toBe(2);
        expect(checks).toBe(0);
        await panel.getByRole("button", { name: "Сверить актуальные поля" }).click();
        await expect(panel.getByText("GET " + plan(8).url)).toBeVisible();
        expect(checks).toBe(0);
        await panel.getByRole("button", { name: "Запросить подтверждение чтения" }).click();
        await expect(panel.getByRole("link", { name: "центре управления" })).toHaveAttribute(
          "href",
          "/control-center?project=" + project + "#confirmation-order-read"
        );
        await page.reload();
        await open.click();
        await expect(panel.getByText(/Чтение подтверждено/)).toBeVisible();
        await panel.getByRole("button", { name: "Открыть план чтения" }).click();
        expect(checks).toBe(1);
        await panel.getByRole("button", { name: "Продолжить сверку" }).click();
        await expect(panel.getByText(/Различаются поля — quantity/)).toBeVisible();
        await page.reload();
        await open.click();
        await expect(panel.getByRole("alert")).toContainText("Сервис отклонил запись");
        await expect(panel.getByText(/Различаются поля — quantity/)).toBeVisible();
        await expect(
          panel.getByRole("button", { name: /Сверить|отправить|продолжить|повторить/i })
        ).toHaveCount(0);
        await expect(panel.getByText("Зафиксирован вариант Б")).toBeVisible();
        await expect(panel.getByText(/Сравните изменения и выберите/)).toHaveCount(0);
        await panel.getByText("Текст для нового поручения").click();
        const draft = panel.getByText(/Пересмотри предложение/);
        await expect(draft).toContainText(first.run_id);
        await expect(draft).toContainText("вариант Б");
        await expect(draft).not.toContainText(/api.example.com|Иван|Анна|Нина|quantity/);
        await page.evaluate(() => {
          let blocked = true;
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
              writeText: (value: string) => {
                if (blocked) {
                  blocked = false;
                  return Promise.reject(new Error("clipboard disabled"));
                }
                document.documentElement.dataset.savedDraft = value;
                return Promise.resolve();
              }
            }
          });
        });
        const copy = panel.getByRole("button", { name: "Скопировать поручение" });
        await copy.click();
        await expect(panel.getByText(/скопируйте текст вручную/)).toBeVisible();
        await copy.click();
        await expect(panel.getByText(/Поручение скопировано/)).toBeVisible();
        expect(await page.locator("html").getAttribute("data-saved-draft")).toBe(
          await draft.textContent()
        );
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: width === 390 ? 2050 : 1480 });
          await expect
            .poll(() => panel.evaluate((el) => el.scrollWidth - el.clientWidth))
            .toBeLessThanOrEqual(1);
          if (process.env.KOSMORA_CAPTURE_FILE) {
            await panel.evaluate((el) =>
              el.scrollIntoView({ block: "start", behavior: "instant" })
            );
            await panel.screenshot({
              path: process.env.KOSMORA_CAPTURE_FILE.replace(
                /\.png$/u,
                "-conflict-" + width + ".png"
              ),
              animations: "disabled"
            });
          }
        }
        expect(checks).toBe(2);
        expect(dispatch).toBe(2);
        return;
      }
      await expect(panel.getByText("Сервис вернул другие значения")).toBeVisible();
      await expect(panel.getByText(/Расхождения по полям quantity/)).toBeVisible();
      await expect(panel.getByText(/отсутствуют поля assignee/)).toBeVisible();
      await expect(prepare).toBeDisabled();
      expect(dispatch).toBe(2);
      await open.click();
      await expect(panel).toHaveCount(0);
      await open.click();
      await expect(panel.getByText(/Запрос уже отправлен/)).toBeVisible();
      await expect(prepare).toBeDisabled();
      await expect(a).toBeDisabled();
      await expect(b).toBeChecked();
      expect(opens).toBe(3);
      await panel.getByRole("button", { name: "Сверить сохранённые поля" }).click();
      await expect(panel.getByText("GET " + plan(8).url)).toBeVisible();
      expect(checks).toBe(0);
      await panel.getByRole("button", { name: "Запросить подтверждение чтения" }).click();
      await expect(panel.getByRole("link", { name: "центре управления" })).toHaveAttribute(
        "href",
        "/control-center?project=" + project + "#confirmation-order-read"
      );
      await panel.getByRole("button", { name: "Продолжить сверку" }).click();
      await expect(panel.getByText("Запись подтверждена частично")).toBeVisible();
      await expect(panel.getByText(/Отсутствуют поля — assignee/)).toBeVisible();
      expect(checks).toBe(2);
      expect(dispatch).toBe(2);
    }
  );

for (const [provider, method] of [
  ["GitHub", "POST"],
  ["GitHub", "PATCH"],
  ["GitLab", "POST"],
  ["GitLab", "PUT"],
  ["Orders", "POST"],
  ["Nested", "POST"],
  ["Unknown", "POST"]
] as const)
  test(
    provider +
      " " +
      method +
      (provider === "Unknown"
        ? " does not guess a record ID"
        : " retries only GET and restores a partial assignment"),
    async ({ page, request }) => {
      const { project, first } = await createChat(page, request, "Проверь назначение исполнителя");
      const base = "/api/v1/projects/" + project + "/integrations/custom";
      const gitlab = provider === "GitLab";
      const nested = provider === "Nested";
      const generic = provider === "Orders" || provider === "Unknown" || nested;
      const recordId = nested ? 0 : "ORD-37";
      const name = provider.toLowerCase();
      const assignment = generic ? "assignee" : gitlab ? "assignee_ids" : "assignees";
      const account = generic ? undefined : { provider, id: 81, login: "sample-user" };
      const entry = {
        mode: "chat",
        connector_id: name,
        proposal_id: first.run_id,
        subject_id: "",
        generation: randomUUID(),
        operation_id: "write-issue",
        variant_count: 1
      };
      const detail = base + "-mode/proposals/" + entry.generation + "/" + first.run_id;
      const issues = generic
        ? "https://api.example.com/v1/orders"
        : gitlab
          ? "https://gitlab.com/api/v4/projects/724/issues"
          : "https://api.github.com/repos/acme/demo/issues";
      const create = method === "POST";
      const target = issues + (generic ? "/" + recordId : "/37");
      const plan = {
        method,
        url: create ? issues : target,
        body: JSON.stringify({ title: "Исправить поиск", [assignment]: gitlab ? [72] : ["anna"] })
      };
      const grant = randomUUID();
      const preview = {
        request_id: first.run_id,
        proposal_generation: entry.generation,
        grant_generation: grant
      };
      const number = generic
        ? provider === "Orders" || nested
          ? { created_record_id: recordId }
          : {}
        : create
          ? gitlab
            ? { gitlab_issue_iid: 37 }
            : { github_issue_number: 37 }
          : {};
      const partial = {
        status: "EXECUTED",
        receipt: {
          readback: {
            state: "partial",
            missing: create && !generic ? 0 : 1,
            different: create && !generic ? 1 : 0
          }
        },
        response_comparison: {
          state: "partial",
          different: create && !generic ? [assignment] : [],
          missing: create && !generic ? [] : [assignment]
        }
      };
      const failed = nested
        ? {
            status: "EXECUTED",
            receipt: {
              readback: {
                state: "unavailable",
                identity_unconfirmed: true,
                missing: 0,
                different: 0
              }
            }
          }
        : create
          ? { status: "FAILED" }
          : {
              status: "EXECUTED",
              receipt: { readback: { state: "unavailable", missing: 0, different: 0 } }
            };
      let writes = 0,
        checks = 0,
        previews = 0;
      const digest = () => String(previews).repeat(64);
      await page.route("**" + base + "**", async (route) => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        const send = (json: object) => route.fulfill({ json });
        if (path === base + "-mode") return send({ grants: [], proposals: [entry] });
        if (path === detail)
          return send({
            ...entry,
            project_id: project,
            project_title: "Тестовый проект",
            revision: 1,
            execution_authorized: false,
            readback_operation_id: "read-issue",
            plan,
            ...(writes === 2
              ? { decision: { variant: "single", status: "SUCCEEDED", ...number, account } }
              : {}),
            ...(checks === 1
              ? {
                  readback: create
                    ? { status: "WAITING_CONFIRMATION", confirmation_id: "read-2" }
                    : { status: "READY" }
                }
              : {}),
            ...(checks === 2
              ? { readback: failed }
              : checks === 4
                ? { readback: { ...partial, replayed: true } }
                : {})
          });
        if (path === base + "/" + name + "/grant")
          return send({
            grant: {
              check_account: !generic,
              generation: grant,
              revision: 1,
              operations: ["write-issue", "read-issue"]
            },
            account_check: generic ? undefined : { status: "VERIFIED", provider, account }
          });
        if (path === detail + "/execution-preview")
          return send({ ...preview, plan, account, reviewed_plan_sha256: "a".repeat(64) });
        if (path === detail + "/execute") {
          writes++;
          return send(
            writes === 1
              ? { status: "WAITING_CONFIRMATION", confirmation_id: "write" }
              : {
                  status: "EXECUTED",
                  ...number,
                  response: { html_url: "https://wrong.example/untrusted" },
                  response_comparison: { state: "partial", missing: [assignment], different: [] }
                }
          );
        }
        if (path === detail + "/readback-preview") {
          expect(req.postDataJSON()).toEqual({ grant_generation: grant });
          if (checks !== 1) previews++;
          return send({
            ...preview,
            variant: "single",
            reviewed_plan_sha256: digest(),
            plan: { method: "GET", url: previews === 1 ? issues + "/38" : target }
          });
        }
        if (path === detail + "/readback") {
          expect(req.postDataJSON()).toEqual({
            grant_generation: grant,
            reviewed_plan_sha256: digest()
          });
          checks++;
          return send(
            checks % 2 === 1
              ? { status: "WAITING_CONFIRMATION", confirmation_id: "read-" + previews }
              : checks === 2
                ? failed
                : partial
          );
        }
        return route.fulfill({ status: 404, json: {} });
      });

      await page.goto("/?chat=" + first.chat.id);
      const open = page.getByText("Проверить предложение · " + name, { exact: true });
      const panel = page.getByRole("region", { name: "Подтверждённое исполнение предложения" });
      const click = (name: string) => panel.getByRole("button", { name, exact: true }).click();
      const link = panel.getByRole("link", { name: "Открыть задачу #37 на GitHub" });
      const assertTarget = async () => {
        if (generic) {
          await expect(panel.getByText("ID записи · " + recordId)).toBeVisible();
          await expect(panel.getByText(/wrong\.example/)).toHaveCount(0);
          return;
        }
        await expect(panel.getByText("@sample-user")).toBeVisible();
        if (gitlab) await expect(panel.getByText("Проект GitLab 724 · задача #37")).toBeVisible();
        else await expect(link).toHaveAttribute("href", "https://github.com/acme/demo/issues/37");
      };
      await open.click();
      await expect(panel.getByRole("button", { name: "Защитить от перезаписи" })).toHaveCount(
        create ? 0 : 1
      );
      await click("Проверить внешний план");
      const consent = panel.getByLabel(/Проверил точный план/);
      await consent.check();
      await click("Запросить подтверждение операции");
      await expect(panel.getByText(/Ожидается подтверждение/)).toBeVisible();
      await consent.check();
      await click("Продолжить после подтверждения");
      if (provider === "Unknown") {
        await expect(panel.getByText(/Нет проверенного номера/)).toBeVisible();
        await page.reload();
        await open.click();
        await expect(panel.getByText(/Нет проверенного номера/)).toBeVisible();
        await expect(
          panel.getByRole("button", { name: /Сверить|Повторить|Проверить внешний план/ })
        ).toHaveCount(0);
        expect({ writes, checks, previews }).toEqual({ writes: 2, checks: 0, previews: 0 });
        return;
      }
      await assertTarget();
      await expect(
        panel.getByText(generic ? /отсутствуют поля assignee/ : /отсутствуют поля исполнители/)
      ).toBeVisible();
      await click("Сверить сохранённые поля");
      await expect(panel.getByText(/Адрес или вариант изменился/)).toBeVisible();
      expect(checks).toBe(0);
      for (const action of ["Сверить сохранённые поля", "Повторить только чтение"]) {
        await click(action);
        await expect(panel.getByText("GET " + target)).toBeVisible();
        await click("Запросить подтверждение чтения");
        await expect(panel.getByRole("link", { name: "центре управления" })).toHaveAttribute(
          "href",
          "/control-center?project=" + project + "#confirmation-read-" + previews
        );
        if (checks === 1) {
          await page.reload();
          await open.click();
          if (create)
            await expect(panel.getByRole("link", { name: "центре управления" })).toHaveAttribute(
              "href",
              "/control-center?project=" + project + "#confirmation-read-2"
            );
          else await expect(panel.getByText(/Чтение подтверждено/)).toBeVisible();
          await click("Открыть план чтения");
          await expect(panel.getByText("GET " + target)).toBeVisible();
          expect(checks).toBe(1);
        }
        await click("Продолжить сверку");
        const result =
          action === "Повторить только чтение"
            ? panel.getByText(
                generic
                  ? /Отсутствуют поля — assignee/
                  : /(Различаются|Отсутствуют) поля — исполнители/
              )
            : panel.getByRole("button", { name: "Повторить только чтение" });
        await expect(result).toBeVisible();
        const identityWarning = panel.getByText(/Не удалось подтвердить ID записи/);
        if (nested) await expect(identityWarning).toHaveCount(checks === 2 ? 1 : 0);
        await page.reload();
        await open.click();
        await expect(result).toBeVisible();
        await assertTarget();
        if (nested) {
          await expect(identityWarning).toHaveCount(checks === 2 ? 1 : 0);
          if (checks === 2) {
            for (const width of [1440, 390]) {
              await page.setViewportSize({ width, height: 1100 });
              expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
              if (process.env.KOSMORA_CAPTURE_IMPORT)
                await panel.screenshot({
                  path: process.env.KOSMORA_CAPTURE_IMPORT + "/unconfirmed-" + width + ".png",
                  animations: "disabled"
                });
            }
          }
        }
        await expect(panel.getByRole("button", { name: "Проверить внешний план" })).toHaveCount(0);
      }
      await expect(panel.getByText("Запись подтверждена частично")).toBeVisible();
      await expect(panel.getByText(/Показана последняя сверка/)).toBeVisible();
      expect({ writes, checks, previews }).toEqual({ writes: 2, checks: 4, previews: 3 });
      const capture = nested
        ? undefined
        : generic
          ? process.env.KOSMORA_CAPTURE_ORDER
          : gitlab
            ? process.env.KOSMORA_CAPTURE_GITLAB
            : process.env.KOSMORA_CAPTURE_GITHUB;
      if (create && capture) {
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 1100 });
          await page.evaluate(async () => {
            await document.fonts.ready;
          });
          await expect
            .poll(() => panel.evaluate((el) => el.scrollWidth - el.clientWidth))
            .toBeLessThanOrEqual(1);
          await panel.screenshot({
            path: width === 1440 ? capture : capture.replace(/\.png$/u, "-narrow.png"),
            animations: "disabled"
          });
        }
      }
    }
  );
