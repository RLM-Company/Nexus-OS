import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { ManagerWork, WorkArtifactVersion } from "@cosmora/contracts";
import { zipSync } from "fflate";

test("verifies Office and PDF originals, then accepts manually confirmed BIZ-013 rows", async ({
  page,
  request
}, info) => {
  test.setTimeout(60_000);
  const projectResponse = await request.post("/api/v1/projects/empty", {
    data: { title: "Смешанная закупка", client_project_id: crypto.randomUUID() }
  });
  expect(projectResponse.status()).toBe(201);
  const { project } = (await projectResponse.json()) as { project: { id: string } };
  const base = `/api/v1/projects/${project.id}`;
  const policy = await request.put(base + "/autonomy-profile", {
    data: { base_level: "A2", overrides: [], expected_version: 1 }
  });
  expect(policy.status(), await policy.text()).toBe(200);
  const dir = resolve(process.cwd(), "../../docs/handoff/fixtures/koswork-office");
  const [docx, xlsx, pdf] = await Promise.all(
    ["offer.updated.docx", "offer.updated.xlsx", "render/docx/offer.updated.pdf"].map((name) =>
      readFile(resolve(dir, name))
    )
  );
  const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const inputs = [
    { name: "Реквизиты.docx", bytes: docx! },
    { name: "Расчёт.xlsx", bytes: xlsx! },
    { name: "Условия.pdf", bytes: pdf! }
  ];
  await page.goto(`/?project=${project.id}&surface=files`);
  const library = page.getByRole("region", { name: "Библиотека проекта", exact: true });
  const archive = Buffer.from(
    zipSync(Object.fromEntries(inputs.map(({ name, bytes }) => [name, bytes])))
  );
  await library.locator('input[type="file"]').setInputFiles({
    name: "Смешанная закупка.zip",
    mimeType: "application/zip",
    buffer: archive
  });
  const saved = library.getByRole("group", { name: "Сохранённые документы" });
  await expect(saved.getByRole("checkbox", { name: /^Реквизиты\.docx Готов/ })).toBeVisible();
  await expect(saved.getByRole("checkbox", { name: /^Условия\.pdf Готов/ })).toBeVisible();
  const indexed = (await (await request.get(base + "/document-library")).json()) as {
    files: { id: string; name: string; status: string }[];
  };
  expect(indexed.files.map(({ name, status }) => [name, status]).sort()).toEqual(
    [
      ["Реквизиты.docx", "ready"],
      ["Условия.pdf", "ready"]
    ].sort()
  );
  for (const { id, name } of indexed.files) {
    const original = await request.get(`${base}/document-library/${id}/download`);
    expect(await original.body()).toEqual(inputs.find((input) => input.name === name)?.bytes);
  }
  type OfficeTarget = {
    id: string;
    text?: string;
    cells?: { address: string; text: string; formula: string | null }[];
  };
  const views = await Promise.all(
    inputs.slice(0, 2).map(async ({ name, bytes }) => {
      const response = await request.post("/api/v1/document-workspace/inspect", {
        data: { name, bytes: bytes.toString("base64") }
      });
      expect(response.status(), await response.text()).toBe(200);
      const view = (await response.json()) as {
        sha256: string;
        version: string;
        targets: OfficeTarget[];
      };
      expect(view.sha256).toBe(hash(bytes));
      return view;
    })
  );
  const [document, sheet] = views;
  const terms = document!.targets.find(({ id }) => id === "paragraph:3")?.text;
  expect(terms).toBe("Компания Б — 19 700 ₽; 00123; 07.11.2026; кроме доставки");
  const cells = sheet!.targets.find(({ id }) => id === "sheet:1")?.cells;
  const article = cells?.find(({ address }) => address === "A1")?.text;
  const price = cells?.find(({ address }) => address === "B1");
  expect(article).toBe("00123");
  expect(price).toMatchObject({ text: "19700", formula: null });

  await library.getByLabel("Вопрос к документам").fill("00123");
  await library.getByRole("button", { name: "Найти источники", exact: true }).click();
  await library
    .getByRole("button", { name: "Прикрепить к чату и задать вопрос", exact: true })
    .click();
  await expect(page.getByRole("list", { name: "Прикреплённые файлы" })).toContainText(
    "kosmora-library-sources.txt"
  );
  const note = "Сверь реквизиты, цены и сроки по документам закупки.";
  await page.getByLabel("Сообщение Kosmora").fill(note);
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  const sentMessage = page.locator(".message.user").getByText(note, { exact: true });
  await expect(sentMessage).toBeVisible();
  await expect(page.getByRole("button", { name: "Сравнить поставщиков в Koswork" })).toHaveCount(0);
  // These rows record the actor's explicit confirmation. They are the BIZ-013 input.
  // The downloaded office originals and cell locations are evidence for the test.
  const quantity = 1;
  const unit = "комплект";
  const termsPrice = Number(price!.text);
  const input = JSON.stringify({
    requirements: [{ itemId: article, label: "Комплект", quantity, unit }],
    offers: [
      {
        supplier: "Компания Б",
        currency: "RUB",
        lines: [{ itemId: article, quantity, unit, unitPrice: termsPrice }]
      },
      {
        supplier: "Подтверждённое контрольное предложение",
        currency: "RUB",
        lines: [{ itemId: article, quantity, unit, unitPrice: 22000 }]
      }
    ]
  });
  await page.getByLabel("Сообщение Kosmora").fill(input);
  const send = page.getByRole("button", { name: "Отправить", exact: true });
  await expect(send).toBeEnabled();
  await send.click();
  const handoff = page.getByRole("button", { name: "Сравнить поставщиков в Koswork", exact: true });
  await expect(handoff).toHaveCount(1);
  await handoff.click();
  const preview = page.getByRole("region", { name: "Передача в Koswork" });
  await preview.getByRole("combobox", { name: "Проект" }).selectOption(project.id);
  await preview.getByRole("button", { name: "Создать задачу сравнения" }).click();
  await expect(page).toHaveURL(/[?&]work=[^&]+/);
  const workId = new URL(page.url()).searchParams.get("work")!;
  const workPath = base + "/work/" + workId;
  const delivery = page.getByRole("region", { name: "Сдача сравнения поставщиков" });
  await expect(
    delivery.getByRole("link", { name: "supplier-comparison.csv", exact: true })
  ).toBeVisible();
  const csv = await request.get(workPath + "/files/supplier-comparison.csv");
  expect(csv.status()).toBe(200);
  const bytes = await csv.body();
  expect(bytes.toString()).toContain("19700");
  expect(bytes.toString()).toContain("00123");
  await writeFile(info.outputPath("confirmed-office-comparison.csv"), bytes);

  const getWork = async () => (await (await request.get(workPath)).json()) as ManagerWork;
  const completed = await getWork();
  expect(completed.request.goal).toBe(input);
  expect(completed.supplier_handoff?.message).toBe(input);
  await page.route(
    "**" + workPath + "/result/accept",
    async (route) => {
      const accepted = await route.fetch();
      expect(accepted.status()).toBe(200);
      await route.abort();
    },
    { times: 1 }
  );
  await page.getByRole("button", { name: "Принять результат", exact: true }).click();
  const acceptance = page.getByRole("status").filter({ hasText: /Результат принят владельцем/ });
  await expect(acceptance).toBeVisible();
  const replay = await request.post(workPath + "/result/accept", {
    data: { expected_version: completed.version }
  });
  expect(replay.status()).toBe(200);
  const accepted = await getWork();
  expect(await replay.json()).toEqual(accepted);
  expect(accepted).toMatchObject({
    result_accepted_from_version: completed.version,
    result_accepted_at: expect.any(String),
    result_accepted_by: "local-owner"
  });
  await page.reload();
  await expect(acceptance).toBeVisible();
  expect(await (await request.get(workPath + "/files/supplier-comparison.csv")).body()).toEqual(
    bytes
  );

  await writeFile(
    info.outputPath("mixed-entry-evidence.json"),
    JSON.stringify(
      {
        archive_sha256: hash(archive),
        originals: inputs.map(({ name, bytes }) => ({
          name,
          bytes: bytes.length,
          sha256: hash(bytes)
        })),
        indexed: indexed.files,
        office_fields: {
          article: {
            version: sheet!.version,
            sha256: sheet!.sha256,
            locator: "sheet:1/A1",
            value: article
          },
          price: {
            version: sheet!.version,
            sha256: sheet!.sha256,
            locator: "sheet:1/B1",
            value: termsPrice
          },
          terms: {
            version: document!.version,
            sha256: document!.sha256,
            locator: "paragraph:3",
            value: terms
          }
        },
        note,
        direct_supplier_handoff_available: false,
        confirmed_input_sha256: hash(Buffer.from(input)),
        work_id: workId,
        csv_sha256: hash(bytes),
        result_accepted_from_version: accepted.result_accepted_from_version,
        accepted_at: accepted.result_accepted_at
      },
      null,
      2
    ) + "\n"
  );
});

