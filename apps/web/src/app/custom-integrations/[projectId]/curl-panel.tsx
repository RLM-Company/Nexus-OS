import { useRef, useState } from "react";
import { importCurl } from "./curl-import";
import type { Template } from "./quick-api";
import styles from "./builder.module.css";

export function CurlPanel({
  busy,
  preview,
  reset
}: {
  busy: boolean;
  preview: (template: Template) => void;
  reset: () => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [name, setName] = useState("");
  const [local, setLocal] = useState<ReturnType<typeof importCurl> | null>(null);
  const [message, setMessage] = useState("");
  function invalidate() {
    setLocal(null);
    setMessage("");
    reset();
  }
  function parse() {
    invalidate();
    if (!input.current) return;
    try {
      setLocal(importCurl(name, input.current.value));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Проверьте пример.");
    } finally {
      input.current.value = "";
    }
  }
  return (
    <fieldset disabled={busy} className={styles.form + " " + styles.curl}>
      <legend>Импорт cURL</legend>
      <label>
        Имя подключения
        <input
          value={name}
          onChange={(event) => {
            invalidate();
            setName(event.target.value);
          }}
          placeholder="orders"
          maxLength={64}
        />
      </label>
      <p>
        Вставьте пример с вымышленными данными. Замените личные данные в пути на {"{id}"}. Браузер
        разберёт команду без запуска и очистит поле.
      </p>
      <label>
        Пример cURL
        <textarea
          ref={input}
          rows={4}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="none"
          maxLength={32768}
          onChange={invalidate}
          placeholder={"curl https://api.example.com/orders --json '{\"quantity\":2}'"}
        />
      </label>
      <button type="button" onClick={parse}>
        Разобрать на устройстве
      </button>
      {message && <p role="alert">{message}</p>}
      {local && (
        <div className={styles.form}>
          <strong>Что получит Kosmora</strong>
          <p className={styles.target}>
            {local.method} {local.template.baseUrl}
            {local.path}
          </p>
          <p>
            {local.auth === "none" ? "Без авторизации." : "Ключ удалён. Доступ выдаётся отдельно."}{" "}
            Сверьте адрес и имена полей. Значения из примера удалены. Параметры запроса станут
            обязательными строками, поля JSON сохранят тип и тоже станут обязательными.
          </p>
          <details>
            <summary>Посмотреть схему</summary>
            <pre>{JSON.stringify(JSON.parse(local.template.document), null, 2)}</pre>
          </details>
          <button type="button" className={styles.primary} onClick={() => preview(local.template)}>
            Отправить схему на проверку
          </button>
        </div>
      )}
    </fieldset>
  );
}
