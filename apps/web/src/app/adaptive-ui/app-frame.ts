import {
  appButtonDisabled,
  evaluateAppExpression,
  type AppState,
  type MiniApp
} from "@cosmora/contracts";
export type AppViewControl =
  | { kind: "text"; text: string }
  | { kind: "input"; index: number; label: string; value: string | number | boolean }
  | { kind: "output"; label: string; text: string }
  | { kind: "progress"; label: string; value: number; max: number; text: string }
  | { kind: "button"; index: number; label: string; disabled: boolean };

export function miniAppView(app: MiniApp, state: AppState): AppViewControl[] {
  return app.controls.map((c, index) => {
    if (c.kind === "text") return { kind: c.kind, text: c.text };
    if (c.kind === "input") return { kind: c.kind, index, label: c.label, value: state[c.key]! };
    if (c.kind === "button")
      return { kind: c.kind, index, label: c.label, disabled: appButtonDisabled(c, state) };
    const value = evaluateAppExpression(c.value, state);
    const text =
      value === null ? "—" : typeof value === "boolean" ? (value ? "Да" : "Нет") : String(value);
    if (c.kind === "output") return { kind: c.kind, label: c.label, text };
    const max = evaluateAppExpression(c.max, state);
    if (typeof value !== "number" || typeof max !== "number" || max <= 0)
      return { kind: "output", label: c.label, text: "—" };
    return {
      kind: c.kind,
      label: c.label,
      value: Math.max(0, Math.min(value, max)),
      max,
      text: text + " / " + String(max)
    };
  });
}

// Fixed renderer only. No source from the generated program is evaluated.
const runtime = String.raw`(() => {
  "use strict";
  const {channel, view} = JSON.parse(document.getElementById("app-data").textContent);
  const root = document.getElementById("app");
  const nodes = [];
  function emit(event) { parent.postMessage({channel, event}, "*"); }
  function create(c) {
    const row = document.createElement(c.kind === "input" ? "label" : "div");
    row.className = "row";
    if (c.kind === "text") { row.textContent = c.text; row.className += " note"; return {row}; }
    if (c.kind === "button") {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = c.label;
      button.disabled = c.disabled;
      button.addEventListener("click", () => emit({type:"click", index:c.index}));
      row.append(button); return {row, button};
    }
    const label = document.createElement("span");
    label.textContent = c.label;
    row.append(label);
    if (c.kind === "input") {
      const input = document.createElement("input");
      input.type = typeof c.value === "boolean" ? "checkbox" : typeof c.value === "number" ? "number" : "text";
      if (input.type === "number") { input.min = "-1000000000"; input.max = "1000000000"; input.step = "any"; }
      if (input.type === "text") input.maxLength = 1000;
      const send = () => {
        const value = input.type === "checkbox" ? input.checked : input.type === "number" ? input.valueAsNumber : input.value;
        if (typeof value === "number" && (!Number.isFinite(value) || Math.abs(value)>1e9)) return;
        emit({type:"input",index:c.index,value});
      };
      input.addEventListener("input", send);
      input.addEventListener("blur", send);
      row.append(input); return {row,input};
    }
    const output = document.createElement("output");
    row.append(output);
    if(c.kind === "progress") {
      const progress = document.createElement("progress");
      row.append(progress); return {row,output,progress};
    }
    return {row,output};
  }
  function draw(view) {
    if (!Array.isArray(view) || view.length > 24) return;
    if (view.length !== nodes.length || view.some((c,i) => nodes[i].kind !== c.kind)) {
      root.replaceChildren();
      nodes.length = 0;
      for (const c of view) { const n = {...create(c), kind:c.kind}; nodes.push(n); root.append(n.row); }
    }
    view.forEach((c,i) => {
      const n = nodes[i];
      if(n.button) n.button.disabled = c.disabled;
      if(n.input) {
        if(n.input.type === "checkbox") n.input.checked = c.value;
        else if(document.activeElement !== n.input) n.input.value = String(c.value);
      }
      if(n.output) n.output.textContent = c.text;
      if(n.progress) { n.progress.max = c.max; n.progress.value = c.value; }
    });
  }
  window.addEventListener("message", e => {
    if(e.source !== parent || !e.data || e.data.channel !== channel || e.data.type !== "view") return;
    draw(e.data.view);
  });
  draw(view);
})();`;
const css =
  "*{box-sizing:border-box}body{margin:0;padding:12px;background:#fff;color:#222;font:14px/1.5 system-ui,sans-serif}.row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:8px 0}.note{white-space:pre-wrap;overflow-wrap:anywhere;display:block}input,button{font:inherit;padding:8px;border:1px solid #bbb;border-radius:8px;color:#222;background:#fafafa;max-width:100%}input:not([type=checkbox]){min-width:0;flex:1}button{cursor:pointer}button:disabled{opacity:.5;cursor:default}output{font-weight:600;overflow-wrap:anywhere;max-width:100%}progress{width:100%;accent-color:#537bb0}button:focus-visible,input:focus-visible{outline:2px solid #356ac1}";

export function createMiniAppFrame(view: AppViewControl[], channel: string, nonce: string): string {
  if (!/^[a-f0-9]{32}$/.test(channel) || !/^[a-f0-9]{32}$/.test(nonce))
    throw Error("INVALID_APP_SESSION");
  const data = JSON.stringify({ channel, view }).replace(
    /[<>&\u2028\u2029]/g,
    (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0")
  );
  const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'none'; img-src 'none'; media-src 'none'; font-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'`;
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${csp}"><style nonce="${nonce}">${css}</style></head><body><main id="app"></main><script type="application/json" id="app-data" nonce="${nonce}">${data}</script><script nonce="${nonce}">${runtime}</script></body></html>`;
}