test("hands off a chat message and reopens the verified, accepted supplier comparison", async ({
  browser,
  page,
  request
}, info) => {
  test.setTimeout(60000);
  const projectTitle = "Закупка " + crypto.randomUUID();
  const created = await request.post("/api/v1/projects/empty", {
    data: { title: projectTitle, client_project_id: crypto.randomUUID() }
  });
  expect(created.status()).toBe(201);
  const { project } = (await created.json()) as { project: { id: string } };
  const base = "/api/v1/projects/" + project.id;
  const instructions = "Срок указывать отдельно, доплаты проверить.";
  expect(
    (
      await request.put(base + "/materials", {
        data: { version: 0, instructions, attachments: [] }
      })
    ).status()
  ).toBe(200);
  expect(
    (
      await request.put(base + "/autonomy-profile", {
        data: { base_level: "A2", overrides: [], expected_version: 1 }
      })
    ).status()
  ).toBe(200);

  const requirement = { itemId: "00123", label: "Крепёж", quantity: 10, unit: "шт" };
  const spec = JSON.stringify({ requirements: [requirement] });
  const offer = (supplier: string, quantity: number, unitPrice: number) => ({
    supplier,
    currency: "RUB",
    deliveryDays: 4,
    additionalCosts: [],
    lines: [{ itemId: requirement.itemId, quantity, unit: "шт", unitPrice }]
  });
  const offers = JSON.stringify({ offers: [offer("Альфа", 10, 1970), offer("Бета", 8, 1800)] });
  const question = "Сверь предложения поставщиков и выдели расхождения.";
  await page.goto("/?mode=kosmora");
  const editor = page.getByLabel("Сообщение Kosmora");
  await expect(editor).toBeEnabled();
  await editor.fill(question);
  await page.getByLabel("Текстовые файлы и код").setInputFiles([
    { name: "requirements.json", mimeType: "application/json", buffer: Buffer.from(spec) },
    { name: "offers.json", mimeType: "application/json", buffer: Buffer.from(offers) },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Не переносить в расчёт.") }
  ]);
  await expect(page.getByRole("list", { name: "Прикреплённые файлы" })).toContainText(
    "offers.json"
  );
  await page.getByRole("button", { name: "Отправить", exact: true }).click();

  await page.getByRole("button", { name: "Сравнить поставщиков в Koswork", exact: true }).click();
  const preview = page.getByRole("region", { name: "Передача в Koswork" });
  await preview.getByRole("combobox", { name: "Проект" }).selectOption(project.id);
  await expect(preview.getByText(question, { exact: true })).toBeVisible();
  await expect(preview.getByRole("checkbox", { name: "requirements.json" })).toBeChecked();
  await expect(preview.getByRole("checkbox", { name: "offers.json" })).toBeChecked();
  await expect(preview.getByText(/Вложения вне расчёта.*notes.txt/)).toBeVisible();
  await expect(preview.getByText(instructions, { exact: true })).toBeVisible();

  const updatedInstructions = instructions + " Уточнить количество крепежа.";
  expect(
    (
      await request.put(base + "/materials", {
        data: { version: 1, instructions: updatedInstructions, attachments: [] }
      })
    ).status()
  ).toBe(200);
  await preview.getByRole("button", { name: "Создать задачу сравнения" }).click();
  await expect(preview.getByRole("alert")).toContainText("Материалы проекта изменились.");
  await expect(preview.getByText(updatedInstructions, { exact: true })).toBeVisible();
  await preview.getByRole("button", { name: "Создать задачу сравнения" }).click();

  await expect(page).toHaveURL(/[?&]work=[^&]+/);
  const permalink = page.url();
  const workId = new URL(permalink).searchParams.get("work")!;
  const workUrl = base + "/work/" + workId;
  const section = page.getByRole("region", { name: "Сдача сравнения поставщиков" });
  await expect(section).toContainText("Выполненные проверки");
  const sources = section.getByRole("region", { name: "Источники запуска" });
  await expect(sources).toContainText("requirements.json");
  await expect(sources).toContainText("offers.json");
  await expect(sources).not.toContainText("notes.txt");
  await expect(section).toContainText("К этому результату правила не применялись.");
  await expect(section).toContainText("Бета · 00123 · недокомплект");
  await expect(section).toContainText(createHash("sha256").update(spec).digest("hex"));
  await expect(section).toContainText(createHash("sha256").update(offers).digest("hex"));
  await expect(section).not.toContainText("notes.txt");
  const original = await section
    .getByRole("link", { name: "Исходное сообщение Kosmora" })
    .getAttribute("href");
  expect(original).toMatch(/[?&]message=[^&]+/);
  await section.getByText("Сообщение и инструкции на момент запуска").click();
  await expect(section).toContainText(updatedInstructions);

  const downloadEvent = page.waitForEvent("download");
  await section.getByRole("link", { name: "supplier-comparison.csv", exact: true }).click();
  const downloaded = await downloadEvent;
  expect(downloaded.suggestedFilename()).toBe("supplier-comparison.csv");
  const bytes = await readFile((await downloaded.path())!);
  expect(bytes.toString()).toContain("19700");
  expect(bytes.toString()).toContain("00123");
  const evidence = await request.get(workUrl + "/files/supplier-evidence.json");
  expect(evidence.status()).toBe(200);
  expect(await evidence.json()).toMatchObject({
    format: "kosmora.supplier-comparison-evidence.v1",
    disputes: [{ supplier: "Бета", item_id: "00123", reason: "недокомплект" }]
  });
  const runtime = (await (await request.get(workUrl + "/runtime")).json()) as {
    version: number;
    artifacts: WorkArtifactVersion[];
  };
  const artifact = runtime.artifacts.find((file) => file.name === "supplier-comparison.csv");
  expect(artifact).toMatchObject({
    version: 1,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.length,
    published: true
  });
  const acceptUrl = workUrl + "/result/accept";
  const sharedUrl = await section
    .getByRole("link", { name: "Ссылка на поставку для участников проекта" })
    .getAttribute("href");
  expect(sharedUrl).toBe(`/work-delivery/${project.id}/${workId}`);
  const conflict = await request.post(acceptUrl, {
    data: { expected_version: runtime.version - 1 }
  });
  expect(conflict.status()).toBe(409);
  expect(await conflict.json()).toEqual({ error: "STALE_WORK" });
  await page.getByRole("button", { name: "Принять результат", exact: true }).click();
  const acceptance = page.getByRole("status").filter({ hasText: /Результат принят владельцем/ });
  await expect(acceptance).toBeVisible();
  const receipt = await acceptance.textContent();
  await page.reload();
  await expect(page).toHaveURL(permalink);
  await expect(acceptance).toHaveText(receipt!);
  const accepted = (await (await request.get(workUrl)).json()) as ManagerWork;
  expect(accepted).toMatchObject({
    version: runtime.version + 1,
    result_accepted_by: "local-owner",
    result_accepted_at: expect.any(String),
    supplier_handoff: { materials_version: 2 }
  });
  await expect(section).toContainText("Бета · 00123 · недокомплект");
  const sameBytes = await request.get(workUrl + "/files/supplier-comparison.csv");
  expect(await sameBytes.body()).toEqual(bytes);

  const rules = section
    .locator("details")
    .filter({ has: page.getByText("Правила следующих сравнений", { exact: true }) });
  await rules.locator("summary").click();
  await rules
    .getByLabel("Исправление для следующей задачи")
    .fill("Всегда показывай доставку отдельной строкой");
  await rules.getByRole("button", { name: "Предложить правило" }).click();
  await expect(rules.locator("blockquote")).toContainText(
    "Всегда показывай доставку отдельной строкой"
  );
  await rules.getByRole("button", { name: "Подтвердить правило" }).click();
  await expect(rules).toContainText("Доставка отдельной строкой · версия 1 · включено");

  const nextTab = await browser.newPage();
  try {
    await nextTab.goto(new URL(original!, permalink).toString());
    await nextTab
      .getByRole("button", { name: "Сравнить поставщиков в Koswork", exact: true })
      .click();
    const nextPreview = nextTab.getByRole("region", { name: "Передача в Koswork" });
    await nextPreview.getByRole("combobox", { name: "Проект" }).selectOption(project.id);
    await nextPreview.getByRole("button", { name: "Создать задачу сравнения" }).click();
    const nextResult = nextTab.getByRole("region", { name: "Сдача сравнения поставщиков" });
    await expect(nextResult).toContainText("Применённые правила");
    await expect(nextResult).toContainText("Доставка отдельной строкой · версия 1");
    const newReport = nextResult.getByRole("link", {
      name: "supplier-comparison.csv",
      exact: true
    });
    const newCsv = await request.get((await newReport.getAttribute("href"))!);
    expect(await newCsv.text()).toContain("Доставка,Альфа,RUB,4");
    expect(bytes.toString()).not.toContain("Доставка,Альфа,RUB,4");
    const activeEvidenceLink = nextResult.getByRole("link", {
      name: "supplier-evidence.json",
      exact: true
    });
    const activeEvidence = await request.get((await activeEvidenceLink.getAttribute("href"))!);
    expect(await activeEvidence.json()).toMatchObject({
      applied_rule_versions: [{ version: 1, effect: "delivery_separate_line" }]
    });
    await writeFile(info.outputPath("supplier-rule-active.csv"), await newCsv.body());
    await writeFile(info.outputPath("supplier-rule-active.json"), await activeEvidence.body());
    expect(
      await nextTab.getByRole("link", { name: "Постоянная ссылка на задачу" }).getAttribute("href")
    ).not.toContain(workId);
    expect(await (await request.get(workUrl + "/files/supplier-comparison.csv")).body()).toEqual(
      bytes
    );
    const nextRules = nextResult.locator("details").filter({
      has: nextTab.getByText("Правила следующих сравнений", { exact: true })
    });
    await nextRules.locator("summary").click();
    await nextRules.getByRole("button", { name: "Отключить правило" }).click();
    await expect(nextRules).toContainText("Доставка отдельной строкой · версия 2 · отключено");
    await nextTab.goto(new URL(original!, permalink).toString());
    await nextTab.getByRole("button", { name: "Сравнить поставщиков в Koswork" }).click();
    await nextPreview.getByRole("combobox", { name: "Проект" }).selectOption(project.id);
    await nextPreview.getByRole("button", { name: "Создать задачу сравнения" }).click();
    await expect(nextResult).toContainText("К этому результату правила не применялись.");
    expect(await (await request.get((await newReport.getAttribute("href"))!)).body()).toEqual(
      bytes
    );
    const disabledEvidence = await request.get((await activeEvidenceLink.getAttribute("href"))!);
    expect(await disabledEvidence.json()).toMatchObject({ applied_rule_versions: [] });
    await writeFile(info.outputPath("supplier-rule-disabled.json"), await disabledEvidence.body());
  } finally {
    await nextTab.close();
  }

  const independentTab = await browser.newPage();
  try {
    await independentTab.goto(new URL(sharedUrl!, permalink).toString());
    const shared = independentTab.getByRole("region", { name: "Сдача сравнения поставщиков" });
    await expect(shared).toContainText("Выполненные проверки");
    await expect(shared).toContainText("версия материалов 2");
    await expect(shared).toContainText(artifact!.sha256);
    await expect(shared.getByRole("status")).toContainText("Результат принят");
    await expect(shared.getByRole("link", { name: "Исходное сообщение Kosmora" })).toHaveCount(0);
    const sharedDownload = await shared
      .getByRole("link", { name: "supplier-comparison.csv" })
      .getAttribute("href");
    expect(await (await request.get(sharedDownload!)).body()).toEqual(bytes);
    await independentTab.reload();
    await expect(shared.getByRole("status")).toContainText("Результат принят");
    await independentTab.goto(permalink);
    await expect(
      independentTab.getByRole("status").filter({ hasText: /Результат принят владельцем/ })
    ).toHaveText(receipt!);
    await independentTab.getByRole("link", { name: "Исходное сообщение Kosmora" }).click();
    const sourceId = new URL(original!, permalink).searchParams.get("message");
    await expect(independentTab.locator("#chat-message-" + sourceId)).toBeFocused();
    await expect(independentTab.locator("#chat-message-" + sourceId)).toContainText(question);
  } finally {
    await independentTab.close();
  }
  await downloaded.saveAs(info.outputPath("supplier-comparison.csv"));
  await writeFile(info.outputPath("supplier-evidence.json"), await evidence.body());
  await writeFile(
    info.outputPath("supplier-acceptance.json"),
    JSON.stringify(
      {
        work_id: workId,
        source_url: original,
        task_url: new URL(permalink).pathname + new URL(permalink).search,
        delivery_url: sharedUrl,
        materials_version: accepted.supplier_handoff?.materials_version,
        work_version_at_review: runtime.version,
        work_version_after_acceptance: accepted.version,
        accepted_at: accepted.result_accepted_at,
        accepted_by: accepted.result_accepted_by,
        rejected_stale_version: runtime.version - 1,
        artifact
      },
      null,
      2
    ) + "\n"
  );
  for (const name of [
    "supplier-comparison.csv",
    "supplier-evidence.json",
    "supplier-acceptance.json",
    "supplier-rule-active.csv",
    "supplier-rule-active.json",
    "supplier-rule-disabled.json"
  ]) {
    await info.attach(name, {
      path: info.outputPath(name),
      contentType: name.endsWith(".csv") ? "text/csv" : "application/json"
    });
  }
});

