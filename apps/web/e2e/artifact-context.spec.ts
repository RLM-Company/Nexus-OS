import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type APIRequestContext } from "@playwright/test";

async function fixture(request: APIRequestContext) {
  const response = await request.post("/api/v1/projects", {
    data: { initial_message: "Artifact context", client_message_id: randomUUID() }
  });
  expect(response.ok()).toBe(true);
  const project = ((await response.json()) as { project: { id: string } }).project.id;
  return { project, base: `/api/v1/projects/${project}` };
}

test("saves a completed Deep Research report and uses its evidence in project chat", async ({
  page,
  request
}) => {
  const { project, base } = await fixture(request);
  const profile = await request.put(base + "/autonomy-profile", {
    data: { base_level: "A1", overrides: [], expected_version: 1 }
  });
  expect(profile.ok()).toBe(true);

  const research = await request.post("/api/v1/research", {
    data: {
      project_id: project,
      question: "Какой код указан в архиве лунной станции?",
      synthesize: false,
      client_request_id: randomUUID()
    }
  });
  expect(research.status(), await research.text()).toBe(201);
  const { id } = (await research.json()) as { id: string };
  await expect
    .poll(async () => {
      const response = await request.get(`/api/v1/research/${id}`);
      return ((await response.json()) as { status: string }).status;
    })
    .toBe("completed");

  await page.goto(`/?project=${project}&view=context`);
  const panel = page.getByRole("tabpanel", { name: "Контекст проекта" });
  const picker = panel.getByRole("region", { name: "Сохранённые источники проекта" });
  await picker.getByLabel("Сохранённый источник").selectOption(`research:${id}`);
  await picker.getByRole("button", { name: "Подготовить снимок", exact: true }).click();
  const preview = picker.getByLabel("Текст снимка материала");
  await expect(preview).toContainText("SELENE-047");
  await expect(preview).toContainText("https://example.org/lunar-station-archive");
  await picker.getByRole("button", { name: "Добавить снимок в материалы", exact: true }).click();
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith(base + "/materials") && response.request().method() === "PUT"
  );
  await panel.getByRole("button", { name: "Сохранить материалы", exact: true }).click();
  expect((await saved).ok()).toBe(true);

  const message = await request.post(base + "/messages", {
    data: {
      content: "Назови код из отчёта в материалах проекта.",
      client_message_id: randomUUID()
    }
  });
  expect(message.status(), await message.text()).toBe(202);
  const { stream_url } = (await message.json()) as { stream_url: string };
  const stream = await request.get(stream_url);
  expect(stream.ok()).toBe(true);
  const events = await stream.text();
  expect(events).toContain("Код из отчёта: SELENE-047.");
  expect(events).toContain("event: run.completed");
});

