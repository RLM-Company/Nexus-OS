import { test, expect } from "@playwright/test";
for (const width of [1440, 390])
  test(
    "Stars private initiative from server scheduler at " + width,
    async ({ page, request }, info) => {
      test.setTimeout(120000);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const id = crypto.randomUUID();
      const seed = await request.post("/api/v1/stars/organizations", {
        headers: { "idempotency-key": id },
        data: {
          client_request_id: id,
          configuration: {
            name: "Мастерская " + id.slice(0, 5),
            autonomy: "A3",
            departments: [
              { id: "d", name: "Исследования", parent_id: null, autonomy: "A2" },
              { id: "finance", name: "Финансы", parent_id: null, autonomy: "A2" }
            ],
            participants: [
              {
                id: "p",
                name: "Лира",
                kind: "agent",
                autonomy: "A2",
                agent_profile: {
                  function: "Аналитик",
                  behavior: "Проверяй факты",
                  instructions: "",
                  lifetime: "permanent"
                }
              }
            ],
            assignments: [
              {
                id: "other",
                participant_id: "p",
                department_id: "finance",
                manager_assignment_id: null,
                role: "executor",
                title: "Бухгалтер",
                autonomy: "A2"
              },
              {
                id: "job",
                participant_id: "p",
                department_id: "d",
                manager_assignment_id: null,
                role: "executor",
                title: "Аналитик",
                autonomy: "A2"
              }
            ]
          }
        }
      });
      expect(seed.ok(), await seed.text()).toBe(true);
      const { team_scope } = (await seed.json()) as { team_scope: string };
      await page.addInitScript(() => localStorage.setItem("stars.intro.18", "1"));
      await page.goto("/stars/organizations?team=" + encodeURIComponent(team_scope));
      const chat = page.locator('[data-destination="chat"]');
      await expect(chat).toBeAttached();
      if (!(await chat.isVisible()))
        await page.getByRole("button", { name: "Разделы Stars", exact: true }).click();
      await chat.click();

      const base = "/api/v1/stars/organizations/" + encodeURIComponent(team_scope);
      const bell = page.getByRole("button", { name: "Инициативы агентов", exact: true });
      await bell.click();
      const cadence = page.getByLabel("Частота для команды");
      await expect(cadence).toHaveValue("off");
      const now = new Date(Date.now() + 2200);
      const proposal = await request.post(base + "/initiatives", {
        data: {
          client_request_id: "remind",
          expected_organization_version: 1,
          assignment_id: "job",
          title: "Сверить расходы за неделю",
          goal: "Private input 97531",
          due_at: now.toISOString(),
          mode: "once"
        }
      });
      expect(proposal.ok(), await proposal.text()).toBe(true);
      const writes: string[] = [];
      page.on("request", (r) => {
        if (r.method() === "POST" && !r.url().includes("/watch/") && r.url().includes("/api/v1/"))
          writes.push(new URL(r.url()).pathname);
      });
      await expect
        .poll(
          async () =>
            (
              (await (await request.get(base + "/initiatives")).json()) as {
                items: { status: string }[];
              }
            ).items[0]?.status,
          { timeout: 35000, intervals: [500, 1000, 2000] }
        )
        .toBe("pending_review");
      await cadence.selectOption("normal");
      await expect(cadence).toHaveValue("normal");
      await expect
        .poll(
          async () =>
            ((await (await request.get(base + "/watch")).json()) as { items: unknown[] }).items
              .length,
          { timeout: 35000, intervals: [500, 1000, 2000] }
        )
        .toBe(1);
      await page.getByRole("button", { name: "Обновить список", exact: true }).click();
      const alert = page.getByRole("region", { name: "Предложения команды" });
      await expect(alert.getByText("Сверить расходы за неделю")).toBeVisible();
      await expect(alert).not.toContainText("Private input");
      await cadence.press("Escape");
      await expect(bell).toHaveAttribute("aria-expanded", "false");
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all([...document.images].map((img) => img.decode().catch(() => {})));
      });
      await page.screenshot({
        path: info.outputPath("watch-" + width + ".png"),
        animations: "disabled"
      });
      await alert.getByRole("button", { name: /Открыть расписание/ }).click();
      const schedule = page.getByRole("region", { name: "Инициативы организации", exact: true });
      await expect(schedule).toBeVisible();
      await expect(
        schedule.getByText("Сверить расходы за неделю · Предложение ожидает решения")
      ).toBeVisible();
      if (!(await chat.isVisible()))
        await page.getByRole("button", { name: "Разделы Stars", exact: true }).click();
      await chat.click();
      await alert.getByRole("button", { name: "Обсудить", exact: true }).click();
      const editor = page.getByLabel("Сообщение в чат", { exact: true });
      await expect(editor).toHaveValue(/обсудим напоминание/);
      await expect(editor).toBeFocused();
      await expect(page.getByText("Лира · Аналитик", { exact: true })).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Запросить ответ", exact: true })
      ).toHaveAttribute("aria-pressed", "false");
      // Only a separate, explicit send may post to the intended (non-default) position.
      expect(writes).toEqual([]);
      const sent = page.waitForResponse(
        (response) => response.url().endsWith("/messages") && response.request().method() === "POST"
      );
      await page.getByRole("button", { name: "Отправить", exact: true }).click();
      const receipt = await sent;
      expect(receipt.ok()).toBe(true);
      expect(receipt.request().postDataJSON()).toMatchObject({
        target: { kind: "direct", assignment_id: "job" }
      });
      expect(writes).toHaveLength(1);
      writes.length = 0;
      await expect(editor).toHaveValue("");
      await editor.fill("Не изменяй мой черновик");
      const back = page.getByRole("button", { name: "Общий чат", exact: true });
      await back.click();
      await alert.getByRole("button", { name: "Обсудить", exact: true }).click();
      await expect(editor).toHaveValue("Не изменяй мой черновик");
      await back.click();
      expect(writes).toEqual([]);
      await alert
        .getByRole("button", { name: width === 390 ? "Скрыть" : "Через час", exact: true })
        .click();
      await expect(alert).toHaveCount(0);
      // Opening the menu refreshes the state. Hold that read until the choice is saved.
      let resume!: () => void;
      const held = new Promise<void>((done) => {
        resume = done;
      });
      await page.route("**/watch", async (route) => {
        if (route.request().method() === "GET") await held;
        await route.continue();
      });
      const read = page.waitForRequest((r) => r.url().endsWith("/watch") && r.method() === "GET");
      try {
        await bell.click();
        await read;
        await cadence.selectOption("off");
        await expect(cadence).toHaveValue("off");
        expect(await (await request.get(base + "/watch")).json()).toMatchObject({
          cadence: "off",
          items: []
        });
      } finally {
        resume();
      }
      expect((await (await request.get(base + "/initiatives")).json()) as unknown).toMatchObject({
        items: [{ status: "pending_review" }]
      });
      expect(writes).toEqual([]);
    }
  );
