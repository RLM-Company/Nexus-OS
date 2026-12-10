/** Model-authored, bounded application data. No executable source or external capabilities. */
export type AppValue = number | string | boolean;
export type AppState = Record<string, AppValue>;
export type AppExpression =
  | AppValue
  | { var: string }
  | {
      op:
        | "add"
        | "sub"
        | "mul"
        | "div"
        | "min"
        | "max"
        | "eq"
        | "lt"
        | "gt"
        | "and"
        | "or"
        | "not"
        | "if"
        | "concat"
        | "round";
      args: AppExpression[];
    };
export type AppAction = { set: string; value: AppExpression };
export type AppControl =
  | { kind: "text"; text: string }
  | { kind: "input"; key: string; label: string }
  | { kind: "output"; label: string; value: AppExpression }
  | { kind: "progress"; label: string; value: AppExpression; max: AppExpression }
  | { kind: "button"; label: string; actions: AppAction[]; disabled?: AppExpression };
export type MiniApp = { version: 1; initial: AppState; controls: AppControl[] };

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const keys = (v: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(v).every((k) => allowed.includes(k));
const validKey = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(v) &&
  !["constructor", "prototype", "__proto__"].includes(v);
const plain = (v: unknown, max: number): v is string =>
  typeof v === "string" &&
  v.length <= max &&
  !Array.from(v).some((ch) => ch.charCodeAt(0) < 32 && ![9, 10, 13].includes(ch.charCodeAt(0)));
const label = (v: unknown): v is string => plain(v, 120) && !!v.trim();
export const isAppValue = (v: unknown): v is AppValue =>
  typeof v === "boolean" ||
  (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1e9) ||
  plain(v, 1000);
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

export function parseAppState(raw: unknown, initial: AppState): AppState | null {
  if (!object(raw) || Object.keys(raw).length !== Object.keys(initial).length) return null;
  const state: AppState = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!validKey(k) || !own(initial, k) || !isAppValue(v) || typeof v !== typeof initial[k])
      return null;
    state[k] = v;
  }
  return state;
}
const arity = {
  add: 2,
  sub: 2,
  mul: 2,
  div: 2,
  min: 2,
  max: 2,
  eq: 2,
  lt: 2,
  gt: 2,
  and: 2,
  or: 2,
  not: 1,
  if: 3,
  concat: 2,
  round: 1
} as const;
export function parseMiniApp(raw: unknown): MiniApp | null {
  if (
    !object(raw) ||
    !keys(raw, ["version", "initial", "controls"]) ||
    raw.version !== 1 ||
    !object(raw.initial) ||
    !Array.isArray(raw.controls) ||
    raw.controls.length < 1 ||
    raw.controls.length > 24
  )
    return null;
  const entries = Object.entries(raw.initial);
  if (entries.length > 16) return null;
  const initial: AppState = {};
  for (const [k, v] of entries) {
    if (!validKey(k) || !isAppValue(v)) return null;
    initial[k] = v;
  }
  let nodes = 0;
  function expr(v: unknown, depth = 0): AppExpression | null {
    if (++nodes > 256 || depth > 8) return null;
    if (isAppValue(v)) return v;
    if (!object(v)) return null;
    if (keys(v, ["var"]) && validKey(v.var) && own(initial, v.var)) return { var: v.var };
    if (
      !keys(v, ["op", "args"]) ||
      typeof v.op !== "string" ||
      !own(arity, v.op) ||
      !Array.isArray(v.args) ||
      v.args.length !== arity[v.op as keyof typeof arity]
    )
      return null;
    const args: AppExpression[] = [];
    for (const a of v.args as unknown[]) {
      const e = expr(a, depth + 1);
      if (e === null) return null;
      args.push(e);
    }
    return { op: v.op as keyof typeof arity, args };
  }
  const controls: AppControl[] = [];
  for (const v of raw.controls as unknown[]) {
    if (!object(v)) return null;
    if (v.kind === "text") {
      if (!keys(v, ["kind", "text"]) || !plain(v.text, 2000)) return null;
      controls.push({ kind: v.kind, text: v.text });
    } else if (v.kind === "input") {
      if (
        !keys(v, ["kind", "key", "label"]) ||
        !validKey(v.key) ||
        !own(initial, v.key) ||
        !label(v.label)
      )
        return null;
      controls.push({ kind: v.kind, key: v.key, label: v.label });
    } else if (v.kind === "output" || v.kind === "progress") {
      if (
        !keys(
          v,
          v.kind === "output" ? ["kind", "label", "value"] : ["kind", "label", "value", "max"]
        ) ||
        !label(v.label)
      )
        return null;
      const value = expr(v.value);
      if (value === null) return null;
      if (v.kind === "output") controls.push({ kind: v.kind, label: v.label, value });
      else {
        const max = expr(v.max);
        if (max === null) return null;
        controls.push({ kind: v.kind, label: v.label, value, max });
      }
    } else if (v.kind === "button") {
      if (
        !keys(v, ["kind", "label", "actions", "disabled"]) ||
        !label(v.label) ||
        !Array.isArray(v.actions) ||
        v.actions.length < 1 ||
        v.actions.length > 8
      )
        return null;
      const actions: AppAction[] = [];
      for (const a of v.actions as unknown[]) {
        if (!object(a) || !keys(a, ["set", "value"]) || !validKey(a.set) || !own(initial, a.set))
          return null;
        const value = expr(a.value);
        if (value === null) return null;
        actions.push({ set: a.set, value });
      }
      const disabled = v.disabled === undefined ? undefined : expr(v.disabled);
      if (disabled === null) return null;
      controls.push({
        kind: v.kind,
        label: v.label,
        actions,
        ...(disabled !== undefined ? { disabled } : {})
      });
    } else return null;
  }
  const app: MiniApp = { version: 1, initial, controls };
  return JSON.stringify(app).length <= 12000 ? app : null;
}
export function defaultMiniApp(): MiniApp {
  return {
    version: 1,
    initial: { count: 0, target: 10 },
    controls: [
      { kind: "text", text: "Трекер прогресса" },
      { kind: "input", key: "target", label: "Цель" },
      { kind: "output", label: "Выполнено", value: { var: "count" } },
      { kind: "progress", label: "Прогресс", value: { var: "count" }, max: { var: "target" } },
      {
        kind: "button",
        label: "+1",
        actions: [{ set: "count", value: { op: "add", args: [{ var: "count" }, 1] } }]
      },
      { kind: "button", label: "Сброс", actions: [{ set: "count", value: 0 }] }
    ]
  };
}

