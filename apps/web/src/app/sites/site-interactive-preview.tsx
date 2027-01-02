"use client";

import { useEffect, useRef, useState } from "react";
import { siteLink } from "./site-link";
import { staticSiteDocument } from "./site-preview";
import styles from "./sites.module.css";

/**
 * Trusted, bounded DOM controller only. User HTML is inert and sanitized.
 * Never grant same-origin or evaluate user JavaScript in this frame.
 */
export function interactiveSiteDocument(
  html: string,
  nonce: string,
  pages: string[],
  current = "index.html",
  fragment = ""
): string {
  if (!/^[a-z0-9-]{20,80}$/iu.test(nonce)) throw Error("INVALID_NONCE");
  const source = document.createElement("template");
  source.innerHTML = html;
  const used = new Set([...source.content.querySelectorAll("[id]")].map((node) => node.id));
  for (const [index, node] of [
    ...source.content.querySelectorAll("a[href],button[data-site-action],[hidden]")
  ].entries()) {
    if (!node.id) {
      let id = "kosmora-nav-" + index;
      while (used.has(id)) id += "-";
      node.id = id;
      used.add(id);
    }
  }
  const sanitized = document.createElement("template");
  sanitized.innerHTML = staticSiteDocument(source.innerHTML);
  // Sanitize each original action independently. Reconstruct only allowed
  // attributes using the exact unique HTML id, not arbitrary selectors.
  const allowed = new Set(pages);
  const elements = [...source.content.querySelectorAll("*")];
  if (elements.length > 3000) throw Error("SITE_RUNTIME_ELEMENT_LIMIT");
  const rendered = [...sanitized.content.querySelectorAll("[id]")];
  const ids = new Map<string, Element[]>();
  for (const element of rendered) {
    const id = element.id;
    ids.set(id, [...(ids.get(id) ?? []), element]);
  }
  for (const element of elements) {
    const id = element.id;
    if (!id || elements.filter((item) => item.id === id).length !== 1) continue;
    const target = ids.get(id);
    if (target?.length !== 1) continue;
    const node = target[0]!;
    if (node.localName !== element.localName) continue;
    if (element.hasAttribute("hidden")) node.setAttribute("hidden", "");
    const action = element.getAttribute("data-site-action") ?? "";
    const match = /^(toggle|show|hide):([A-Za-z][A-Za-z0-9_-]{0,59})$/u.exec(action);
    if (match && ids.get(match[2]!)?.length === 1 && ["button", "a"].includes(node.localName)) {
      node.setAttribute("data-site-action", action);
      node.removeAttribute("disabled");
      if (node.localName === "a") {
        node.setAttribute("role", "button");
        node.setAttribute("tabindex", "0");
      }
    }
    const href = element.getAttribute("href") ?? "";
    const link = siteLink(href, current);
    if (
      node.localName === "a" &&
      link &&
      allowed.has(link.path) &&
      !node.hasAttribute("data-site-action")
    ) {
      node.setAttribute(
        "data-site-page",
        link.path + (link.fragment ? "#" + encodeURIComponent(link.fragment) : "")
      );
      node.setAttribute("role", "link");
      node.setAttribute("tabindex", "0");
    }
  }
  const policy =
    "default-src 'none'; script-src 'nonce-" +
    nonce +
    "'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'";
  const js = `(()=>{"use strict";const send=(kind,value)=>parent.postMessage({channel:"kosmora-site-runtime",token:${JSON.stringify(nonce)},kind,value},"*");
  const act=(event)=>{const node=event.target.closest?.("[data-site-action],[data-site-page]");if(!node)return;event.preventDefault();try{const page=node.getAttribute("data-site-page");if(page){send("navigate",page);return;}const [action,id]=node.getAttribute("data-site-action").split(":");const el=document.getElementById(id);if(!el)throw Error("Target not found");el.hidden=action==="hide"||(action==="toggle"&&!el.hidden);send("log",action+":"+id);}catch(e){send("error",String(e.message).slice(0,240));}};
  const fragment=decodeURIComponent("${encodeURIComponent(fragment)}");
  if(fragment)requestAnimationFrame(()=>document.getElementById(fragment)?.scrollIntoView());
  document.addEventListener("click",act);document.addEventListener("keydown",event=>{if(event.key==="Enter"&&event.target.matches("a[data-site-action],a[data-site-page]"))act(event);});send("log","Runtime ready");})();`;
  // staticSiteDocument is already a complete document. Parsing as a template
  // flattens head/body; preserve only its sanitized elements, not the old CSP.
  for (const meta of sanitized.content.querySelectorAll("meta")) meta.remove();
  return (
    '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    policy +
    '"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>' +
    sanitized.innerHTML +
    '<script nonce="' +
    nonce +
    '">' +
    js +
    "</script></body></html>"
  );
}