test("downloads the saved Research snapshot and sees its exact input receipt after accepting Work", async ({
  page,
  request
}) => {
  test.setTimeout(75_000);
  const { project, base } = await fixture(request);
  expect(
    (
      await request.put(base + "/autonomy-profile", {
        data: { base_level: "A2", overrides: [], expected_version: 1 }
      })
    ).status()
  ).toBe(200);
  const question = "Какой код указан в архиве лунной станции?";
  const started = await request.post("/api/v1/research", {
    data: {
      project_id: project,
      question,
      synthesize: true,
      client_request_id: randomUUID()
    }
  });
  expect(started.status(), await started.text()).toBe(201);
  const { id } = (await started.json()) as { id: string };
  const path = "/api/v1/research/" + id;
  await expect
    .poll(async () => ((await (await request.get(path)).json()) as { status: string }).status)
    .toBe("completed");
  const saved = (await (await request.get(path)).json()) as {
    receipts: {
      source_id: string;
      excerpt_id: string;
      url: string;
      quote: string;
      excerpt_sha256: string;
    }[];
  };
  const receipt = saved.receipts[0]!;
  expect(receipt.url).toBe("https://example.org/lunar-station-archive");
  expect(receipt.quote).toContain("SELENE-047");
  const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
  expect(sha256(receipt.quote)).toBe(receipt.excerpt_sha256);

  await page.goto("/research-workspace?run_id=" + id);
  const citation = receipt.source_id + ":" + receipt.excerpt_id;
  await page.getByRole("link", { name: `[${citation}]`, exact: true }).click();
  const anchor = "research-" + id + "-" + receipt.source_id + "-" + receipt.excerpt_id;
  await expect(page.locator("#" + anchor)).toContainText(receipt.quote);
  await page.reload();
  await expect(page.locator("#" + anchor)).toContainText(receipt.quote);
  let markdown = "";
  for (const [label, format] of [
    ["Markdown ↓", "md"],
    ["HTML ↓", "html"]
  ] as const) {
    const downloaded = page.waitForEvent("download");
    await page.getByRole("link", { name: label, exact: true }).click();
    const file = await downloaded;
    const content = await readFile(await file.path(), "utf8");
    const exported = await request.get(path + "/export/" + format);
    expect(exported.headers().etag).toBe('"' + sha256(content) + '"');
    expect(content).toContain(receipt.url);
    expect(content).toContain(receipt.quote);
    expect(content).toContain(receipt.excerpt_sha256);
    if (format === "md") markdown = content;
  }

  await page.goto(`/?project=${project}&view=context`);
  const panel = page.getByRole("tabpanel", { name: "Контекст проекта" });
  const picker = panel.getByRole("region", { name: "Сохранённые источники проекта" });
  await picker.getByLabel("Сохранённый источник").selectOption("research:" + id);
  const previewResponse = page.waitForResponse((response) =>
    response.url().endsWith(base + "/materials/artifacts/preview")
  );
  await picker.getByRole("button", { name: "Подготовить снимок", exact: true }).click();
  const preview = (await (await previewResponse).json()) as {
    attachment: { name: string; content: string };
    attachment_sha256: string;
    source: { id: string; version: number; sha256: string };
  };
  expect(preview.source).toMatchObject({ id, version: 1, sha256: sha256(markdown) });
  expect(preview.attachment.content.endsWith(markdown)).toBe(true);
  expect(preview.attachment_sha256).toBe(sha256(preview.attachment.content));
  await picker.getByRole("button", { name: "Добавить снимок в материалы", exact: true }).click();
  const savedMaterials = page.waitForResponse(
    (response) =>
      response.url().endsWith(base + "/materials") && response.request().method() === "PUT"
  );
  await panel.getByRole("button", { name: "Сохранить материалы", exact: true }).click();
  const materials = (await (await savedMaterials).json()) as {
    version: number;
    attachments: unknown[];
  };
  expect(materials.attachments).toEqual([preview.attachment]);
  const checklist = { name: "checklist.md", content: "Сверить код SELENE с реестром станции." };
  const mixed = await request.put(base + "/materials", {
    data: {
      version: materials.version,
      instructions: "",
      attachments: [preview.attachment, checklist]
    }
  });
  expect(mixed.status(), await mixed.text()).toBe(200);
  const mixedMaterials = (await mixed.json()) as typeof materials;

  const marked = await request.put(path + "/source-origin", {
    data: { source_index: 0, role: "primary", note: "Публикация реестра станции" }
  });
  expect(marked.status()).toBe(200);
  const stale = await request.post(base + "/materials/artifacts/preview", {
    data: {
      source: { kind: "research", id, version: 1, sha256: preview.source.sha256 },
      selection: { kind: "full" }
    }
  });
  expect(stale.status()).toBe(409);

  const created = await request.post(base + "/work", {
    data: {
      client_request_id: randomUUID(),
      goal: "Create result.md with a short complete report",
      worker_role: "analyst",
      max_model_requests: 3,
      max_input_tokens: 32000,
      max_output_tokens: 6000
    }
  });
  expect(created.status(), await created.text()).toBe(201);
  const work = (await created.json()) as {
    id: string;
    materials: { version: number; attachments: unknown[] };
  };
  expect(work.materials).toMatchObject({
    version: mixedMaterials.version,
    attachments: [preview.attachment, checklist]
  });
  await expect
    .poll(
      async () =>
        ((await (await request.get(base + "/work/" + work.id)).json()) as { status: string })
          .status,
      { timeout: 20000 }
    )
    .toBe("completed");
  await page.goto(`/?project=${project}&view=plan`);
  const manager = page.getByRole("region", { name: "Выполнение задачи Manager", exact: true });
  await manager.getByRole("button", { name: "Принять результат", exact: true }).click();
  await expect(
    manager.getByRole("status").filter({ hasText: "Результат принят владельцем" })
  ).toBeVisible();
  await page.reload();
  await expect(
    manager.getByRole("status").filter({ hasText: "Результат принят владельцем" })
  ).toBeVisible();
  const workSources = manager.getByRole("region", { name: "Источники запуска" });
  await expect(workSources).toContainText(preview.attachment.name);
  await expect(workSources).toContainText(preview.attachment_sha256);
  await expect(workSources).toContainText(checklist.name);
  await expect(workSources).toContainText(sha256(checklist.content));
  await expect(workSources).toContainText("версия " + mixedMaterials.version);
});

