import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { GeneralChatMessageAcceptedResponse } from "@cosmora/contracts";

for (const guarded of [false, true])
  test(
    guarded
      ? "chat locks a reviewed record version and refuses a stale write after reload"
      : "chat compares two plans without a write, invalidates stale consent and sends only the selected variant",
    async ({ page, request }) => {
      await page.setViewportSize({ width: 1440, height: 1100 });
      await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
      const project = randomUUID();
      const created = await request.post("/api/v1/projects/empty", {
        data: { title: "Тестовый склад", client_project_id: project }
      });
      expect(created.status()).toBe(201);
      const chat = await request.post("/api/v1/chats", {
        data: {
          initial_message: "Сравни два варианта заказа A1",
          client_message_id: randomUUID(),
          project_id: project
        }
      });
      expect(chat.status()).toBe(201);
      const first = (await chat.json()) as GeneralChatMessageAcceptedResponse;
      await request.get(first.stream_url);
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
      let captures = 0;
      let checks = 0;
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
              revision: 1,
              execution_authorized: false,
              readback_operation_id: "get-order",
              ...(captures === 2
                ? { snapshot: { status: "SUCCEEDED", version_available: true } }
                : {}),
              ...(dispatch
                ? {
                    decision: {
                      variant: "alternative",
                      status: dispatch === 1 ? "READY" : guarded ? "VERSION_CONFLICT" : "SUCCEEDED"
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
        if (path === detail + "/readback-preview") {
          expect(req.postDataJSON()).toEqual({ grant_generation: grant });
          return route.fulfill({
            json: {
              variant: "alternative",
              plan: { method: "GET", url: plan(8).url },
              request_id: first.run_id,
              reviewed_plan_sha256: readDigest,
              grant_generation: grant,
              proposal_generation: generation
            }
          });
        }
        if (path === detail + "/readback") {
          checks++;
          expect(req.postDataJSON()).toEqual({
            grant_generation: grant,
            reviewed_plan_sha256: readDigest
          });
          return route.fulfill({
            json:
              checks === 1
                ? { status: "WAITING_CONFIRMATION", confirmation_id: "order-read" }
                : {
                    status: "EXECUTED",
                    receipt: { readback: { state: "partial", missing: 1, different: 0 } },
                    response_comparison: { state: "partial", missing: ["assignee"], different: [] }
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
      await expect(panel.getByRole("row", { name: "quantity 5 8" })).toBeVisible();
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
      if (!guarded && process.env.KOSMORA_CAPTURE_FILE)
        await panel.screenshot({
          path: process.env.KOSMORA_CAPTURE_FILE.replace(/\.png$/u, "-narrow.png"),
          animations: "disabled"
        });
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
        await expect(prepare).toBeDisabled();
        await page.reload();
        await open.click();
        await expect(panel.getByRole("alert")).toContainText("Сервис отклонил запись");
        await expect(prepare).toBeDisabled();
        await expect(consent).toHaveCount(0);
        expect(dispatch).toBe(2);
        expect(checks).toBe(0);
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
