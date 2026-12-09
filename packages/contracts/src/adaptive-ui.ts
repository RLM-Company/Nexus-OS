import { parseMiniApp, parseAppState, type MiniApp, type AppState } from "./mini-app.js";
/** Shared, data-only UI contract. No markup, CSS strings, executable code or URLs. */
export type AdaptiveWidget = {
  id: string;
  kind:
    | "clock"
    | "calendar"
    | "notes"
    | "pong"
    | "counter"
    | "calculator"
    | "custom"
    | "tasks"
    | "github"
    | "usage"
    | "app";
  title: string;
  width: 1 | 2;
  text?: string;
  zone?: string;
  value?: number;
  fields?: { label: string; value: number }[];
  operation?: "sum" | "product" | "difference" | "ratio";
  items?: { label: string; done: boolean }[];
  display?: "bar";
  app?: MiniApp;
  app_state?: AppState;
};
export type AdaptiveProfile = {
  name: string;
  theme: "orbit" | "dark" | "warm";
  accent: "neutral" | "blue" | "green" | "violet" | "orange";
  font: "system" | "serif" | "mono";
  density: "standard" | "compact" | "comfortable";
  radius: 0 | 10 | 20;
  sidebar: "left" | "right";
  reducedMotion: boolean;
  widgets: AdaptiveWidget[];
};
export const defaultAdaptiveProfile = (): AdaptiveProfile => ({
  name: "Orbit",
  theme: "orbit",
  accent: "neutral",
  font: "system",
  density: "standard",
  radius: 10,
  sidebar: "left",
  reducedMotion: false,
  widgets: []
});
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const keys = (v: Record<string, unknown>, allowed: string[]) =>
  Object.keys(v).every((k) => allowed.includes(k));
const string = (v: unknown, max: number): v is string =>
  typeof v === "string" &&
  v.length <= max &&
  !Array.from(v).some((ch) => {
    const code = ch.charCodeAt(0);
    return code < 32 && ![9, 10, 13].includes(code);
  });
const number = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1_000_000;
const member = <T extends string>(v: unknown, values: readonly T[]): v is T =>
  typeof v === "string" && values.includes(v as T);