test("reviewing a rejected new-project handoff reuses the project and reloads its materials", async ({
  page,
  request
}) => {
  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  await page.goto("/?mode=kosmora");
  await page.getByRole("textbox", { name: "Сообщение Kosmora" }).fill(
    JSON.stringify({
      requirements: [{ itemId: "00123", label: "Крепёж", quantity: 10, unit: "шт" }]
    })
  );
  await page.getByRole("button", { name: "Отправить", exact: true }).click();

  let projectId: string | undefined;
  const versions: number[] = [];
  await page.route("**/api/v1/projects/*/work/supplier-handoff", async (route) => {
    const path = new URL(route.request().url()).pathname.split("/");
    const destination = path[4]!;
    const body = route.request().postDataJSON() as { materials_version: number };
    versions.push(body.materials_version);
    if (!projectId) {
      projectId = destination;
      const changed = await request.put(`/api/v1/projects/${destination}/materials`, {
        data: { version: 0, instructions: "Уточнённая инструкция проекта.", attachments: [] }
      });
      expect(changed.status()).toBe(200);
    }
    expect(destination).toBe(projectId);
    await route.continue();
  });
  await page.getByRole("button", { name: "Сравнить поставщиков в Koswork" }).click();
  const handoff = page.getByRole("region", { name: "Передача в Koswork" });
  const create = handoff.getByRole("button", { name: "Создать задачу сравнения" });
  await create.click();
  await expect(handoff.getByRole("alert")).toContainText("Материалы проекта изменились.");
  await expect(handoff.getByText("Уточнённая инструкция проекта.")).toBeVisible();
  await expect(handoff.getByRole("combobox", { name: "Проект" })).toHaveValue(projectId!);
  await create.click();
  await expect(page).toHaveURL(/[?&]work=[^&]+/);
  expect(versions).toEqual([0, 1]);
  const workId = new URL(page.url()).searchParams.get("work");
  const accepted = await request.get(`/api/v1/projects/${projectId}/work/${workId}`);
  expect(accepted.status()).toBe(200);
  expect(await accepted.json()).toMatchObject({
    supplier_handoff: { materials_version: 1 },
    materials: { version: 1, instructions: "Уточнённая инструкция проекта." }
  });
});

