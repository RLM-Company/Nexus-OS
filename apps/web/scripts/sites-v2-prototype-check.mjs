import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const url = new URL("../../../SITES_2_0/PROTOTYPE.html", import.meta.url);
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  const external = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (/^https?:/i.test(request.url())) external.push(request.url());
  });
  await page.goto(url.href);
  await page.getByRole("button", { name: "Pages", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: /index.html/ }).count(), 0);
  await page.getByRole("button", { name: "Pages", exact: true }).click();
  await page.getByRole("button", { name: /projects.html/ }).click();
  assert.equal(await page.locator("#page-picker").inputValue(), "pages/projects.html");
  await page.locator("#prop-text").fill("Updated projects");
  await page.locator("#prop-text").press("Tab");
  assert.equal(await page.locator('[data-text="gallery"]').textContent(), "Updated projects");
  await page.getByRole("button", { name: "Diff", exact: true }).click();
  assert.match(await page.locator("#diff-list").innerText(), /Updated projects/);
  await page.getByRole("button", { name: "Отменить последнее" }).click();
  assert.equal(await page.locator('[data-text="gallery"]').textContent(), "Selected projects");
  await page.getByRole("button", { name: /main.css/ }).click();
  await page.locator("#code-editor").fill("body { color: red; }");
  await page.getByRole("button", { name: /app.js/ }).click();
  await page.getByRole("button", { name: /main.css/ }).click();
  assert.equal(await page.locator("#code-editor").inputValue(), "body { color: red; }");
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await page.getByRole("button", { name: "Телефон", exact: true }).click();
  assert.equal(await page.locator("#surface").getAttribute("data-viewport"), "phone");
  assert.ok((await page.locator("#surface").boundingBox()).width <= 375);
  await page.getByRole("button", { name: "Публикация", exact: true }).click();
  assert.ok(await page.getByRole("dialog").isVisible());
  assert.match(await page.getByRole("dialog").innerText(), /Сайт не опубликован/);
  await page.getByRole("button", { name: "Закрыть", exact: true }).click();
  await page.locator("#theme").click();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Файлы", exact: true }).click();
  assert.equal(await page.locator("#toggle-files").getAttribute("aria-expanded"), "true");
  await page.getByRole("button", { name: "Агент", exact: true }).click();
  assert.equal(await page.locator("#toggle-files").getAttribute("aria-expanded"), "false");
  assert.equal(await page.locator("#toggle-agent").getAttribute("aria-expanded"), "true");
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log("S02 prototype interaction checks passed:", fileURLToPath(url));
} finally {
  await browser.close();
}
