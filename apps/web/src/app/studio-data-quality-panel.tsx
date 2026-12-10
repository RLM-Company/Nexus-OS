"use client";
import { useState } from "react";
import { spreadsheetAddress } from "@cosmora/contracts/data-formulas";
import type { QualityResult, CleanChange, Duplicate } from "./studio-data-quality";
import type { TableState } from "./studio-data-structure";
import styles from "./studio-data-workbench.module.css";

export type QualityPlan =
  | { kind: "trim" | "normalize"; changes: CleanChange[] }
  | { kind: "duplicates"; duplicates: Duplicate[] };
type Draft = { plan: QualityPlan; table: TableState["table"]; settings: TableState["settings"] };
const issueNames = {
  missing: "Пустая ячейка",
  invalid: "Некорректное число",
  whitespace: "Пробелы по краям",
  formula: "Ошибка формулы",
  outlier: "Возможная аномалия"
} as const;
export function QualityPanel({
  state,
  enabled,
  onEnable,
  result,
  disabled,
  hasFormulas,
  onApply
}: {
  state: TableState;
  enabled: boolean;
  onEnable: (v: boolean) => void;
  result: QualityResult | null;
  disabled: boolean;
  hasFormulas: boolean;
  onApply: (plan: QualityPlan) => boolean;
}) {
  const [draft, setDraft] = useState<Draft | null>(null),
    [page, setPage] = useState(0);
  const stale = !!draft && (draft.table !== state.table || draft.settings !== state.settings);
  const capture = (plan: QualityPlan) =>
    setDraft({ plan, table: state.table, settings: state.settings });
  const short = (value: string) => (value.length > 100 ? value.slice(0, 100) + "…" : value);
  return (
    <section className={styles.box} aria-label="Качество данных">
      <h3>Анализ и очистка данных</h3>
      <label>
        <input
          type="checkbox"
          checked={enabled}
          disabled={disabled}
          onChange={(e) => {
            setDraft(null);
            setPage(0);
            onEnable(e.target.checked);
          }}
        />
        Проверять качество данных локально
      </label>
      {enabled &&
        (!result ? (
          <p role="status">Анализирую данные…</p>
        ) : (
          <>
            <p>
              Проверено {result.sourceRows} строк после фильтров. Замечаний по ячейкам:{" "}
              {result.issueCount}. Точных повторов строк: {result.duplicateCount}.
            </p>
            <div className={styles.tableWrap}>
              <table>
                <thead>
                  <tr>
                    {[
                      "Столбец",
                      "Пусто",
                      "Ошибки чисел",
                      "Числа",
                      "Пробелы",
                      "Ошибки формул",
                      "Аномалии"
                    ].map((h) => (
                      <th key={h} scope="col">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.columns.map((c) => (
                    <tr key={c.column}>
                      <th scope="row">{state.table.headers[c.column]}</th>
                      <td>{c.missing}</td>
                      <td>{c.invalid}</td>
                      <td>{c.numeric}</td>
                      <td>{c.whitespace}</td>
                      <td>{c.formulaErrors}</td>
                      <td>
                        {c.outliers}
                        {c.lower !== null && c.upper !== null && (
                          <small>
                            {" "}
                            (IQR: {c.lower.toPrecision(4)}…{c.upper.toPrecision(4)})
                          </small>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <small>
              Числовые аномалии: правило 1,5 IQR, минимум 8 чисел и ненулевой межквартильный размах.
              Это сигнал для проверки, а не ошибка. Дубликаты — точное совпадение всех исходных
              ячеек в отфильтрованных строках; сохраняется первая исходная строка.
            </small>
            {result.issues.length > 0 && (
              <details>
                <summary>
                  Замечания (первые {result.issues.length} из {result.issueCount})
                </summary>
                <div className={styles.tableWrap}>
                  <table>
                    <thead>
                      <tr>
                        <th>Ячейка</th>
                        <th>Замечание</th>
                        <th>Исходное значение</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.issues.slice(page * 20, page * 20 + 20).map((issue, i) => (
                        <tr key={i}>
                          <th scope="row">{spreadsheetAddress(issue.row, issue.column)}</th>
                          <td>{issueNames[issue.kind]}</td>
                          <td>{short(state.table.rows[issue.row]?.[issue.column] ?? "") || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className={styles.controls}>
                  <button
                    type="button"
                    disabled={page === 0}
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                  >
                    Назад
                  </button>
                  <button
                    type="button"
                    disabled={(page + 1) * 20 >= result.issues.length}
                    onClick={() => setPage((p) => p + 1)}
                  >
                    Далее
                  </button>
                </div>
              </details>
            )}
            <div className={styles.controls}>
              <button
                type="button"
                disabled={disabled || !result.trim.length}
                onClick={() => capture({ kind: "trim", changes: result.trim })}
              >
                Убрать пробелы ({result.trim.length} из {result.trimCount})
              </button>
              <button
                type="button"
                disabled={disabled || !result.normalize.length}
                onClick={() => capture({ kind: "normalize", changes: result.normalize })}
              >
                Нормализовать числа ({result.normalize.length} из {result.normalizeCount})
              </button>
              <button
                type="button"
                disabled={disabled || hasFormulas || !result.duplicates.length}
                onClick={() => capture({ kind: "duplicates", duplicates: result.duplicates })}
              >
                Удалить точные дубликаты ({result.duplicates.length} из {result.duplicateCount})
              </button>
            </div>
            <small>
              До 100 изменений за операцию. Нормализация удаляет группирующие пробелы и заменяет
              десятичную запятую точкой, не округляя и не меняя ведущие нули. Формулы не
              переписываются. Ячейки длиннее 1000 символов не включаются в пакет. Удаление строк
              запрещено при активных формулах; оформление удаляемых строк также удаляется.
            </small>
          </>
        ))}
      {enabled && draft && (
        <section aria-label="Предпросмотр очистки">
          <h4>Предпросмотр очистки</h4>
          {stale && <p role="alert">Таблица изменилась. Создайте новый предпросмотр.</p>}
          <div className={styles.tableWrap}>
            <table>
              <thead>
                {draft.plan.kind === "duplicates" ? (
                  <tr>
                    <th>Удалить (строка Excel)</th>
                    <th>Сохранить</th>
                  </tr>
                ) : (
                  <tr>
                    <th>Ячейка</th>
                    <th>Было</th>
                    <th>Станет</th>
                  </tr>
                )}
              </thead>
              <tbody>
                {draft.plan.kind === "duplicates"
                  ? draft.plan.duplicates.map((d) => (
                      <tr key={d.row}>
                        <td>{d.row + 2}</td>
                        <td>{d.first + 2}</td>
                      </tr>
                    ))
                  : draft.plan.changes.map((c) => (
                      <tr key={c.row + ":" + c.column}>
                        <th scope="row">{spreadsheetAddress(c.row, c.column)}</th>
                        <td>
                          <code>{JSON.stringify(c.before)}</code>
                        </td>
                        <td>
                          <code>{JSON.stringify(c.after)}</code>
                        </td>
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
          <div className={styles.controls}>
            <button
              type="button"
              disabled={stale || disabled}
              onClick={() => {
                if (onApply(draft.plan)) setDraft(null);
              }}
            >
              Подтвердить очистку
            </button>
            <button type="button" onClick={() => setDraft(null)}>
              Отмена
            </button>
          </div>
        </section>
      )}
    </section>
  );
}
