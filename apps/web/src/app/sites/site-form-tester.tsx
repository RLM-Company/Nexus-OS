"use client";
import { useState } from "react";
import styles from "./sites.module.css";

type Field = {
  name: string;
  type: "text" | "email" | "number" | "checkbox" | "textarea" | "select";
  required: boolean;
  min?: string;
  max?: string;
  step?: string;
  maxLength?: number;
  minLength?: number;
  options?: { value: string; label: string }[];
};
type FormDefinition = { id: string; fields: Field[]; limitations: string[] };
export function inspectSiteForms(html: string): FormDefinition[] {
  const template = document.createElement("template");
  template.innerHTML = html;
  return [...template.content.querySelectorAll("form")].slice(0, 8).map((form, index) => {
    const seen = new Set<string>();
    const fields: Field[] = [];
    const limitations: string[] = [];
    const controls = [...form.querySelectorAll("input[name],textarea[name],select[name]")];
    if (controls.length > 20) limitations.push("Проверяются только первые 20 полей.");
    for (const control of controls.slice(0, 20)) {
      if (control.matches(":disabled") || control.getAttribute("type") === "hidden") continue;
      const name = control.getAttribute("name") ?? "";
      const type =
        control.localName === "textarea"
          ? "textarea"
          : control.localName === "select"
            ? "select"
            : (control.getAttribute("type") ?? "text").toLowerCase();
      if (
        !/^[a-zA-Z][a-zA-Z0-9_-]{0,59}$/u.test(name) ||
        seen.has(name) ||
        !["text", "email", "number", "checkbox", "textarea", "select"].includes(type) ||
        control.hasAttribute("multiple")
      ) {
        limitations.push("Не поддерживается поле " + name.slice(0, 60));
        continue;
      }
      seen.add(name);
      const field: Field = {
        name,
        type: type as Field["type"],
        required: control.hasAttribute("required")
      };
      if (type === "number") {
        for (const key of ["min", "max", "step"] as const) {
          const value = control.getAttribute(key);
          if (
            value !== null &&
            ((value === "any" && key === "step") ||
              (value.trim() !== "" && Number.isFinite(Number(value))))
          )
            field[key] = value;
        }
      }
      if (type === "text" || type === "email" || type === "textarea") {
        for (const key of ["minLength", "maxLength"] as const) {
          const value = control.getAttribute(key.toLowerCase());
          if (value !== null && /^\d{1,6}$/.test(value)) {
            field[key] = Math.min(500, Number(value));
            if (Number(value) > 500)
              limitations.push("Длина поля " + name + " ограничена 500 символами в тесте.");
          }
        }
      }
      if (control.hasAttribute("pattern") || control.hasAttribute("readonly"))
        limitations.push("Специальные ограничения поля " + name + " не моделируются.");
      if (type === "select") {
        const options = [...control.querySelectorAll("option")].filter(
          (option) => !option.matches(":disabled")
        );
        if (options.length > 50)
          limitations.push("Проверяются только первые 50 вариантов " + name + ".");
        field.options = options
          .slice(0, 50)
          .map((option) => ({
            value: option.value.slice(0, 500),
            label: (option.label || option.textContent || "").slice(0, 200)
          }));
      }
      fields.push(field);
    }
    return { id: "form-" + (index + 1), fields, limitations };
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
          onChange={() => setResult(null)}
          onSubmit={(event) => {
            event.preventDefault();
            const names = form.fields.map((field) => field.name);
            setResult({ source: content, form: form.id, fields: names });
            event.currentTarget.reset();
          }}
        >
          <strong>{form.id}</strong>
          {form.limitations.length > 0 && <p>Ограничения теста: {form.limitations.join(" ")}</p>}
          {form.fields.map((field) => (
            <label key={field.name}>
              {field.name}
              {field.required ? " *" : ""}
              {field.type === "textarea" ? (
                <textarea
                  aria-label={field.name}
                  maxLength={field.maxLength ?? 500}
                  minLength={field.minLength}
                  required={field.required}
                />
              ) : field.type === "select" ? (
                <select aria-label={field.name} required={field.required} defaultValue="">
                  <option value="">Выберите вариант</option>
                  {field.options?.map((option, i) => (
                    <option key={i} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  aria-label={field.name}
                  type={field.type}
                  required={field.required}
                  maxLength={field.maxLength ?? 500}
                  minLength={field.minLength}
                  min={field.min}
                  max={field.max}
                  step={field.step}
                />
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
          Локальная валидация поддерживаемых полей пройдена: {result.form}, поля{" "}
          {result.fields.join(", ")}. Данные не отправлены и не сохранены.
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
