"use client";
import { siteLink } from "./site-link";
import { useState } from "react";
import { parseSiteProject, siteProjectFiles } from "./site-project";
import { inspectSiteSource } from "./site-source-diagnostics";
import styles from "./sites.module.css";

export type SiteQualityFinding = {
  path: string;
  code: string;
  message: string;
  severity: "warning" | "error";
};
export function auditSiteProject(content: string, format: string): SiteQualityFinding[] {
  const files =
    format === "html"
      ? [{ path: "index.html", kind: "page", content }]
      : siteProjectFiles(parseSiteProject(content));
  const names = new Set(files.map((file) => file.path));
  const anchors = new Map<string, Set<string>>();
  for (const file of files) {
    if (file.kind !== "page") continue;
    const template = document.createElement("template");
    template.innerHTML = file.content;
    anchors.set(
      file.path,
      new Set([...template.content.querySelectorAll("[id]")].map((node) => node.id))
    );
  }
  const findings: SiteQualityFinding[] = [];
  for (const file of files.filter((item) => item.kind === "page")) {
    const html = file.content;
    const add = (
      code: string,
      message: string,
      severity: SiteQualityFinding["severity"] = "warning"
    ) => findings.push({ path: file.path, code, message, severity });
    if (!/<html\b[^>]*\blang\s*=/iu.test(html)) add("lang", "Укажите язык документа.");
    if (!/<title\b[^>]*>\s*[^<\s][^<]*<\/title>/iu.test(html)) add("title", "Нет непустого title.");
    if (!/<meta\b[^>]*\bname\s*=\s*["']?viewport\b/iu.test(html))
      add("viewport", "Нет метатега viewport: проверьте мобильную адаптацию.");
    if (!/<meta\b[^>]*\bname\s*=\s*["']?description\b/iu.test(html))
      add("description", "Нет метаописания для поисковых систем.");
    const template = document.createElement("template");
    template.innerHTML = html;
    const nodes = template.content;
    if (nodes.querySelectorAll("h1").length !== 1) add("h1", "Рекомендуется один основной H1.");
    if (!nodes.querySelector("main")) add("main", "Нет семантической области main.");
    for (const link of [...nodes.querySelectorAll("a[href],img[src]")].slice(0, 3000)) {
      const target = link.getAttribute("href") ?? link.getAttribute("src") ?? "";
      const local = siteLink(target, file.path);
      if (local && !names.has(local.path))
        add("missing-file", "Не найден локальный файл " + local.path.slice(0, 120), "error");
      else if (
        local?.fragment &&
        local.path !== file.path &&
        anchors.get(local.path)?.has(local.fragment) === false
      )
        add("missing-anchor", "На целевой странице нет раздела " + target.slice(0, 120), "error");
      if (/^(?:javascript:|vbscript:)/iu.test(target.trim()))
        add("active-link", "Исполняемая ссылка запрещена в preview.", "error");
    }
    const unlabeled = [...nodes.querySelectorAll("input,textarea,select")]
      .slice(0, 3000)
      .filter(
        (node) =>
          node.getAttribute("type") !== "hidden" &&
          !node.getAttribute("aria-label") &&
          !node.getAttribute("aria-labelledby") &&
          !node.closest("label") &&
          ![...nodes.querySelectorAll("label[for]")].some(
            (label) => label.getAttribute("for") === node.id && Boolean(node.id)
          )
      ).length;
    if (unlabeled) add("labels", "Поля без доступного названия: " + unlabeled);
    for (const item of inspectSiteSource(html))
      add(
        item.code,
        item.message,
        item.code === "external" || item.code === "scripts" ? "error" : "warning"
      );
  }
  return findings.slice(0, 100);
}
export function SiteQualityPanel({ content, format }: { content: string; format: string }) {
  const [report, setReport] = useState<{
    source: string;
    format: string;
    findings: SiteQualityFinding[];
  } | null>(null);
  const [error, setError] = useState("");
  const current = report?.source === content && report.format === format ? report : null;
  return (
    <section className={styles.task} aria-label="Контроль качества сайта">
      <h3>Контроль качества</h3>
      <button
        type="button"
        onClick={() => {
          try {
            setReport({ source: content, format, findings: auditSiteProject(content, format) });
            setError("");
          } catch {
            setReport(null);
            setError("Сначала исправьте формат проекта.");
          }
        }}
      >
        Проверить весь сайт
      </button>
      {error && <p role="alert">{error}</p>}
      {report && !current && <p role="status">Черновик изменился. Повторите проверку.</p>}
      {current && (
        <>
          <p role="status">
            {current.findings.length
              ? "Замечаний: " + current.findings.length
              : "Явных замечаний по локальным правилам нет."}
          </p>
          {current.findings.length > 0 && (
            <ul>
              {current.findings.map((item, index) => (
                <li key={index}>
                  <strong>
                    {item.path} · {item.severity === "error" ? "Ошибка" : "Замечание"}
                  </strong>
                  : {item.message}
                </li>
              ))}
            </ul>
          )}
          <p>
            Локальные эвристики SEO, доступности и ссылок. Не Lighthouse, не проверка фактических
            размеров/контраста и не аудит безопасности публикации.
          </p>
        </>
      )}
    </section>
  );
}