test("stages reviewed Canvas evidence separately from saved project materials and recovers a lost save response", async ({
  page,
  request
}) => {
  const { project, base } = await fixture(request);
  const created = await request.post(base + "/canvas", {
    data: { title: "Evidence", format: "text", content: "<script>bad()</script>\r\nExact source" }
  });
  const id = ((await created.json()) as { artifact: { id: string } }).artifact.id;
  await page.goto(`/?project=${project}&view=context`);
  const panel = page.getByRole("tabpanel", { name: "Контекст проекта" });
  const picker = panel.getByRole("region", { name: "Сохранённые источники проекта" });
  await picker.getByLabel("Сохранённый источник").selectOption(`canvas:${id}`);
  await picker.getByRole("button", { name: "Подготовить снимок", exact: true }).click();
  await expect(picker.getByLabel("Текст снимка материала")).toContainText("Exact source");
  await expect(
    picker.getByLabel("Текст снимка материала").locator("script,img,iframe")
  ).toHaveCount(0);
  expect(
    ((await (await request.get(base + "/materials")).json()) as { version: number }).version
  ).toBe(0);
  await picker.getByRole("button", { name: "Добавить снимок в материалы", exact: true }).click();
  expect(
    ((await (await request.get(base + "/materials")).json()) as { version: number }).version
  ).toBe(0);
  let writes = 0;
  await page.route(`**${base}/materials`, async (route) => {
    if (route.request().method() === "PUT") {
      writes++;
      const accepted = await route.fetch();
      expect(accepted.ok()).toBe(true);
      await route.abort("connectionclosed");
    } else await route.continue();
  });
  await panel.getByRole("button", { name: "Сохранить материалы", exact: true }).click();
  await expect(panel.getByRole("status")).toContainText("подтверждена чтением");
  expect(writes).toBe(1);
  const saved = (await (await request.get(base + "/materials")).json()) as {
    version: number;
    attachments: { content: string }[];
  };
  expect(saved.version).toBe(1);
  expect(saved.attachments[0]!.content).toContain("Version: 1");
  await request.put(`${base}/canvas/${id}`, {
    data: { baseVersion: 1, title: "Evidence", format: "text", content: "replacement" }
  });
  await page.reload();
  const persisted = (await (await request.get(base + "/materials")).json()) as {
    attachments: { content: string }[];
  };
  expect(persisted.attachments[0]!.content).toBe(saved.attachments[0]!.content);
  expect(writes).toBe(1);
});

test("requires explicit text excerpts and table row/column projection without saving automatically", async ({
  page,
  request
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const { project, base } = await fixture(request);
  const docResponse = await request.post(base + "/canvas", {
    data: { title: "Large", format: "text", content: "chosen line\n" + "x".repeat(9000) }
  });
  const id = ((await docResponse.json()) as { artifact: { id: string } }).artifact.id;
  const tableId = randomUUID();
  const table = await request.post(base + "/tables", {
    data: {
      client_id: tableId,
      title: "Saved table",
      content: JSON.stringify({
        schema: "kosmora.studio.data",
        version: 1,
        name: "input.csv",
        table: {
          delimiter: ",",
          headers: ["ID", "private", "count"],
          rows: [
            ["001", "excluded secret", "5"],
            ["002", "excluded secret", "8"]
          ]
        },
        settings: {
          types: ["text", "text", "number"],
          columns: [0, 1, 2],
          filters: [],
          sort: null,
          group: null,
          measure: 2,
          chart: { kind: "bar", x: 0, y: 2 }
        }
      })
    }
  });
  expect(table.ok()).toBe(true);
  await page.goto(`/?project=${project}&view=context`);
  const picker = page.getByRole("region", { name: "Сохранённые источники проекта" });
  await picker.getByLabel("Сохранённый источник").selectOption(`canvas:${id}`);
  await picker.getByRole("button", { name: "Подготовить снимок", exact: true }).click();
  await expect(picker.getByRole("alert")).toContainText("превышает лимит");
  await picker.getByLabel("Объём источника").selectOption("range");
  await picker.getByLabel("До строки источника").fill("1");
  await picker.getByRole("button", { name: "Подготовить снимок", exact: true }).click();
  await expect(picker.getByLabel("Текст снимка материала")).toContainText("chosen line");
  await expect(picker).toContainText("Частичный снимок");
  await picker.getByRole("button", { name: "Добавить снимок в материалы", exact: true }).click();
  await picker.getByLabel("Сохранённый источник").selectOption(`table:${tableId}`);
  await picker.getByLabel("До строки источника").fill("2");
  await picker.getByLabel("Столбцы источника").fill("1,3");
  await picker.getByRole("button", { name: "Подготовить снимок", exact: true }).click();
  await expect(picker.getByLabel("Текст снимка материала")).toContainText('"001","5"');
  await expect(picker.getByLabel("Текст снимка материала")).not.toContainText("excluded secret");
  expect(
    ((await (await request.get(base + "/materials")).json()) as { version: number }).version
  ).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true
  );
});
