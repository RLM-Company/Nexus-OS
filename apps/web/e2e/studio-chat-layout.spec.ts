import { expect, test } from "@playwright/test";

for (const surface of ["sites", "games"] as const) {
  test(`Studio ${surface}: prepare a brief before selecting a project`, async ({ page }) => {
    await page.goto("/?surface=" + surface);
    await page.getByRole("button", { name: "Рабочая область", exact: true }).click();
    const builder = page.locator("[data-builder]").first();
    const prompt = builder.getByRole("textbox", { name: "Что создаём?", exact: true });
    await builder.locator(".build-gallery button").first().click();
    await expect(prompt).toBeFocused();
    const idea = await prompt.inputValue();
    expect(idea.length).toBeGreaterThan(20);
    const settings = builder.getByRole("button", {
      name: surface === "sites" ? "Структура и стиль" : "Движок и стиль"
    });
    await settings.click();
    await expect(
      builder.getByRole("combobox", { name: surface === "sites" ? "Тип сайта" : "Движок игры" })
    ).toBeVisible();
    await settings.click();
    await expect(prompt).toHaveValue(idea);
    if (!(await builder.locator(".build-project select").inputValue()))
      await expect(builder.locator(".build-send")).toBeDisabled();
  });
}

test("Studio agent carries messages and references into a continuing chat", async ({ page }) => {
  await page.goto("/?surface=sites");
  await page.evaluate(() => {
    const original = window.fetch;
    let run = 0;
    window.fetch = (url, init) => {
      // The shell loads the chat list concurrently. Only stub the Studio conversation.
      const path = String(url);
      const send =
        init?.method === "POST" &&
        (path === "/api/v1/chats" || path === "/api/v1/chats/demo/messages");
      const read = (init?.method ?? "GET") === "GET" && path === "/api/v1/chats/demo";
      if (!send && !read) return original(url, init);
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        if (
          !run &&
          (!body.initial_message.includes("Архитектура") || body.attachments.length !== 1)
        )
          throw Error();
        if (run && (!String(url).endsWith("/demo/messages") || body.content !== "Уточни"))
          throw Error();
        return Promise.resolve(Response.json({ chat: { id: "demo" }, run_id: String(++run) }));
      }
      return Promise.resolve(
        Response.json({
          messages: [
            { run_id: String(run), role: "assistant", content: "План " + run, status: "completed" }
          ]
        })
      );
    };
  });
  const input = page.getByLabel("Сообщение агенту");
  const png = await page.locator(".room-title").screenshot();
  await page
    .locator(".room-controls input")
    .setInputFiles({ name: "ref.png", mimeType: "image/png", buffer: png });
  await expect(page.locator(".room-pins img")).toBeVisible();
  await input.fill("Архитектура");
  await input.press("Enter");
  await expect(page.getByText("План 1", { exact: true })).toBeVisible();
  await input.fill("Уточни");
  await input.press("Enter");
  await expect(page.getByText("План 2", { exact: true })).toBeVisible();
  await page
    .locator(".room-log article")
    .last()
    .getByRole("button", { name: /Собрать сайт/ })
    .click();
  await expect(page.getByLabel("Что создаём?")).toHaveValue("План 2");
});

test("Studio preserves independent unsent agent drafts across sidebar switches", async ({
  page
}) => {
  await page.goto("/?surface=sites");
  const field = page.getByRole("textbox", { name: "Сообщение агенту" });
  const tools = page.locator("button.sidebar-tool");
  await field.fill("Сайт выставки");
  await tools.filter({ hasText: /^Games$/ }).click();
  await expect(field).toHaveValue("");
  await field.fill("Игровая механика");
  await tools.filter({ hasText: /^Сайты$/ }).click();
  await expect(field).toHaveValue("Сайт выставки");
  await tools.filter({ hasText: /^Games$/ }).click();
  await expect(field).toHaveValue("Игровая механика");
});
