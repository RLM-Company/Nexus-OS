import { createHash } from "node:crypto";
import { test, expect } from "@playwright/test";

test("new-chat mode preserves draft, stores Work and stays between title and actions", async ({
  page
}) => {
  await page.goto("/");
  const input = page.getByLabel("Сообщение Kosmora", { exact: true });
  await expect(input).toBeEnabled();
  const modes = page.getByRole("group", { name: "Режим нового чата" });
  await input.fill("Режим работы " + crypto.randomUUID().slice(0, 6));
  const draft = await input.inputValue();
  await modes.getByRole("button", { name: "Work", exact: true }).click();
  await expect(modes.getByRole("button", { name: "Work", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await expect(input).toHaveValue(draft);
  await expect(page).toHaveURL(/mode=work/);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const title = await page.locator(".topbar h1").boundingBox();
    const toggle = await modes.boundingBox();
    const actions = await page.locator(".topbar-actions").boundingBox();
    if (width > 600) {
      expect(title!.x + title!.width).toBeLessThanOrEqual(toggle!.x + 1);
      expect(toggle!.x + toggle!.width).toBeLessThanOrEqual(actions!.x + 1);
    } else {
      expect(toggle!.y).toBeGreaterThanOrEqual(
        Math.max(title!.y + title!.height, actions!.y + actions!.height)
      );
      expect(toggle!.x + toggle!.width / 2).toBeCloseTo(width / 2, 0);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
    await page.screenshot({ path: `../../qa/koswork-header-${width}.png` });
  }
  const creation = page.waitForRequest(
    (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/v1/chats"
  );
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  expect((await creation).postDataJSON().mode).toBe("work");
  await expect(modes).toHaveCount(0);
});

test("sidebar drag, keyboard, persistence and outlined unframed brand", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/");
  const handle = page.getByRole("separator", { name: "Ширина боковой панели" });
  await expect(handle).toHaveAttribute("aria-valuenow", "244");
  const box = await handle.boundingBox();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + 160);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width / 2 + 70, box!.y + 160, { steps: 8 });
  await page.mouse.up();
  await expect(handle).toHaveAttribute("aria-valuenow", "314");
  expect((await page.locator(".sidebar").boundingBox())!.width).toBe(314);
  const sidebar = (await page.locator(".sidebar").boundingBox())!;
  // Orbit floats the panel 12px from the window and keeps an 8px content gap.
  expect((await page.locator(".workspace").boundingBox())!.x).toBe(sidebar.x + sidebar.width + 8);
  await handle.focus();
  await handle.press("ArrowRight");
  await expect(handle).toHaveAttribute("aria-valuenow", "322");
  await page.reload();
  await expect(handle).toHaveAttribute("aria-valuenow", "322");
  await expect(page.locator(".brand-mark img")).toHaveCount(0);
  const logo = page.locator(".brand-mark svg").first();
  await expect(logo).toBeVisible();
  await expect(logo.locator(".orbit-triad")).toHaveAttribute("fill", /^url\(#.+\)$/);
  expect(
    await page
      .locator(".brand-mark")
      .first()
      .evaluate((el) => getComputedStyle(el).borderTopWidth)
  ).toBe("0px");
  await page.screenshot({ path: "../../qa/koswork-sidebar-outline.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.locator(".sidebar")).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(handle).toHaveAttribute("aria-valuenow", "322");
  await handle.press("Home");
  await expect(handle).toHaveAttribute("aria-valuenow", "190");
  await handle.press("End");
  await expect(handle).toHaveAttribute("aria-valuenow", "420");
});

test("effort drag commits once on release and failed save restores previous value", async ({
  page
}) => {
  let effort: string | null = null;
  let saves = 0;
  let fail = false;
  await page.route("**/api/v1/personal-settings", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({
      json: {
        ...data,
        execution: { ...data.execution, turbo: false },
        reasoning: { effort, supported_efforts: ["low", "medium", "high"] }
      }
    });
  });
  await page.route("**/api/v1/personal-settings/reasoning", async (route) => {
    saves++;
    if (fail) return route.fulfill({ status: 503, json: { error: "unavailable" } });
    effort = route.request().postDataJSON().effort;
    await route.fulfill({ json: { effort, supported_efforts: ["low", "medium", "high"] } });
  });
  await page.goto("/");
  await expect(page.getByLabel("Выбор модели", { exact: true })).toHaveAttribute(
    "aria-disabled",
    "false"
  );
  await page.getByLabel("Выбор модели", { exact: true }).click();
  const slider = page.getByRole("slider", { name: "Уровень усилий" });
  await expect(slider).toBeEnabled();
  await slider.scrollIntoViewIfNeeded();
  const box = await slider.boundingBox();
  await page.mouse.move(box!.x + 8, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width - 8, box!.y + box!.height / 2, { steps: 12 });
  await expect(slider).toHaveAttribute("aria-valuetext", "Высокое");
  expect(saves).toBe(0);
  await page.mouse.up();
  await expect(slider).toBeEnabled();
  expect(effort).toBe("high");
  expect(saves).toBe(1);
  await page.screenshot({ path: "../../qa/koswork-effort-slider.png" });
  fail = true;
  await slider.focus();
  await slider.press("Home");
  await expect(page.getByText("Усилия не изменены. Повторите выбор.")).toBeVisible();
  await expect(slider).toHaveAttribute("aria-valuetext", "Высокое");
  expect(effort).toBe("high");
  expect(saves).toBe(2);
});

test("usage analytics shows real counters, filters rows, opens details and fits mobile", async ({
  page
}) => {
  const row = {
    kind: "model",
    chat_id: "chat-42",
    run_id: "run-42",
    provider_id: "mock",
    model_id: "mock-model",
    status: "committed",
    input_tokens: 120,
    output_tokens: 80,
    reserved_tokens: 0,
    created_at: "2026-10-18T10:00:00Z"
  };
  await page.route("**/api/v1/personal-settings/usage", (route) =>
    route.fulfill({
      json: {
        summary: {
          model_tokens_or_upper_bound: 200,
          translation_tokens_or_upper_bound: 0,
          in_flight_or_uncertain_holds: 50,
          total_counted_tokens: 250,
          max_total_tokens: 1000
        },
        rows: [
          row,
          {
            ...row,
            run_id: "run-43",
            model_id: "other-model",
            status: "reserved",
            input_tokens: null,
            output_tokens: null,
            reserved_tokens: 50
          }
        ]
      }
    })
  );
  await page.goto("/personal-settings#account-usage");
  await expect(page.getByLabel("Показатели использования")).toContainText("250");
  await expect(
    page.getByRole("progressbar", { name: "Использование персонального лимита" })
  ).toHaveAttribute("value", "250");
  await page.getByRole("combobox", { name: "Состояние запроса" }).click();
  await page.getByRole("option", { name: "Учтено", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Показано" })).toHaveText(
    "Показано 1 из 2 последних попыток"
  );
  const detail = page.getByRole("button", { name: "Подробнее о запросе run-42", exact: true });
  await detail.click();
  const dialog = page.getByRole("dialog", { name: "Подробности запроса" });
  await expect(dialog).toContainText("chat-42");
  await expect(dialog).toContainText("120");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(detail).toBeFocused();
  await page.getByLabel("Поиск по модели или запросу").fill("missing");
  await expect(page.getByText("По выбранным фильтрам запросов нет.")).toBeVisible();
  await page.getByRole("button", { name: "Сбросить всё" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Показано" })).toHaveText(
    "Показано 2 из 2 последних попыток"
  );
  await page.screenshot({ path: "../../qa/koswork-account-desktop.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.screenshot({ path: "../../qa/koswork-account-mobile.png", fullPage: true });
});

for (const lostResponses of [1, 2]) {
  test(`recovers a Work handoff after ${lostResponses} lost responses and downloads the finished file`, async ({
    page,
    request
  }) => {
    const goal = "Подготовь краткое резюме условий поставки";
    const file = { name: "terms.txt", content: "Поставка по будням и по согласованному адресу." };
    const created = await request.post("/api/v1/chats", {
      data: {
        initial_message: goal,
        client_message_id: crypto.randomUUID(),
        mode: "work",
        attachments: [file]
      }
    });
    expect(created.status()).toBe(201);
    const { chat, user_message: source } = (await created.json()) as {
      chat: { id: string };
      user_message: { id: string };
    };
    const endpoint = `/api/v1/chats/${chat.id}/messages/${source.id}/work`;
    const wrongOwner = await request.post(endpoint, {
      headers: { "x-kosmora-e2e-chat-owner": "b" }
    });
    expect(wrongOwner.status()).toBe(404);

    let receipt: { id: string; project_id: string } | undefined;
    let attempts = 0;
    await page.route(`**${endpoint}`, async (route) => {
      const response = await route.fetch();
      if (!receipt) {
        expect(response.status()).toBe(201);
        receipt = await response.json();
      } else {
        expect(response.status()).toBe(200);
        expect(await response.json()).toEqual(receipt);
      }
      attempts += 1;
      if (attempts <= lostResponses) await route.abort("connectionreset");
      else await route.fulfill({ response });
    });
    const chatLink = `/?chat=${chat.id}`;
    await page.goto(chatLink);
    const transfer = page.getByRole("button", { name: "Передать поручение в Koswork" });
    await expect(transfer).toBeVisible();
    if (lostResponses === 1) {
      await expect(page.locator(".message.assistant .response-actions")).toBeVisible();
      await page.locator(".messages").evaluate((element) => {
        element.scrollTop = 0;
      });
      await page.evaluate(() => document.fonts.ready);
      await page.locator(".message.user").scrollIntoViewIfNeeded();
      await page.screenshot({ path: "../../qa/user-message-clean-desktop.png", fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator(".messages").evaluate((element) => {
        element.scrollTop = 0;
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
      await page.locator(".message.user").scrollIntoViewIfNeeded();
      await page.screenshot({ path: "../../qa/user-message-clean-mobile.png", fullPage: true });
      await page.setViewportSize({ width: 1280, height: 720 });
    }

    await transfer.click();
    if (lostResponses === 2) {
      await expect(
        page.getByRole("alert").filter({ hasText: "Не удалось подтвердить передачу" })
      ).toBeVisible();
      expect(attempts).toBe(2);
      await page.reload();

      await transfer.click();
    }
    await expect.poll(() => receipt?.id).toBeTruthy();
    const card = page.locator(".work-inline");
    await expect(card.locator(".wi-top [data-state]")).toBeVisible();
    await expect(page).toHaveURL(new RegExp("chat=" + chat.id));
    await page.reload();
    await expect(card.getByRole("link", { name: /К проекту/ })).toBeVisible();
    await card.getByRole("link", { name: /К проекту/ }).click();
    await expect(page).toHaveURL(new RegExp(`work=${receipt!.id}`));
    expect(attempts).toBe(lostResponses + 1);
    await expect(page.getByRole("link", { name: "Исходное поручение из чата" })).toHaveAttribute(
      "href",
      `/?chat=${chat.id}&message=${source.id}`
    );
    const workPath = `/api/v1/projects/${receipt!.project_id}/work`;
    const works = (await (await request.get(workPath)).json()) as { items: { id: string }[] };
    expect(works.items.map(({ id }) => id)).toEqual([receipt!.id]);
    const work = (await (await request.get(`${workPath}/${receipt!.id}`)).json()) as {
      request: { goal: string };
      materials: { attachments: (typeof file)[] };
      chat_source: {
        chat_id: string;
        message_id: string;
        files: { name: string; sha256: string }[];
      };
    };
    expect(work.request.goal).toBe(goal);
    expect(work.materials.attachments).toEqual([file]);
    expect(work.chat_source).toMatchObject({ chat_id: chat.id, message_id: source.id });
    expect(work.chat_source.files).toEqual([
      { name: file.name, sha256: createHash("sha256").update(file.content).digest("hex") }
    ]);
    await page.reload();
    const selectedWorkUrl = `${workPath}/${receipt!.id}`;
    const instructions = "Включить адрес, срок и вопросы к поставщику отдельными пунктами.";
    await page.getByText("Уточнить план", { exact: true }).click();
    await page.getByLabel("Условия выполнения").fill(instructions);
    const originalPlan = (await (await request.get(selectedWorkUrl)).json()) as { version: number };
    await page.route(
      `**${selectedWorkUrl}/plan`,
      async (route) => {
        const response = await route.fetch();
        expect(response.ok()).toBe(true);
        await route.abort("connectionreset");
      },
      { times: 1 }
    );
    await page.getByRole("button", { name: "Сохранить план", exact: true }).click();
    await expect(page.getByRole("paragraph").filter({ hasText: instructions })).toBeVisible();
    const stale = await request.put(`${selectedWorkUrl}/plan`, {
      data: { version: originalPlan.version, instructions: "Старое изменение из второй вкладки" }
    });
    expect(stale.status()).toBe(409);
    await page.reload();
    await expect(page.getByRole("paragraph").filter({ hasText: instructions })).toBeVisible();
    await page.getByRole("button", { name: "Подтвердить план", exact: true }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "Профиль проекта запрещает сохранение файлов" })
    ).toBeVisible();
    const workUrl = `${workPath}/${receipt!.id}`;
    const blocked = (await (await request.get(workUrl)).json()) as { model_requests: number };
    const policy = await request.put(`/api/v1/projects/${receipt!.project_id}/autonomy-profile`, {
      data: { base_level: "A2", overrides: [], expected_version: 1 }
    });
    expect(policy.status()).toBe(200);
    await page.getByRole("button", { name: "Продолжить", exact: true }).click();
    const download = page.getByRole("link", { name: "result.md", exact: true });
    await expect(download).toBeVisible({ timeout: 20000 });
    const downloadPath = await download.getAttribute("href");
    const result = await request.get(downloadPath!);
    expect(result.ok()).toBe(true);
    expect(await result.text()).toContain("# Kosmora mock");
    await page.getByRole("button", { name: "Принять результат", exact: true }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Результат принят владельцем" })
    ).toBeVisible();
    const acceptedWork = (await (await request.get(workUrl)).json()) as {
      version: number;
      model_requests: number;
      result_accepted_at: string;
    };
    expect(acceptedWork.model_requests).toBe(blocked.model_requests);
    expect(acceptedWork.result_accepted_at).toBeTruthy();
    const feedback = "BIZ-CORE: добавь приёмку по будним дням";
    await page.getByText("Доработать результат", { exact: true }).click();
    await page.getByLabel("Замечания к результату").fill(feedback);
    let createdRevision: { id: string } | undefined;
    await page.route(
      `**${workUrl}/result/revise`,
      async (route) => {
        const accepted = await route.fetch();
        expect(accepted.status()).toBe(201);
        createdRevision = (await accepted.json()) as { id: string };
        await route.abort("connectionreset");
      },
      { times: 1 }
    );
    await page.getByRole("button", { name: "Создать доработку", exact: true }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "Не удалось подтвердить доработку" })
    ).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Замечания к результату")).toBeVisible();
    await expect(page.getByLabel("Замечания к результату")).toHaveValue(feedback);
    const revisionResponse = page.waitForResponse((response) =>
      response.url().endsWith("/result/revise")
    );
    await page.getByRole("button", { name: "Создать доработку", exact: true }).click();
    const response = await revisionResponse;
    expect(response.status()).toBe(200);
    const revision = (await response.json()) as {
      id: string;
      revision_source: { work_id: string; version: number; files: { sha256: string }[] };
    };
    expect(revision.revision_source).toMatchObject({
      work_id: receipt!.id,
      version: acceptedWork.version
    });
    const original = await result.text();
    expect(revision.id).toBe(createdRevision?.id);
    expect(revision.revision_source.files[0]?.sha256).toBe(
      createHash("sha256").update(original).digest("hex")
    );
    const repeatRevision = await request.post(`${workUrl}/result/revise`, {
      data: { version: acceptedWork.version, feedback }
    });
    expect(repeatRevision.status()).toBe(200);
    expect((await repeatRevision.json()).id).toBe(revision.id);
    await expect(page).toHaveURL(new RegExp(`work=${revision.id}`));
    await page.reload();
    await expect(page.getByRole("link", { name: /Предыдущий результат, версия/ })).toBeVisible();
    await expect(download).toBeVisible({ timeout: 20000 });
    expect(await (await request.get((await download.getAttribute("href"))!)).text()).toContain(
      "Приёмка проводится по будним дням"
    );
    expect(await (await request.get(downloadPath!)).text()).toBe(original);
    const revisions = (await (await request.get(workPath)).json()) as { items: { id: string }[] };
    expect(revisions.items.map(({ id }) => id).sort()).toEqual([receipt!.id, revision.id].sort());
    expect((await (await request.get(workUrl)).json()).result_accepted_at).toBe(
      acceptedWork.result_accepted_at
    );
  });
}

test("revises a project Work result while keeping the original materials and files", async ({
  page,
  request
}) => {
  const projectId = crypto.randomUUID();
  const project = "/api/v1/projects/" + projectId;
  const created = await request.post("/api/v1/projects/empty", {
    data: { title: "Сверка результата проекта", client_project_id: projectId }
  });
  expect(created.status()).toBe(201);
  const originalInstructions = "Сохранить условие поставки по будням.";
  const material = { name: "terms.txt", content: "Срок отгрузки четыре рабочих дня." };
  expect(
    (
      await request.put(project + "/materials", {
        data: { version: 0, instructions: originalInstructions, attachments: [material] }
      })
    ).status()
  ).toBe(200);
  await page.goto("/?project=" + projectId + "&view=plan&mode=work");
  const panel = page.getByRole("region", { name: "Выполнение задачи Manager" });
  await panel.getByLabel("Задача для выполнения").fill("Создай условия поставки");
  await panel.getByRole("button", { name: "Создать файлы", exact: true }).click();
  await panel.getByText("Уточнить план", { exact: true }).click();
  const notes = "Отдельно вывести условия приёмки проекта.";
  await panel.getByLabel("Условия выполнения").fill(notes);
  await panel.getByRole("button", { name: "Сохранить план", exact: true }).click();
  await expect(panel.getByRole("paragraph").filter({ hasText: notes })).toBeVisible();
  await panel.getByRole("button", { name: "Подтвердить план", exact: true }).click();
  await expect(
    panel.getByRole("alert").filter({ hasText: "Профиль проекта запрещает сохранение" })
  ).toBeVisible();
  expect(
    (
      await request.put(project + "/autonomy-profile", {
        data: { expected_version: 1, overrides: [], base_level: "A2" }
      })
    ).status()
  ).toBe(200);
  await panel.getByRole("button", { name: "Продолжить", exact: true }).click();
  const link = panel.getByRole("link", { name: "result.md", exact: true });
  await expect(link).toBeVisible();
  const oldHref = (await link.getAttribute("href"))!;
  const baseline = await request.get(oldHref);
  expect(baseline.status()).toBe(200);
  const oldBytes = await baseline.body();
  const oldId = /\/work\/([^/]+)\/files\//.exec(oldHref)?.[1];
  expect(oldId).toBeTruthy();
  expect(
    (
      await request.put(project + "/materials", {
        data: { version: 1, instructions: "Замена для нового поручения.", attachments: [] }
      })
    ).status()
  ).toBe(200);

  await panel.getByText("Доработать результат", { exact: true }).click();
  await panel.getByLabel("Замечания к результату").fill("BIZ-CORE: добавь приёмку по будним дням");
  const revised = page.waitForResponse((response) => response.url().endsWith("/result/revise"));
  await panel.getByRole("button", { name: "Создать доработку", exact: true }).click();
  const response = await revised;
  expect(response.status()).toBe(201);
  const work = await response.json();
  expect(work).toMatchObject({
    materials: { version: 1, instructions: originalInstructions },
    revision_source: {
      work_id: oldId,
      files: [{ name: "result.md", sha256: createHash("sha256").update(oldBytes).digest("hex") }]
    }
  });
  expect(work.chat_source).toBeUndefined();
  expect(work.materials.attachments).toContainEqual(material);
  expect(work.materials.attachments).toContainEqual({
    name: "previous-result.md",
    content: oldBytes.toString("utf8")
  });
  await expect(page).toHaveURL(new RegExp("work=" + work.id));
  await expect(panel.getByRole("link", { name: "Исходное поручение из чата" })).toHaveCount(0);
  await expect(link).toBeVisible();
  const nextHref = (await link.getAttribute("href"))!;
  expect(await (await request.get(nextHref)).text()).toContain("Приёмка проводится по будним дням");
  expect(await (await request.get(oldHref)).body()).toEqual(oldBytes);
  await page.reload();
  await expect(link).toHaveAttribute("href", nextHref);
  await panel.getByRole("link", { name: /Предыдущий результат, версия/ }).click();
  await expect(link).toHaveAttribute("href", oldHref);
});
