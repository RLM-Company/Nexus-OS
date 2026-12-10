import { describe, expect, it } from "vitest";
import {
  applyAppEvent,
  defaultMiniApp,
  evaluateAppExpression,
  parseAppState,
  parseMiniApp
} from "../src/mini-app.js";
import {
  parseAdaptiveWidget,
  applyAdaptivePatch,
  defaultAdaptiveProfile
} from "../src/adaptive-ui.js";

describe("bounded mini-app runtime", () => {
  it("supports sequential actions, arithmetic, input, and persistence schema", () => {
    const app = parseMiniApp(defaultMiniApp())!;
    const changed = applyAppEvent(app, app.initial, { type: "input", index: 1, value: 20 })!;
    const incremented = applyAppEvent(app, changed, { type: "click", index: 4 })!;
    expect(incremented).toEqual({ count: 1, target: 20 });
    expect(app.initial).toEqual({ count: 0, target: 10 });
    const widget = parseAdaptiveWidget({
      kind: "app",
      id: "tracker",
      title: "Tracker",
      width: 2,
      app,
      app_state: incremented
    });
    expect(widget?.app_state).toEqual(incremented);
    expect(applyAdaptivePatch(defaultAdaptiveProfile(), { add: [widget] })?.widgets[0]).toEqual(
      widget
    );
  });
  it("supports typed conditionals and transactional button actions", () => {
    const app = parseMiniApp({
      version: 1,
      initial: { n: 2, ok: false },
      controls: [
        {
          kind: "button",
          label: "Finish",
          actions: [
            { set: "n", value: { op: "mul", args: [{ var: "n" }, 2] } },
            { set: "ok", value: { op: "eq", args: [{ var: "n" }, 4] } }
          ]
        },
        {
          kind: "button",
          label: "Fail",
          actions: [
            { set: "n", value: 0 },
            { set: "n", value: { op: "div", args: [1, { var: "n" }] } }
          ]
        },
        { kind: "button", label: "Locked", disabled: true, actions: [{ set: "n", value: 99 }] }
      ]
    })!;
    expect(applyAppEvent(app, app.initial, { type: "click", index: 0 })).toEqual({
      n: 4,
      ok: true
    });
    expect(applyAppEvent(app, app.initial, { type: "click", index: 1 })).toBeNull();
    expect(applyAppEvent(app, app.initial, { type: "click", index: 2 })).toBeNull();
    expect(app.initial.n).toBe(2);
    expect(
      evaluateAppExpression(
        { op: "if", args: [false, { op: "div", args: [1, 0] }, 5] },
        app.initial
      )
    ).toBe(5);
  });
  it("rejects executable properties, unknown variables, unbounded expressions and unexpected events", () => {
    const app = defaultMiniApp();
    expect(parseMiniApp({ ...app, script: "alert(1)" })).toBeNull();
    expect(parseMiniApp({ ...app, initial: JSON.parse('{"__proto__":1}') as unknown })).toBeNull();
    expect(
      parseMiniApp({
        ...app,
        controls: [{ kind: "output", label: "X", value: { var: "missing" } }]
      })
    ).toBeNull();
    expect(
      parseMiniApp({
        ...app,
        controls: [
          {
            kind: "button",
            label: "Fetch",
            actions: [{ set: "count", value: { op: "fetch", args: [] } }]
          }
        ]
      })
    ).toBeNull();
    let nested: unknown = 1;
    for (let i = 0; i < 10; i++) nested = { op: "round", args: [nested] };
    expect(
      parseMiniApp({ ...app, controls: [{ kind: "output", label: "X", value: nested }] })
    ).toBeNull();
    expect(parseAppState({ count: "1", target: 10 }, app.initial)).toBeNull();
    expect(parseAppState({ count: 1, target: 10, foreign: true }, app.initial)).toBeNull();
    expect(applyAppEvent(app, app.initial, { type: "save", index: 4 })).toBeNull();
    expect(
      applyAppEvent(app, app.initial, { type: "input", index: 1, value: Infinity })
    ).toBeNull();
    expect(
      applyAppEvent(app, app.initial, { type: "click", index: 4, owner: "foreign" })
    ).toBeNull();
  });
});
