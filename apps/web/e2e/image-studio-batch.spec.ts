import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("image variants require approval of exact current inputs and use distinct receipts", async ({
  page
}) => {
  const constraints = {
    sizes: ["1024x1024", "1536x1024", "1024x1536"],
    aspectRatios: ["1:1", "3:2", "2:3"],
    qualities: ["low", "medium", "high", "auto"],
    formats: ["png", "jpeg", "webp"],
    maxCount: 1,
    maxPromptLength: 2000,
    supportsReferenceImage: false
  };
  await page.route("**/api/v1/media/capabilities", (route) =>
    route.fulfill({
      json: {
        capabilities: {
          image_generation: { ready: true, model: "fixture", reason: null, constraints },
          image_editing: { ready: false }
        }
      }
    })
  );
  await page.route("**/api/v1/media/image-studio/capabilities", (route) =>
    route.fulfill({ json: { ready: true, owner_slots: 2, global_slots: 4, max_variants: 8 } })
  );
  const jobs: {
    id: string;
    kind: "image";
    status: "done";
    error_code: null;
    client_request_id: string;
    created_at: string;
    asset: { mime: string; extension: string; bytes: number };
  }[] = [];
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0GQAAAAASUVORK5CYII=",
    "base64"
  );
  await page.route("**/api/v1/media/jobs", (route) => route.fulfill({ json: { items: jobs } }));
  await page.route("**/api/v1/media/assets/**", (route) =>
    route.fulfill({ contentType: "image/png", body: png })
  );
  await page.route("**/api/v1/media/images", (route) => {
    const body = route.request().postDataJSON() as {
      prompt: string;
      client_request_id: string;
      explicit_paid_consent: boolean;
      studio_parallel: boolean;
      count: number;
    };
    expect(body.prompt).toBe("Город на Марсе");
    expect(body.explicit_paid_consent).toBe(true);
    expect(body.studio_parallel).toBe(true);
    expect(body.count).toBe(1);
    expect(route.request().headers()["idempotency-key"]).toBe(body.client_request_id);
    expect(jobs.some((job) => job.client_request_id === body.client_request_id)).toBe(false);
    const job = {
      id: randomUUID(),
      kind: "image" as const,
      status: "done" as const,
      error_code: null,
      client_request_id: body.client_request_id,
      created_at: new Date().toISOString(),
      asset: { mime: "image/png", extension: "png", bytes: png.length }
    };
    jobs.push(job);
    return route.fulfill({ status: 202, json: job });
  });

  await page.goto("/?surface=images");
  const prompt = page.getByLabel("Описание изображения", { exact: true });
  await prompt.fill("Лунная станция");
  await page.getByText("Image Studio · Пакетная генерация", { exact: true }).click();
  await page.getByRole("combobox", { name: "Количество вариантов", exact: true }).selectOption("2");
  const consent = page.getByRole("checkbox", { name: /Разрешаю до 2 отдельных запросов/ });
  const start = page.getByRole("button", { name: "Запустить пакет", exact: true });
  await expect(
    page.getByText("Доступно до 2 одновременных запросов, максимум 8 в пакете.")
  ).toBeVisible();
  await consent.check();
  await expect(start).toBeEnabled();
  await prompt.fill("Город на Марсе");
  await expect(consent).not.toBeChecked();
  await expect(start).toBeDisabled();
  expect(jobs).toHaveLength(0);
  await consent.check();
  await start.click();
  await expect(
    page.getByText(/Принято сервером: 2\/2 · готово: 2 · неотправлено: 0/)
  ).toBeVisible();
  expect(jobs).toHaveLength(2);
  expect(new Set(jobs.map((job) => job.client_request_id)).size).toBe(2);
});
