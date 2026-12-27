import { useState } from "react";
import { CurlPanel } from "./curl-panel";
import {
  githubTemplate,
  gitlabTemplate,
  serviceTemplate,
  type Action,
  type Template
} from "./quick-api";
import styles from "./builder.module.css";

export function QuickStart({
  initialGitLab,
  busy,
  preview,
  reset
}: {
  initialGitLab: boolean;
  busy: boolean;
  preview: (template: Template) => void;
  reset: () => void;
}) {
  const [kind, setKind] = useState<"github" | "gitlab" | "api" | "curl" | null>(
    initialGitLab ? "gitlab" : null
  );
  const [gitlabId, setGitlabId] = useState("");
  const [gitlabAccess, setGitlabAccess] = useState<"public" | "read" | "write">("public");
  const [directory, setDirectory] = useState("");
  const [repo, setRepo] = useState("");
  const [access, setAccess] = useState<"public" | "read" | "write">("public");
  const [id, setId] = useState("");
  const [url, setUrl] = useState("");
  const [header, setHeader] = useState("Api-Key");
  const [auth, setAuth] = useState<"none" | "bearer" | "api_key">("none");
  const [actions, setActions] = useState<Action[]>([{ method: "GET", path: "" }]);
  const [error, setError] = useState("");
  function change() {
    setError("");
    reset();
  }
  function update(index: number, patch: Partial<Action>) {
    setActions(actions.map((a, i) => (i === index ? { ...a, ...patch } : a)));
  }
  return (
    <section className={styles.quick} aria-label="Быстрая настройка">
      <div className={styles.choices}>
        {(["github", "gitlab", "api", "curl"] as const).map((key) => (
          <button
            type="button"
            key={key}
            disabled={busy}
            aria-pressed={kind === key}
            onClick={() => {
              change();
              setKind(kind === key ? null : key);
            }}
          >
            <strong>
              {key === "github"
                ? "GitHub"
                : key === "gitlab"
                  ? "GitLab"
                  : key === "curl"
                    ? "cURL"
                    : "Свой сервис"}
            </strong>
            <span>
              {key === "github"
                ? "Репозиторий, задачи, PR и сборки"
                : key === "gitlab"
                  ? "Проект, задачи, MR и сборки"
                  : key === "curl"
                    ? "Из примера запроса на устройстве"
                    : "По адресу и действиям REST API"}
            </span>
          </button>
        ))}
      </div>
      {kind === "curl" ? (
        <CurlPanel busy={busy} preview={preview} reset={reset} />
      ) : (
        kind && (
          <fieldset disabled={busy} className={styles.form} onChange={change}>
            {kind === "gitlab" ? (
              <>
                <label>
                  ID проекта GitLab.com
                  <input
                    value={gitlabId}
                    inputMode="numeric"
                    placeholder="123456"
                    maxLength={16}
                    onChange={(e) => setGitlabId(e.target.value)}
                  />
                </label>
                <label>
                  Доступ к проекту GitLab
                  <select
                    value={gitlabAccess}
                    onChange={(e) => setGitlabAccess(e.target.value as typeof gitlabAccess)}
                  >
                    <option value="public">Публичное чтение без ключа</option>
                    <option value="read">Чтение с токеном</option>
                    <option value="write">Чтение, изменение задач и комментарии с токеном</option>
                  </select>
                </label>
                <p>
                  Шаблон ограничен одним проектом GitLab.com. Доступ к задачам и сборкам зависит от
                  прав в проекте.
                </p>
                {gitlabAccess === "write" && (
                  <p>
                    Список исполнителей заменяет прежний. Пустой список снимает назначения. Каждую
                    запись нужно подтвердить отдельно.
                  </p>
                )}
              </>
            ) : kind === "github" ? (
              <>
                <label>
                  Репозиторий GitHub
                  <input
                    value={repo}
                    onChange={(e) => setRepo(e.target.value)}
                    placeholder="owner/repository"
                    autoComplete="off"
                    maxLength={180}
                  />
                </label>
                <label>
                  Папка для операций с файлами (необязательно)
                  <input
                    value={directory}
                    onChange={(e) => setDirectory(e.target.value)}
                    placeholder="src/components"
                    maxLength={160}
                  />
                </label>
                <label>
                  Доступ к репозиторию
                  <select
                    value={access}
                    onChange={(e) => setAccess(e.target.value as typeof access)}
                  >
                    <option value="public">Публичное чтение без ключа</option>
                    <option value="read">Чтение с токеном</option>
                    <option value="write">Чтение и изменения с токеном</option>
                  </select>
                </label>
                <p>
                  Для каждого репозитория создайте отдельное подключение. Действия ограничены
                  правами GitHub и выбранными разрешениями. Папка задаёт путь для чтения и записи
                  файла. Остальные действия относятся ко всему репозиторию.
                </p>
                {access === "write" && (
                  <p>
                    Среди действий есть слияние PR, запуск сборки и публикация релиза. Выберите
                    нужные операции после проверки. Для пути файла доступен один сегмент, для
                    содержимого нужен Base64. При правке задачи переданные списки меток и
                    исполнителей заменяют прежние. Пустой список их очищает.
                  </p>
                )}
              </>
            ) : (
              <>
                <div className={styles.pair}>
                  <label>
                    Имя подключения
                    <input
                      placeholder="my-service"
                      maxLength={64}
                      value={id}
                      onChange={(e) => setId(e.target.value)}
                    />
                  </label>
                  <label>
                    Адрес API
                    <input
                      placeholder="https://api.example.com/v1"
                      type="url"
                      maxLength={512}
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                    />
                  </label>
                </div>
                <label>
                  Способ доступа
                  <select value={auth} onChange={(e) => setAuth(e.target.value as typeof auth)}>
                    <option value="none">Публичный</option>
                    <option value="bearer">Bearer Token</option>
                    <option value="api_key">API-ключ в заголовке</option>
                  </select>
                </label>
                {auth === "api_key" && (
                  <label>
                    Название заголовка
                    <input
                      value={header}
                      onChange={(e) => setHeader(e.target.value)}
                      maxLength={64}
                    />
                  </label>
                )}
                <p>
                  Перечислите поля через запятую, например name!, count:integer, active:boolean.
                  Знак ! отмечает обязательное поле. В JSON можно передать список, например{" "}
                  <code>tags:string[]</code>.
                </p>
                {actions.map((action, i) => (
                  <div className={styles.action} key={i}>
                    <div className={styles.pair}>
                      <label>
                        Метод {i + 1}
                        <select
                          value={action.method}
                          onChange={(e) => update(i, { method: e.target.value, body: "" })}
                        >
                          {["GET", "POST", "PUT", "PATCH", "DELETE"].map((m) => (
                            <option key={m}>{m}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Путь {i + 1}
                        <input
                          value={action.path}
                          placeholder="/contacts/{id}"
                          maxLength={256}
                          onChange={(e) => update(i, { path: e.target.value })}
                        />
                      </label>
                    </div>
                    <label>
                      Параметры запроса {i + 1}
                      <input
                        value={action.query ?? ""}
                        maxLength={512}
                        placeholder="page:integer, search"
                        onChange={(e) => update(i, { query: e.target.value })}
                      />
                    </label>
                    {action.method !== "GET" && (
                      <>
                        <label>
                          Поля JSON {i + 1}
                          <textarea
                            value={action.body ?? ""}
                            rows={action.body?.trimStart().startsWith("{") ? 5 : 2}
                            maxLength={16_384}
                            spellCheck={false}
                            autoComplete="off"
                            placeholder="name!, tags:string[], active:boolean"
                            onChange={(e) => update(i, { body: e.target.value })}
                          />
                        </label>
                        <details>
                          <summary>Как задать вложенные поля по примеру JSON</summary>
                          <p>
                            Вставьте в поле выше вымышленный пример вместо перечня полей. Оставьте в
                            каждом списке один элемент.
                          </p>
                          <pre>{'{"items":[{"sku":"A1","count":2}]}'}</pre>
                          <p>
                            Браузер отправит на проверку только структуру, имена и типы полей. Все
                            поля примера станут обязательными. Для выбора обязательных полей
                            используйте OpenAPI.
                          </p>
                        </details>
                      </>
                    )}
                    {actions.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          change();
                          setActions(actions.filter((_, j) => i !== j));
                        }}
                      >
                        Убрать действие {i + 1}
                      </button>
                    )}
                  </div>
                ))}
                <button
                  type="button"
                  disabled={actions.length >= 32}
                  onClick={() => {
                    change();
                    setActions([...actions, { method: "GET", path: "" }]);
                  }}
                >
                  Добавить действие
                </button>
              </>
            )}
            <p>
              Не вставляйте секреты в адрес или описание. Ключ можно будет указать отдельно при
              выдаче доступа.
            </p>
            {error && <p role="alert">{error}</p>}
            <button
              type="button"
              className={styles.primary}
              onClick={() => {
                change();
                try {
                  preview(
                    kind === "github"
                      ? githubTemplate(repo, access, directory)
                      : kind === "gitlab"
                        ? gitlabTemplate(gitlabId, gitlabAccess)
                        : serviceTemplate(id.trim(), url.trim(), actions, auth, header.trim())
                  );
                } catch (err) {
                  setError(err instanceof Error ? err.message : "Проверьте параметры");
                }
              }}
            >
              Проверить действия
            </button>
          </fieldset>
        )
      )}
    </section>
  );
}
