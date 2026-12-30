import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { importFormaSource } from "../src/app/forma/forma-bundle";
import { formaFixtureFiles as modelFixture, formaFixtureRecord } from "./fixtures/forma-model";

type NativeInput = {
  action: string;
  id?: string;
  scope?: string;
  goal?: string;
  dimensions?: number[];
  source?: string;
};
async function bridge(page: Page, request: (input: NativeInput) => unknown) {
  await page.exposeFunction("formaFixtureRequest", request);
  await page.addInitScript(() =>
    Object.assign(window, {
      kosmoraDesktopForma: {
        request: (input: unknown) =>
          (
            window as unknown as { formaFixtureRequest(input: unknown): Promise<unknown> }
          ).formaFixtureRequest(input)
      }
    })
  );
}

// Synthetic viewer fixture. Real WASM + Electron IPC are checked in the Windows job.

const source = 'body = box(2, 1, 1) | bevel("all", 0.1)';
const chatId = "f04a0000-0000-4000-8000-000000000001";

async function savedChat(page: Page) {
  const chat = {
    id: chatId,
    title: "3D-модель",
    created_at: "2026-12-04T10:00:00Z",
    updated_at: "2026-12-04T10:00:00Z",
    last_message_preview: "Модель"
  };
  await page.route("**/api/v1/chats", (route) => route.fulfill({ json: { items: [chat] } }));
  await page.route(`**/api/v1/chats/${chatId}`, (route) =>
    route.fulfill({
      json: {
        chat,
        messages: [
          {
            id: "forma-answer",
            chat_id: chatId,
            role: "assistant",
            content_type: "text",
            content: "Исходник модели:\n```forma\n" + source + "\n```",
            attachments: [],
            status: "completed",
            run_id: null,
            error_code: null,
            created_at: chat.created_at,
            updated_at: chat.updated_at
          }
        ]
      }
    })
  );
  await page.goto(`/?chat=${chatId}&mode=work`);
  return page.getByRole("region", { name: "3D-моделирование Forma" });
}

