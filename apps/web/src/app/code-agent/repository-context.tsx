import { useLayoutEffect, useRef, useState } from "react";
import styles from "./code-agent.module.css";

type SourceTree = {
  kind: "tree";
  repository: string;
  base_sha: string;
  total_count: number;
  paths: string[];
  next_page: number | null;
};
type SourceFile = {
  kind: "file";
  repository: string;
  base_sha: string;
  path: string;
  content: string;
};

export function CodeRepositoryContext({
  root,
  repository,
  branch,
  paths,
  disabled,
  get,
  onPin,
  onAdd
}: {
  root: string;
  repository: string;
  branch: string;
  paths: string[];
  disabled: boolean;
  get: <T>(url: string) => Promise<T>;
  onPin: (sha: string) => void;
  onAdd: (path: string) => void;
}) {
  const [tree, setTree] = useState<SourceTree | null>(null);
  const [file, setFile] = useState<SourceFile | null>(null);
  const [query, setQuery] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = useRef(0);
  useLayoutEffect(
    () => () => {
      current.current++;
    },
    []
  );

  async function read<T extends SourceTree | SourceFile>(
    params: Record<string, string>,
    apply: (data: T) => void
  ) {
    const sequence = ++current.current;
    setError("");
    setBusy(true);
    try {
      const search = new URLSearchParams({ ref: branch, ...params });
      const data = await get<T>(root + "/repository?" + search.toString());
      if (sequence !== current.current) return;
      if (data.repository !== repository)
        throw new Error("Подключённый репозиторий изменился. Обновите страницу.");
      apply(data);
    } catch (cause) {
      if (sequence === current.current)
        setError(cause instanceof Error ? cause.message : "Не удалось открыть исходники.");
    } finally {
      if (sequence === current.current) setBusy(false);
    }
  }

  function loadTree(next: number, term: string, pin?: string) {
    return read<SourceTree>(
      {
        page: String(next),
        query: term,
        ...(pin ? { expected_base_sha: pin } : {})
      },
      (result) => {
        if (result.kind !== "tree" || (pin && pin !== result.base_sha))
          throw new Error("Ответ относится к другой версии репозитория.");
        setTree(result);
        setActiveQuery(term);
        setPage(next);
        setFile(null);
        onPin(result.base_sha);
      }
    );
  }

  return (
    <section aria-label="Исходники репозитория">
      <button type="button" disabled={disabled || busy} onClick={() => void loadTree(1, "")}>
        {tree ? "Обновить дерево и SHA" : "Открыть дерево файлов"}
      </button>
      {busy && <p role="status">Читаем репозиторий…</p>}
      {error && <p role="alert">{error}</p>}
      {tree && (
        <>
          <p>
            Исходный SHA <code>{tree.base_sha}</code>
          </p>
          <div className={styles.fields}>
            <label>
              Поиск по пути
              <input
                value={query}
                maxLength={160}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <button
              type="button"
              disabled={disabled || busy}
              onClick={() => void loadTree(1, query.trim(), tree.base_sha)}
            >
              Найти файлы
            </button>
          </div>
          <p role="status">
            Файлов в выборке: {tree.total_count}. Страница {page}.
          </p>
          {tree.paths.length > 0 && (
            <ul className={styles.sourceFiles} aria-label="Файлы на выбранном коммите">
              {tree.paths.map((path) => (
                <li key={path}>
                  <button
                    type="button"
                    disabled={disabled || busy}
                    onClick={() =>
                      void read<SourceFile>(
                        { path, expected_base_sha: tree.base_sha },
                        (result) => {
                          if (
                            result.kind !== "file" ||
                            result.path !== path ||
                            result.base_sha !== tree.base_sha
                          )
                            throw new Error("Ответ относится к другому файлу или коммиту.");
                          setFile(result);
                        }
                      )
                    }
                  >
                    {path}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {page > 1 && (
            <button
              type="button"
              disabled={disabled || busy}
              onClick={() => void loadTree(page - 1, activeQuery, tree.base_sha)}
            >
              Предыдущая страница
            </button>
          )}
          {tree.next_page && (
            <button
              type="button"
              disabled={disabled || busy}
              onClick={() => void loadTree(page + 1, activeQuery, tree.base_sha)}
            >
              Следующая страница
            </button>
          )}
          {file && (
            <details open>
              <summary>
                {file.path} · {file.base_sha.slice(0, 12)}
              </summary>
              <pre tabIndex={0} aria-label="Содержимое файла">
                {file.content}
              </pre>
              <button
                type="button"
                disabled={disabled || busy || paths.includes(file.path) || paths.length >= 32}
                onClick={() => onAdd(file.path)}
              >
                {paths.includes(file.path) ? "Файл добавлен" : "Добавить файл к задаче"}
              </button>
            </details>
          )}
        </>
      )}
    </section>
  );
}