test("resumes an incomplete comparison in the same task after reload and a lost answer response", async ({
  page,
  request
}) => {
  test.setTimeout(60000);
  const created = await request.post("/api/v1/projects/empty", {
    data: { title: "Уточнение " + crypto.randomUUID(), client_project_id: crypto.randomUUID() }
  });
  expect(created.status()).toBe(201);
  const { project } = (await created.json()) as { project: { id: string } };
  const base = "/api/v1/projects/" + project.id;
  expect(
    (
      await request.put(base + "/autonomy-profile", {
        data: { base_level: "A2", overrides: [], expected_version: 1 }
      })
    ).status()
  ).toBe(200);
  const requirement = { itemId: "00123", label: "Крепёж", quantity: 10, unit: "шт" };
  const offer = (supplier: string, unitPrice: number) => ({
    supplier,
    currency: "RUB",
    deliveryDays: 4,
    additionalCosts: [],
    lines: [{ itemId: requirement.itemId, quantity: 10, unit: "шт", unitPrice }]
  });
  const initial = JSON.stringify({ requirements: [requirement], offers: [offer("Альфа", 1970)] });
  const answer = JSON.stringify({ offers: [offer("Бета", 1800)] });
  await page.goto("/?mode=kosmora");
  await page.getByLabel("Сообщение Kosmora").fill(initial);
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await page.getByRole("button", { name: "Сравнить поставщиков в Koswork" }).click();
  const preview = page.getByRole("region", { name: "Передача в Koswork" });
  await preview.getByRole("combobox", { name: "Проект" }).selectOption(project.id);
  await preview.getByRole("button", { name: "Создать задачу сравнения" }).click();

  const clarification = page.getByRole("form", { name: "Уточнение сравнения поставщиков" });
  await expect(clarification).toContainText("дополнительное предложение");
  const permalink = page.url();
  const workId = new URL(permalink).searchParams.get("work");
  expect(workId).toBeTruthy();
  const workUrl = base + "/work/" + workId;
  const before = await (await request.get(workUrl)).json();
  expect(before.status).toBe("blocked");
  expect((await request.get(workUrl + "/files/supplier-comparison.csv")).status()).toBe(404);
  await page.reload();
  await expect(clarification).toBeVisible();
  await expect(page).toHaveURL(permalink);

  const submit = clarification.getByRole("button", { name: "Продолжить сравнение" });
  const editor = clarification.getByLabel("Недостающие данные JSON");
  await editor.fill('{"offers":[]}');
  await submit.click();
  await expect(
    page.getByText("Добавьте недостающие данные в JSON.", { exact: false })
  ).toBeVisible();
  await expect(editor).toHaveValue('{"offers":[]}');
  const stale = await request.post(workUrl + "/supplier-answer", {
    data: { expected_version: before.version + 1, answer }
  });
  expect(stale.status()).toBe(409);
  expect(await stale.json()).toEqual({ error: "STALE_EXECUTION" });

  let posts = 0;
  let responseStatus = 0;
  await page.route("**/supplier-answer", async (route) => {
    posts++;
    responseStatus = (await route.fetch()).status();
    await route.abort();
  });
  await editor.fill(answer);
  await submit.click();
  const section = page.getByRole("region", { name: "Сдача сравнения поставщиков" });
  await expect(section.getByRole("link", { name: "supplier-comparison.csv" })).toBeVisible();
  expect(posts).toBe(1);
  expect(responseStatus).toBe(200);

  const final = await (await request.get(workUrl)).json();
  expect(final).toMatchObject({
    id: workId,
    request: { goal: initial },
    supplier_handoff: before.supplier_handoff,
    supplier_clarification: { question: before.supplier_clarification.question, answer }
  });
  const input = await (await request.get(workUrl + "/files/supplier-input.json")).json();
  expect(input).toEqual({
    requirements: [requirement],
    offers: [offer("Альфа", 1970), offer("Бета", 1800)]
  });
  const duplicate = await request.post(workUrl + "/supplier-answer", {
    data: { expected_version: before.version, answer }
  });
  expect((await duplicate.json()).version).toBe(final.version);
  await expect(page).toHaveURL(permalink);
  await expect(section).toContainText("Уточнение владельца");
});