export function parseAdaptiveWidget(v: unknown): AdaptiveWidget | null {
  if (
    !object(v) ||
    !keys(v, [
      "id",
      "kind",
      "title",
      "width",
      "text",
      "zone",
      "value",
      "fields",
      "operation",
      "items",
      "display",
      "app",
      "app_state"
    ]) ||
    !string(v.id, 64) ||
    !/^[a-zA-Z0-9_-]+$/.test(v.id) ||
    !string(v.title, 80) ||
    !v.title.trim() ||
    !member(v.kind, [
      "clock",
      "calendar",
      "notes",
      "pong",
      "counter",
      "calculator",
      "custom",
      "tasks",
      "github",
      "usage",
      "app"
    ] as const) ||
    (v.width !== 1 && v.width !== 2)
  )
    return null;
  const w: AdaptiveWidget = { id: v.id, kind: v.kind, title: v.title, width: v.width };
  if (v.text !== undefined) {
    if (!["notes", "custom"].includes(v.kind) || !string(v.text, 4000)) return null;
    w.text = v.text;
  }
  if (v.zone !== undefined) {
    if (v.kind !== "clock" || !string(v.zone, 64)) return null;
    try {
      new Intl.DateTimeFormat("en", { timeZone: v.zone }).format(0);
    } catch {
      return null;
    }
    w.zone = v.zone;
  }
  if (v.value !== undefined) {
    if (v.kind !== "counter" || !number(v.value)) return null;
    w.value = v.value;
  }
  if (v.fields !== undefined) {
    if (
      !["calculator", "custom"].includes(v.kind) ||
      !Array.isArray(v.fields) ||
      v.fields.length < 1 ||
      v.fields.length > 6
    )
      return null;
    const fields: NonNullable<AdaptiveWidget["fields"]> = [];
    for (const f of v.fields as unknown[]) {
      if (
        !object(f) ||
        !keys(f, ["label", "value"]) ||
        !string(f.label, 60) ||
        !f.label.trim() ||
        !number(f.value)
      )
        return null;
      fields.push({ label: f.label, value: f.value });
    }
    w.fields = fields;
  }
  if (v.operation !== undefined) {
    if (!w.fields || !member(v.operation, ["sum", "product", "difference", "ratio"] as const))
      return null;
    if (["difference", "ratio"].includes(v.operation) && w.fields.length !== 2) return null;
    w.operation = v.operation;
  }
  if (v.items !== undefined) {
    if (v.kind !== "custom" || !Array.isArray(v.items) || v.items.length > 20) return null;
    const items: NonNullable<AdaptiveWidget["items"]> = [];
    for (const item of v.items as unknown[]) {
      if (
        !object(item) ||
        !keys(item, ["label", "done"]) ||
        !string(item.label, 120) ||
        !item.label.trim() ||
        typeof item.done !== "boolean"
      )
        return null;
      items.push({ label: item.label, done: item.done });
    }
    w.items = items;
  }
  if (v.display !== undefined) {
    if (
      v.kind !== "custom" ||
      v.display !== "bar" ||
      !w.fields ||
      w.fields.some((f) => f.value < 0)
    )
      return null;
    w.display = v.display;
  }
  if (v.kind === "app") {
    const app = parseMiniApp(v.app);
    if (!app) return null;
    const state = parseAppState(v.app_state ?? app.initial, app.initial);
    if (!state) return null;
    w.app = app;
    w.app_state = state;
  } else if (v.app !== undefined || v.app_state !== undefined) return null;
  if (v.kind === "calculator" && (!w.fields || !w.operation)) return null;
  return w;
}
export function parseAdaptiveProfile(v: unknown): AdaptiveProfile | null {
  if (
    !object(v) ||
    !keys(v, [
      "name",
      "theme",
      "accent",
      "font",
      "density",
      "radius",
      "sidebar",
      "reducedMotion",
      "widgets"
    ]) ||
    !string(v.name, 60) ||
    !v.name.trim() ||
    !member(v.theme, ["orbit", "dark", "warm"] as const) ||
    !member(v.accent, ["neutral", "blue", "green", "violet", "orange"] as const) ||
    !member(v.font, ["system", "serif", "mono"] as const) ||
    !member(v.density, ["standard", "compact", "comfortable"] as const) ||
    (v.radius !== 0 && v.radius !== 10 && v.radius !== 20) ||
    !member(v.sidebar, ["left", "right"] as const) ||
    typeof v.reducedMotion !== "boolean" ||
    !Array.isArray(v.widgets) ||
    v.widgets.length > 12
  )
    return null;
  const widgets: AdaptiveWidget[] = [];
  for (const raw of v.widgets as unknown[]) {
    const w = parseAdaptiveWidget(raw);
    if (!w || widgets.some((x) => x.id === w.id)) return null;
    widgets.push(w);
  }
  return {
    name: v.name,
    theme: v.theme,
    accent: v.accent,
    font: v.font,
    density: v.density,
    radius: v.radius,
    sidebar: v.sidebar,
    reducedMotion: v.reducedMotion,
    widgets
  };
}
export type AdaptiveSettings = { version: number; active: string; profiles: AdaptiveProfile[] };
export const defaultAdaptiveSettings = (): AdaptiveSettings => ({
  version: 0,
  active: "Orbit",
  profiles: [defaultAdaptiveProfile()]
});
export function parseAdaptiveSettings(v: unknown): AdaptiveSettings | null {
  if (
    !object(v) ||
    !keys(v, ["version", "active", "profiles"]) ||
    typeof v.version !== "number" ||
    !Number.isSafeInteger(v.version) ||
    v.version < 0 ||
    !string(v.active, 60) ||
    !Array.isArray(v.profiles) ||
    v.profiles.length < 1 ||
    v.profiles.length > 5
  )
    return null;
  const profiles: AdaptiveProfile[] = [];
  for (const raw of v.profiles as unknown[]) {
    const p = parseAdaptiveProfile(raw);
    if (!p || profiles.some((x) => x.name === p.name)) return null;
    profiles.push(p);
  }
  return profiles.some((p) => p.name === v.active)
    ? { version: v.version, active: v.active, profiles }
    : null;
}
export type AdaptivePatch = Partial<Omit<AdaptiveProfile, "name" | "widgets">> & {
  add?: AdaptiveWidget[];
  remove?: string[];
};
export function applyAdaptivePatch(profile: AdaptiveProfile, raw: unknown): AdaptiveProfile | null {
  if (
    !object(raw) ||
    !keys(raw, [
      "theme",
      "accent",
      "font",
      "density",
      "radius",
      "sidebar",
      "reducedMotion",
      "add",
      "remove"
    ])
  )
    return null;
  const { add, remove, ...appearance } = raw;
  if (
    remove !== undefined &&
    (!Array.isArray(remove) ||
      remove.length > 12 ||
      !remove.every((x) => typeof x === "string" && x.length <= 64))
  )
    return null;
  if (add !== undefined && (!Array.isArray(add) || add.length > 12)) return null;
  const widgets = profile.widgets.filter((w) => !(remove as string[] | undefined)?.includes(w.id));
  for (const item of (add ?? []) as unknown[]) {
    const w = parseAdaptiveWidget(item);
    if (!w) return null;
    const idx = widgets.findIndex((x) => x.id === w.id);
    if (idx >= 0) widgets[idx] = w;
    else widgets.push(w);
  }
  return parseAdaptiveProfile({ ...profile, ...appearance, widgets });
}