test("chat source builds only on request; exports and a failed revision preserve the model", async ({
  page
}, info) => {
  await page.addInitScript(
    ({ files, source }) => {
      const records: unknown[] = [];
      let installed = false;
      Object.assign(window, {
        kosmoraDesktopForma: {
          request: async (input: { action: string; source?: string }) => {
            if (input.action === "status") return { ok: true, installed };
            if (input.action === "history") return { ok: true, records };
            if (input.action === "install") {
              installed = true;
              return { ok: true };
            }
            if (input.source?.trim() !== source)
              return { ok: false, message: "FORMA_SOURCE_REJECTED" };
            const record = {
              id: "version-one",
              created_at: new Date().toISOString(),
              source: input.source ?? source,
              source_sha256: Array.from(
                new Uint8Array(
                  await crypto.subtle.digest(
                    "SHA-256",
                    new TextEncoder().encode(input.source ?? source)
                  )
                ),
                (n) => n.toString(16).padStart(2, "0")
              ).join(""),
              engine: "forma-3d@0.4.5",
              files
            };
            records.splice(0, records.length, record);
            return { ok: true, record };
          }
        }
      });
    },
    { files: modelFixture(), source }
  );
  const panel = await savedChat(page);
  await expect(panel.getByRole("button", { name: "Скачать GLB", exact: true })).toHaveCount(0);
  await panel.getByRole("button", { name: "Установить Forma", exact: true }).click();
  await panel.getByRole("button", { name: "Построить модель", exact: true }).click();
  await expect(
    panel.getByText("Модель построена на этом устройстве и сохранена локально.")
  ).toBeVisible();
  const viewer = panel.getByRole("img", { name: "Интерактивный просмотр 3D-модели" });
  await viewer.scrollIntoViewIfNeeded();
  await expect(panel.locator("canvas")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await viewer.screenshot({ path: info.outputPath("forma-chat-desktop.png") });
  const hint = viewer.getByText(/Поворачивайте модель/);
  await expect(hint).toBeVisible();
  const contrast = await hint.evaluate((element) => {
    const luminance = (rgb: string) => {
      const channels = rgb.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
      if (!channels) throw new Error("Expected an opaque sRGB colour, got " + rgb);
      const linear = (index: number) => {
        const c = Number(channels[index]) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * linear(1) + 0.7152 * linear(2) + 0.0722 * linear(3);
    };
    const style = getComputedStyle(element);
    const fg = luminance(style.color);
    // The hint can overlap bright geometry, so it needs its own opaque background.
    const bg = luminance(style.backgroundColor);
    return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
  await expect(hint).toHaveCSS("pointer-events", "none");
  await expect(viewer).toHaveAccessibleDescription(/Поворачивайте модель/);
  const readGlb = async () => {
    const download = page.waitForEvent("download");
    await panel.getByRole("button", { name: "Скачать GLB", exact: true }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("model.glb");
    return readFile(await file.path());
  };
  const savedGlb = await readGlb();
  expect(savedGlb.toString("base64")).toBe(
    modelFixture().find((file) => file.name === "model.glb")!.data
  );
  await panel.getByRole("textbox", { name: "Исходник Forma-Pipe" }).fill("invalid shape");
  await panel.getByRole("button", { name: "Построить модель", exact: true }).click();
  await expect(panel.getByText("Введите исходник Forma-Pipe размером до 32 КБ.")).toBeVisible();
  expect(await readGlb()).toEqual(savedGlb);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true
  );
  await page.screenshot({ path: info.outputPath("forma-chat-mobile.png"), fullPage: true });
});

test("plain web chat keeps the source downloadable and explains the missing local tool", async ({
  page
}) => {
  const panel = await savedChat(page);
  await expect(panel.getByText(/Для построения откройте Games/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Построить модель", exact: true })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Скачать исходник", exact: true })).toBeVisible();
});

test("agent receives explicit dimensions, returns a model and exports a checked bundle", async ({
  page
}) => {
  let record: ReturnType<typeof formaFixtureRecord> | null = null;
  let starts = 0;
  await bridge(page, (input) => {
    if (input.action === "status") return { ok: true, installed: true, agent_supported: true };
    if (input.action === "history") return { ok: true, records: record ? [record] : [] };
    if (input.action === "agent-status") return { ok: true, agent: null };
    if (input.action === "agent") {
      starts++;
      expect(input.goal).toBe("Создай 3D-модель");
      expect(input.dimensions).toEqual([1.5, 0.8, 0.6]);
      record = formaFixtureRecord("body = box(1.5,0.6,0.8)");
      return {
        ok: true,
        record,
        agent: {
          id: input.id,
          status: "completed",
          phase: "done",
          message: "Готово",
          calls: 2,
          builds: 1,
          can_resume: false,
          preview_used: false
        }
      };
    }
    throw Error("Unexpected native action: " + input.action);
  });
  const panel = await savedChat(page);
  await panel.getByRole("textbox", { name: "Задача для 3D-агента" }).fill("Создай 3D-модель");
  await panel.getByRole("textbox", { name: /Проверять ширину/ }).fill("1,5 × 0,8 × 0,6");
  await panel.getByRole("button", { name: "Запустить 3D-агента", exact: true }).click();
  await expect(panel.getByRole("textbox", { name: "Исходник Forma-Pipe" })).toHaveValue(
    "body = box(1.5,0.6,0.8)"
  );
  const download = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Скачать пакет модели", exact: true }).click();
  const bundle = await download;
  expect(bundle.suggestedFilename()).toBe("forma-model.zip");
  const bytes = await readFile(await bundle.path());
  expect(await importFormaSource(bundle.suggestedFilename(), bytes)).toBe(
    "body = box(1.5,0.6,0.8)"
  );
  expect(starts).toBe(1);
});

test("an interrupted agent resumes the saved task rather than starting a new one", async ({
  page
}) => {
  const taskId = "12345678-0000-4000-8000-123456789012";
  let resumes = 0;
  const record = formaFixtureRecord("body = box(2,1,1)");
  let state = {
    id: taskId,
    status: "paused",
    phase: "review",
    message: "Работа прервана",
    calls: 1,
    builds: 1,
    can_resume: true,
    preview_used: false,
    goal: "Продолжи эту модель"
  };
  await bridge(page, (input) => {
    if (input.action === "status") return { ok: true, installed: true, agent_supported: true };
    if (input.action === "history") return { ok: true, records: [record] };
    if (input.action === "agent-status") return { ok: true, agent: state };
    if (input.action === "resume") {
      resumes++;
      expect(input.id).toBe(taskId);
      state = {
        ...state,
        status: "completed",
        phase: "done",
        can_resume: false,
        message: "Готово"
      };
      return { ok: true, record, agent: state };
    }
    throw Error("A new model task must not be created during recovery");
  });
  const panel = await savedChat(page);
  await expect(
    panel.getByRole("button", { name: "Продолжить моделирование", exact: true })
  ).toBeVisible();
  await page.reload();
  await panel.getByRole("button", { name: "Продолжить моделирование", exact: true }).click();
  await expect(
    panel.getByText("Агент завершил моделирование. Версия сохранена локально.", { exact: true })
  ).toBeVisible();
  expect(resumes).toBe(1);
});
