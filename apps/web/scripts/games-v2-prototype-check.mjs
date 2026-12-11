import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [],
    external = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (/^https?:/i.test(request.url())) external.push(request.url());
  });
  await page.goto(new URL("../../../GAMES_2_0/PROTOTYPE.html", import.meta.url).href);
  await page.getByRole("button", { name: "game.js", exact: true }).click();
  assert.match(await page.locator("#source").innerText(), /Prototype/);
  await page.getByRole("button", { name: "Scene", exact: true }).click();
  await page.locator("#x").fill("3");
  await page.getByRole("button", { name: "Diff", exact: true }).click();
  assert.match(await page.locator("#changes").innerText(), /"x": 3/);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  assert.ok(await page.locator("#canvas").isVisible());
  await page.locator("#prompt").fill("Проверка");
  await page.locator("#send").click();
  assert.match(await page.locator("#reply").innerText(), /Проверка/);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log("G02 prototype checks passed");
} finally {
  await browser.close();
}
