import { expect, it } from "vitest";
import { defaultMiniApp, parseMiniApp } from "@cosmora/contracts";
import { createMiniAppFrame, miniAppView } from "./app-frame";
it("serializes data rather than executable markup and denies network access", () => {
  const app = parseMiniApp({
    version: 1,
    initial: {},
    controls: [{ kind: "text", text: "</script><img src=x onerror=alert(1)>" }]
  })!;
  const html = createMiniAppFrame(miniAppView(app, app.initial), "a".repeat(32), "b".repeat(32));
  expect(html).toContain("connect-src 'none'");
  expect(html).toContain("form-action 'none'");
  expect(html).toContain("worker-src 'none'");
  expect(html).not.toContain("<img");
  expect(html).not.toContain("unsafe-eval");
  expect(html).not.toContain("unsafe-inline");
  expect(html).toContain("\\u003c/script\\u003e");
});
it("derives rendered values and marks invalid division without claiming a result", () => {
  const app = defaultMiniApp();
  const view = miniAppView(app, { count: 3, target: 10 });
  expect(view[3]).toMatchObject({ kind: "progress", value: 3, max: 10 });
  expect(miniAppView(app, { count: 3, target: 0 })[3]).toMatchObject({ kind: "output", text: "—" });
});
