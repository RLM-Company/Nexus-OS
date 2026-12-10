"use client";

import { useMemo, useState } from "react";
import {
  parseSiteProject,
  siteProjectFiles,
  type SiteProjectFile
} from "@cosmora/contracts/site-project";
import styles from "./sites.module.css";

export function SiteFileTree({
  content,
  format,
  dirty,
  activePath,
  onOpen
}: {
  content: string;
  format: string;
  dirty: boolean;
  activePath?: string;
  onOpen: (file: SiteProjectFile) => void;
}) {
  const files = useMemo((): SiteProjectFile[] => {
    if (format === "html")
      return [
        { path: "index.html", kind: "page", mediaType: "text/html", content, encoding: "utf8" }
      ];
    if (format !== "code") return [];
    try {
      return siteProjectFiles(parseSiteProject(content));
    } catch {
      return [];
    }
  }, [content, format]);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [selected, setSelected] = useState("index.html");
  const groups = [
    { name: "Страницы", kind: "page" },
    { name: "Стили", kind: "style" },
    { name: "Ресурсы", kind: "asset" }
  ] as const;
  const needle = query.trim().toLowerCase();
  const active =
    files.find((file) => file.path === (activePath ?? selected))?.path ?? files[0]?.path;
  return (
    <section className={styles.fileTree} aria-label="Дерево файлов сайта">
      <div className={styles.treeHeading}>
        <strong>Проект</strong>
        <small>{dirty ? "Есть правки" : "Сохранено"}</small>
      </div>
      <label>
        Поиск файлов
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Имя или путь"
        />
      </label>
      {!files.length && (
        <p className={styles.caption}>Откройте HTML или корректный адресный проект.</p>
      )}
      {groups.map((group) => {
        const all = files.filter((file) => file.kind === group.kind);
        const shown = all.filter((file) => file.path.toLowerCase().includes(needle));
        const open = Boolean(needle) || !collapsed.includes(group.kind);
        return (
          <div key={group.kind}>
            <button
              type="button"
              className={styles.folderRow}
              aria-expanded={open}
              onClick={() =>
                setCollapsed((old) =>
                  old.includes(group.kind)
                    ? old.filter((key) => key !== group.kind)
                    : [...old, group.kind]
                )
              }
              disabled={Boolean(needle)}
            >
              <span aria-hidden="true">{open ? "▾" : "▸"} ▰</span>
              <span>{group.name}</span>
              <small>{all.length}</small>
            </button>
            {open && (
              <div className={styles.fileRows}>
                {shown.map((file) => (
                  <button
                    type="button"
                    key={file.path}
                    className={styles.fileRow}
                    aria-current={active === file.path ? "true" : undefined}
                    onClick={() => {
                      setSelected(file.path);
                      onOpen(file);
                    }}
                  >
                    <span aria-hidden="true">
                      {file.kind === "page" ? "<>" : file.kind === "style" ? "CSS" : "◇"}
                    </span>
                    <span>{file.path.split("/").at(-1)}</span>
                  </button>
                ))}
                {!shown.length && <small>{needle ? "Нет совпадений" : "Пока пусто"}</small>}
              </div>
            )}
          </div>
        );
      })}
      {active && <small className={styles.filePath}>{active}</small>}
      <p className={styles.caption}>
        Здесь только реальные файлы проекта. Исполняемые скрипты пока не поддерживаются.
      </p>
    </section>
  );
}
