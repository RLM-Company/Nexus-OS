"use client";

import { OrbitSelect } from "./ui/orbit-select";
import { useCallback, useEffect, useState, useRef } from "react";
import { ServiceWriteJournal } from "./service-write-journal";
import { McpToolRunner } from "./mcp-tool-runner";
import styles from "./integration-tools.module.css";
import type { ChatAttachment } from "@cosmora/contracts/chat-attachments";
import { IntegrationAccounts, type AccountView } from "./integration-accounts";

type Service = {
  account?: AccountView;
  id: string;
  app: string;
  configured: boolean;
  operations: { id: string; kind: "read" | "write" }[];
};
type Status = { stopped: boolean; services: Service[] };
export type ProjectServiceStatus = { project: string; value: Status | null };
const labels: Record<string, string> = {
  search: "Поиск",
  read: "Прочитать письмо",
  list: "Список событий"
};

export function ServiceIntegrations({
  project,
  onCompose,
  onStatus
}: {
  project: string;
  onCompose?: (prompt: string, files?: ChatAttachment[]) => void;
  onStatus: (status: ProjectServiceStatus) => void;
}) {
  const [status, setStatus] = useState<Status | null>(null),
    [error, setError] = useState(false),
    [selected, setSelected] = useState("");
  const path = `/api/v1/projects/${encodeURIComponent(project)}/integrations/services`;
  const loadSequence = useRef(0);
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const sequence = ++loadSequence.current;
      try {
        const response = await fetch(path, { cache: "no-store", ...(signal ? { signal } : {}) });
        if (!response.ok) throw Error();
        const value = (await response.json()) as Status;
        if (!Array.isArray(value.services)) throw Error();
        if (signal?.aborted || sequence !== loadSequence.current) return false;
        setStatus(value);
        setError(false);
        onStatus({ project, value });
        return true;
      } catch {
        if (!signal?.aborted && sequence === loadSequence.current) {
          setError(true);
          onStatus({ project, value: null });
        }
        return false;
      }
    },
    [path, onStatus, project]
  );
  const onChange = useCallback(() => load(), [load]);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => {
      controller.abort();
      loadSequence.current++;
    };
  }, [load]);
  const configured = status?.services.filter((item) => item.configured) ?? [];
  const service = configured.find((item) => item.id === selected) ?? configured[0];
  return (
    <section
      className={styles.root}
      id="service-connections"
      aria-label="Подключения сервисов проекта"
    >
      <h3>Сервисы проекта</h3>
      {status && (
        <IntegrationAccounts
          project={project}
          services={status.services}
          stopped={status.stopped}
          onChange={onChange}
        />
      )}
      {!status && !error && <p role="status">Проверяем подключения…</p>}
      {error && (
        <p role="alert">Не удалось получить подключения. Обновите раздел перед запуском.</p>
      )}
      {status && !service && (
        <p>Подключите аккаунт выше. После входа здесь появятся его доступные операции.</p>
      )}
      {service && (
        <>
          <label>
            Сервис
            <OrbitSelect value={service.id} onChange={(event) => setSelected(event.target.value)}>
              {configured.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.app}
                </option>
              ))}
            </OrbitSelect>
          </label>
          <p>
            Доступ настроен. Успешность соединения подтверждается результатом операции. Показ одной
            страницы не означает чтение всех материалов аккаунта.
          </p>
          {service.operations.map((operation) => (
            <details key={service.id + operation.id}>
              <summary>{labels[operation.id] ?? operation.id}</summary>
              <McpToolRunner
                key={service.id + operation.id}
                project={project}
                path={`${path}/${service.id}`}
                tools={[
                  {
                    id: operation.id,
                    name: labels[operation.id] ?? operation.id,
                    kind: operation.kind
                  }
                ]}
                stopped={status?.stopped ?? true}
                initialArguments={
                  operation.id === "read"
                    ? '{"id":"идентификатор письма"}'
                    : operation.id === "search"
                      ? '{"query":"запрос"}'
                      : "{}"
                }
                title={`${service.app} · ${labels[operation.id] ?? operation.id}`}
                {...(onCompose ? { onCompose } : {})}
                {...(operation.id === "search"
                  ? {
                      argumentField: {
                        name: "query",
                        label: "Поисковый запрос",
                        placeholder: "Что найти в сервисе?"
                      }
                    }
                  : operation.id === "read"
                    ? {
                        argumentField: {
                          name: "id",
                          label: "Идентификатор письма",
                          placeholder: "ID из результатов поиска"
                        }
                      }
                    : {})}
              />
            </details>
          ))}
        </>
      )}
      {status?.services
        .filter((item) => item.account?.write_available || item.account?.write_enabled)
        .map((item) => (
          <ServiceWriteJournal
            key={project + item.id}
            project={project}
            service={item.id}
            enabled={Boolean(item.account?.write_enabled) && !status.stopped && !error}
          />
        ))}
      <details>
        <summary>Что нужно для подключения</summary>
        <p>
          Каждому сервису нужен собственный доступ с правом чтения: Gmail, Google Calendar,
          Microsoft Graph, Slack или Notion. Администратор регистрирует приложение, а владелец
          подключает свой аккаунт к проекту. Доступ Drive не открывает почту; пароли и токены в поле
          запроса вводить не нужно.
        </p>
        <p>
          Поддерживаются поиск и чтение писем Gmail/Outlook, первая страница событий основного
          календаря, поиск сообщений Slack и поиск страниц Notion по заголовкам. OAuth и обновление
          доступа работают после настройки приложений провайдера на сервере.
        </p>
      </details>
    </section>
  );
}