export function SiteInteractivePreview({
  content,
  pages,
  projectSource,
  pagePath,
  onNavigate
}: {
  content: string;
  pages: string[];
  projectSource: string;
  pagePath: string;
  onNavigate: (path: string) => string | null;
}) {
  const [session, setSession] = useState<{
    source: string;
    projectSource: string;
    path: string;
    nonce: string;
    html: string;
  } | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [error, setError] = useState("");
  const frame = useRef<HTMLIFrameElement>(null);
  const active =
    session?.source === content &&
    session.projectSource === projectSource &&
    session.path === pagePath
      ? session
      : null;
  useEffect(() => {
    if (!active) return;
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== "null") return;
      const data = event.data as {
        channel?: unknown;
        token?: unknown;
        kind?: unknown;
        value?: unknown;
      } | null;
      if (
        !data ||
        data.channel !== "kosmora-site-runtime" ||
        data.token !== active.nonce ||
        typeof data.value !== "string" ||
        data.value.length > 240
      )
        return;
      const value = data.value;
      const link = siteLink(value, pagePath);
      if (data.kind === "navigate" && link && pages.includes(link.path)) {
        try {
          const next = onNavigate(link.path);
          if (next === null) throw Error("PAGE_NOT_FOUND");
          const nonce = crypto.randomUUID();
          setSession({
            source: next,
            projectSource,
            path: link.path,
            nonce,
            html: interactiveSiteDocument(next, nonce, pages, link.path, link.fragment)
          });
          setLogs((old) => [...old.slice(-29), "Страница: " + value]);
          setError("");
        } catch {
          setSession(null);
          setError("Не удалось открыть страницу в песочнице.");
        }
      } else if (data.kind === "log" || data.kind === "error") {
        const message = (data.kind === "error" ? "Ошибка: " : "") + data.value;
        setLogs((old) => [...old.slice(-29), message]);
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [active, pages, onNavigate, projectSource, pagePath]);
  const start = () => {
    try {
      const nonce = crypto.randomUUID();
      setSession({
        source: content,
        projectSource,
        path: pagePath,
        nonce,
        html: interactiveSiteDocument(content, nonce, pages, pagePath)
      });
      setLogs([]);
      setError("");
    } catch {
      setSession(null);
      setError("Не удалось подготовить безопасный интерактивный просмотр.");
    }
  };
  return (
    <section className={styles.task} aria-label="Интерактивный просмотр сайта">
      <h3>Интерактивный Preview</h3>
      <p>
        Локальные переходы и действия toggle/show/hide. Выполняется только встроенный контроллер
        Kosmora, не произвольный JavaScript сайта.
      </p>
      <div className={styles.row}>
        <button type="button" onClick={start}>
          {active ? "Перезапустить" : "Запустить интерактивный просмотр"}
        </button>
        <button type="button" disabled={!active} onClick={() => setSession(null)}>
          Остановить
        </button>
      </div>
      {session && !active && <p role="status">Исходник изменился. Запустите новую версию.</p>}
      {error && <p role="alert">{error}</p>}
      {active && (
        <iframe
          key={active.nonce}
          ref={frame}
          title="Интерактивный предпросмотр сайта"
          className={styles.frame}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={active.html}
        />
      )}
      <details open>
        <summary>Консоль ({logs.length})</summary>
        <pre className={styles.codeHighlight}>{logs.join("\n") || "Нет сообщений"}</pre>
      </details>
    </section>
  );
}
