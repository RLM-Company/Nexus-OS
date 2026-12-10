import { describe, it, expect } from "vitest";
import {
  defaultMiniApp,
  defaultAdaptiveSettings,
  applyAdaptivePatch,
  defaultAdaptiveProfile,
  parseAdaptiveSettings,
  parseAdaptiveWidget
} from "@cosmora/contracts";
import { openDatabase, runMigrations } from "@cosmora/db";
import { AdaptiveUIStore } from "../src/adaptive-ui-routes.js";

describe("adaptive UI contract and storage", () => {
  it("allows local widgets while rejecting executable or permission-changing proposals", () => {
    const pong = { id: "pong", kind: "pong", title: "Pong", width: 2 };
    const updated = applyAdaptivePatch(defaultAdaptiveProfile(), {
      theme: "dark",
      sidebar: "right",
      add: [pong]
    });
    expect(updated).toMatchObject({ theme: "dark", sidebar: "right", widgets: [pong] });
    for (const bad of [
      { code: "alert(1)" },
      { permissions: ["admin"] },
      { add: [{ ...pong, url: "https://example.com" }] },
      { theme: "url(javascript:1)" },
      { add: [{ ...pong, width: 100 }] }
    ])
      expect(applyAdaptivePatch(defaultAdaptiveProfile(), bad)).toBeNull();
    expect(
      parseAdaptiveWidget({
        id: "custom",
        kind: "custom",
        title: "Expenses",
        width: 1,
        fields: [
          { label: "A", value: 20 },
          { label: "B", value: 30 }
        ],
        operation: "sum",
        display: "bar"
      })
    ).not.toBeNull();
    expect(
      parseAdaptiveWidget({
        id: "custom",
        kind: "custom",
        title: "Bad",
        width: 1,
        fields: [{ label: "A", value: Infinity }],
        operation: "sum"
      })
    ).toBeNull();
  });
  it("persists application logic and state across owner-scoped saves and rollback", async () => {
    const db = openDatabase(":memory:");
    try {
      await runMigrations(db);
      const store = new AdaptiveUIStore(db.sqlite);
      const first = store.read("alice");
      const profile = applyAdaptivePatch(first.profiles[0]!, {
        add: [
          {
            id: "tracker",
            kind: "app",
            title: "Progress",
            width: 2,
            app: defaultMiniApp(),
            app_state: { count: 5, target: 20 }
          }
        ]
      })!;
      const saved = store.save("alice", { ...first, profiles: [profile] })!;
      expect(store.read("alice").profiles[0]?.widgets[0]?.app_state).toEqual({
        count: 5,
        target: 20
      });
      expect(store.read("bob").profiles[0]?.widgets).toEqual([]);
      const widget = saved.profiles[0]!.widgets[0]!;
      const changed = store.save("alice", {
        ...saved,
        profiles: [{ ...profile, widgets: [{ ...widget, app_state: { count: 6, target: 20 } }] }]
      })!;
      expect(store.save("alice", changed, true)?.profiles[0]?.widgets[0]?.app_state).toEqual({
        count: 5,
        target: 20
      });
      expect(
        store.save("alice", {
          ...store.read("alice"),
          profiles: [
            { ...profile, widgets: [{ ...widget, app_state: { count: "oops", target: 20 } }] }
          ]
        })
      ).toBeNull();
    } finally {
      db.close();
    }
  });
  it("persists profiles, rejects stale writes and isolates owners", async () => {
    const db = openDatabase(":memory:");
    try {
      await runMigrations(db);
      const store = new AdaptiveUIStore(db.sqlite);
      const first = store.read("alice");
      expect(first).toEqual(defaultAdaptiveSettings());
      const profile = applyAdaptivePatch(first.profiles[0]!, {
        theme: "dark",
        add: [{ id: "clock", kind: "clock", title: "Moscow", width: 1, zone: "Europe/Moscow" }]
      })!;
      const saved = store.save("alice", { ...first, profiles: [profile] })!;
      expect(saved.version).toBe(1);
      expect(store.read("alice")).toEqual(saved);
      expect(store.read("bob")).toEqual(defaultAdaptiveSettings());
      expect(() => store.save("alice", first)).toThrow("ADAPTIVE_UI_CONFLICT");
      const undone = store.save("alice", saved, true)!;
      expect(undone).toEqual({ ...first, version: 2 });
      expect(
        parseAdaptiveSettings({ ...first, profiles: [first.profiles[0], first.profiles[0]] })
      ).toBeNull();
    } finally {
      db.close();
    }
  });
});
