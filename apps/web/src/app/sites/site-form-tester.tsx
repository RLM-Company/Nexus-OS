"use client";
import { useState } from "react";
import styles from "./sites.module.css";

type Field = {
  name: string;
  type: "text" | "email" | "number" | "checkbox" | "textarea";
  required: boolean;
};
type FormDefinition = { id: string; fields: Field[] };
export function inspectSiteForms(html: string): FormDefinition[] {
  const template = document.createElement("template");
  template.innerHTML = html;
  return [...template.content.querySelectorAll("form")].slice(0, 8).map((form, index) => {
    const seen = new Set<string>();
    const fields: Field[] = [];
    for (const control of [...form.querySelectorAll("input[name],textarea[name]")].slice(0, 20)) {
      const name = control.getAttribute("name") ?? "";
      const type =
        control.localName === "textarea"
          ? "textarea"
          : (control.getAttribute("type") ?? "text").toLowerCase();
      if (
        !/^[a-zA-Z][a-zA-Z0-9_-]{0,59}$/u.test(name) ||
        seen.has(name) ||
        !["text", "email", "number", "checkbox", "textarea"].includes(type)
      )
        continue;
      seen.add(name);
      fields.push({
        name,
        type: type as Field["type"],
        required: control.hasAttribute("required")
      });
    }
    return { id: "form-" + (index + 1), fields };
  });
}
export function SiteFormTester({ content }: { content: string }) {
  const [snapshot, setSnapshot] = useState<{ source: string; forms: FormDefinition[] } | null>(
    null
  );
  const [result, setResult] = useState<{ source: string; form: string; fields: string[] } | null>(
    null
  );
  const forms = snapshot?.source === content ? snapshot.forms : [];
  return (
    <section className={styles.task} aria-label="Тестирование форм">
      <h3>Формы и интеграции</h3>
      <p>
        Локальный тест структуры. Не вводите реальные персональные данные. Запросы наружу, отправка
        писем и хранение заявок отключены.
      </p>
      <button
        type="button"
        onClick={() => {
          setSnapshot({ source: content, forms: inspectSiteForms(content) });
          setResult(null);
        }}
      >
        Найти формы страницы
      </button>
      {snapshot && snapshot.source !== content && <p>Страница изменилась. Повторите поиск форм.</p>}
      {snapshot?.source === content && !forms.length && <p>Формы не найдены.</p>}
      {forms.map((form) => (
        <form
          key={form.id}
          aria-label={"Тест " + form.id}
          onSubmit={(event) => {
            event.preventDefault();
            const names = form.fields.map((field) => field.name);
            setResult({ source: content, form: form.id, fields: names });
            event.currentTarget.reset();
          }}
        >
          <strong>{form.id}</strong>
          {form.fields.map((field) => (
            <label key={field.name}>
              {field.name}
              {field.required ? " *" : ""}
              {field.type === "textarea" ? (
                <textarea maxLength={500} required={field.required} />
              ) : (
                <input type={field.type} required={field.required} maxLength={500} />
              )}
            </label>
          ))}
          <button type="submit" disabled={!form.fields.length}>
            Проверить отправку локально
          </button>
        </form>
      ))}
      {result?.source === content && (
        <p role="status">
          Локальная валидация пройдена: {result.form}, поля {result.fields.join(", ")}. Данные не
          отправлены и не сохранены.
        </p>
      )}
      <details>
        <summary>Подключение обработчика</summary>
        <p>
          Внешний API: не подключён. Для реальных заявок требуется серверный обработчик с
          разрешением владельца, проверкой данных, ограничениями частоты, хранением секретов на
          сервере и политикой персональных данных.
        </p>
        <button type="button" disabled>
          Подключить внешний API (недоступно)
        </button>
      </details>
    </section>
  );
}
