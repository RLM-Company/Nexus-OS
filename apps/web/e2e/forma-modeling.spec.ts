import { expect, test, type Page } from "@playwright/test";
import { createHash } from "node:crypto";

// Synthetic viewer fixture. Real WASM + Electron IPC are checked in the Windows job.
function modelFixture() {
  const binary = Buffer.alloc(36);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((value, index) => binary.writeFloatLE(value, index * 4));
  const json = JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [{ buffer: 0, byteLength: binary.length }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }
    ]
  });
  const text = Buffer.from(json.padEnd(Math.ceil(Buffer.byteLength(json) / 4) * 4, " "));
  const glb = Buffer.alloc(12 + 8 + text.length + 8 + binary.length);
  glb.writeUInt32LE(0x46546c67, 0);
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(text.length, 12);
  glb.writeUInt32LE(0x4e4f534a, 16);
  text.copy(glb, 20);
  glb.writeUInt32LE(binary.length, 20 + text.length);
  glb.writeUInt32LE(0x004e4942, 24 + text.length);
  binary.copy(glb, 28 + text.length);
  return [
    ["model.glb", glb],
    ["model.obj", Buffer.from("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n")],
    [
      "model.png",
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64"
      )
    ]
  ].map(([name, bytes]) => ({
    name: name as string,
    bytes: (bytes as Buffer).length,
    data: (bytes as Buffer).toString("base64"),
    sha256: createHash("sha256")
      .update(bytes as Buffer)
      .digest("hex")
  }));
}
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
}) => {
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
              source,
              source_sha256: "a".repeat(64),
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
  await expect(panel.locator("canvas")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await panel.screenshot({ path: "../../output/playwright/forma-chat-desktop.png" });
  const file = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Скачать GLB", exact: true }).click();
  expect((await file).suggestedFilename()).toBe("model.glb");
  await panel.getByRole("textbox", { name: "Исходник Forma-Pipe" }).fill("invalid shape");
  await panel.getByRole("button", { name: "Построить модель", exact: true }).click();
  await expect(panel.getByText("Введите исходник Forma-Pipe размером до 32 КБ.")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Скачать GLB", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true
  );
  await page.screenshot({ path: "../../output/playwright/forma-chat-mobile.png", fullPage: true });
});

test("plain web chat keeps the source downloadable and explains the missing local tool", async ({
  page
}) => {
  const panel = await savedChat(page);
  await expect(panel.getByText(/Для построения откройте Games/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Построить модель", exact: true })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Скачать исходник", exact: true })).toBeVisible();
});
