"use client";

import { useState } from "react";
import { recordIdPath, type RecordMapping } from "@cosmora/core/integrations-browser";
import type { Draft } from "./compatibility";
import styles from "./builder.module.css";

type Operation = Draft["operations"][number];
type Props = {
  draft: Draft;
  busy: boolean;
  editing: string | null;
  select: (id: string | null) => void;
  apply: (op: Operation, mapping?: RecordMapping) => void;
};

export function RecordReadbackEditor(props: Props) {
  const { draft, editing, select, busy } = props;
  return draft.record_readers?.map((pair) => {
    const post = draft.operations.find((op) => op.id === pair.operation_id);
    const get = draft.operations.find((op) => op.id === pair.read_operation_id);
    if (!post || !get) return null;
    const active = editing === post.id;
    if (editing && !active) return null;
    return (
      <section key={post.id} className={styles.picker} aria-label={"Сверка " + post.path}>
        <strong>Сверка после создания</strong>
        <p>
          <bdi>POST {post.path}</bdi> → <bdi>GET {get.path}</bdi>
        </p>
        {active ? (
          <Fields
            post={post}
            parameter={pair.parameter}
            busy={busy}
            apply={props.apply}
            close={() => select(null)}
          />
        ) : (
          <>
            {!post.record_readback && (
              <p>
                {pair.parameter === "id"
                  ? "По умолчанию оба ответа должны содержать поле id на верхнем уровне."
                  : "Укажите, из каких полей брать номер записи для проверки."}
              </p>
            )}
            <button type="button" disabled={busy} onClick={() => select(post.id)}>
              {post.record_readback ? "Изменить сверку" : "Настроить сверку"}
            </button>
          </>
        )}
      </section>
    );
  });
}

function Fields({
  post,
  parameter,
  busy,
  apply,
  close
}: Pick<Props, "busy" | "apply"> & { post: Operation; parameter: string; close: () => void }) {
  const [created, setCreated] = useState(post.record_readback?.created_id ?? "id");
  const [read, setRead] = useState(post.record_readback?.read_id ?? "id");
  const valid = recordIdPath(created) && recordIdPath(read);
  return (
    <fieldset className={styles.form} disabled={busy} aria-label="Поля идентификатора">
      <p>
        Укажите пути к ID через точку. Kosmora сравнит поля той же записи. Для чтения понадобится
        отдельное подтверждение.
      </p>
      <div className={styles.pair}>
        <label>
          ID в ответе на создание
          <input
            value={created}
            maxLength={128}
            placeholder="data.id"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={!recordIdPath(created)}
            onChange={(e) => setCreated(e.target.value)}
          />
        </label>
        <label>
          ID в ответе на чтение
          <input
            value={read}
            maxLength={128}
            placeholder="result.orderId"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={!recordIdPath(read)}
            onChange={(e) => setRead(e.target.value)}
          />
        </label>
      </div>
      {!valid && (
        <p role="alert">
          Укажите до четырёх имён полей без ссылок и массивов. В конце нужен идентификатор, например
          data.id или result.orderId.
        </p>
      )}
      <div className={styles.orderActions}>
        <button
          type="button"
          className={styles.primary}
          disabled={!valid}
          onClick={() => apply(post, { parameter, created_id: created, read_id: read })}
        >
          Проверить схему
        </button>
        <button type="button" onClick={close}>
          Отмена
        </button>
        {post.record_readback && (
          <button type="button" onClick={() => apply(post)}>
            {parameter === "id" ? "Вернуть стандартные поля" : "Убрать сверку"}
          </button>
        )}
      </div>
    </fieldset>
  );
}