/** Total, bounded evaluator. A null result denotes a type/domain/bounds error. */
export function evaluateAppExpression(expression: AppExpression, state: AppState): AppValue | null {
  let remaining = 256;
  const run = (e: AppExpression, depth: number): AppValue | null => {
    if (--remaining < 0 || depth > 8) return null;
    if (isAppValue(e)) return e;
    if ("var" in e) return own(state, e.var) && isAppValue(state[e.var]) ? state[e.var]! : null;
    const [a, b, c] = e.args;
    if (a === undefined) return null;
    const x = run(a, depth + 1);
    if (x === null) return null;
    if (e.op === "if")
      return typeof x === "boolean" && b !== undefined && c !== undefined
        ? run(x ? b : c, depth + 1)
        : null;
    if (e.op === "not") return typeof x === "boolean" ? !x : null;
    if (e.op === "round") return typeof x === "number" ? Math.round(x) : null;
    if (b === undefined) return null;
    const y = run(b, depth + 1);
    if (y === null) return null;
    if (e.op === "eq") return x === y;
    if (e.op === "concat") {
      const result = String(x) + String(y);
      return isAppValue(result) ? result : null;
    }
    if (e.op === "and" || e.op === "or")
      return typeof x === "boolean" && typeof y === "boolean"
        ? e.op === "and"
          ? x && y
          : x || y
        : null;
    if (typeof x !== "number" || typeof y !== "number") return null;
    if (e.op === "lt") return x < y;
    if (e.op === "gt") return x > y;
    const result =
      e.op === "add"
        ? x + y
        : e.op === "sub"
          ? x - y
          : e.op === "mul"
            ? x * y
            : e.op === "div"
              ? x / y
              : e.op === "min"
                ? Math.min(x, y)
                : e.op === "max"
                  ? Math.max(x, y)
                  : NaN;
    return isAppValue(result) ? result : null;
  };
  return run(expression, 0);
}
export function appButtonDisabled(
  control: Extract<AppControl, { kind: "button" }>,
  state: AppState
): boolean {
  return control.disabled !== undefined && evaluateAppExpression(control.disabled, state) !== false;
}
export function applyAppEvent(app: MiniApp, state: AppState, raw: unknown): AppState | null {
  const valid = parseAppState(state, app.initial);
  if (
    !valid ||
    !object(raw) ||
    !Number.isInteger(raw.index) ||
    typeof raw.index !== "number" ||
    raw.index < 0 ||
    raw.index >= app.controls.length
  )
    return null;
  const control = app.controls[raw.index]!;
  if (control.kind === "input" && raw.type === "input" && keys(raw, ["type", "index", "value"])) {
    if (!isAppValue(raw.value) || typeof raw.value !== typeof app.initial[control.key]) return null;
    return { ...valid, [control.key]: raw.value };
  }
  if (control.kind === "button" && raw.type === "click" && keys(raw, ["type", "index"])) {
    if (appButtonDisabled(control, valid)) return null;
    // Sequential actions operate on a private copy. Any invalid assignment aborts all.
    const next = { ...valid };
    for (const action of control.actions) {
      const value = evaluateAppExpression(action.value, next);
      if (value === null || typeof value !== typeof app.initial[action.set]) return null;
      next[action.set] = value;
    }
    return next;
  }
  return null;
}
