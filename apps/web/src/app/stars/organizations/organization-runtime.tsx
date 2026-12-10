"use client";

import { useEffect, useRef, useState } from "react";
import type { StarsOrganization } from "@cosmora/contracts";
import { membershipRequest } from "./organization-members";
import styles from "./organization.module.css";

type RuntimeStatus = {
  team_scope: string;
  organization_version: number;
  local: { available: false; reason: "ORGANIZATION_RUNNER_NOT_CONNECTED" };
  cloud: { available: false; reason: "REMOTE_NODE_NOT_CONFIGURED" };
  execution_enabled: false;
  handoff_enabled: false;
  scheduler_location: "api_server";
};

export function OrganizationRuntime({ organization }: { organization: StarsOrganization }) {
  const [status, setStatus] = useState<RuntimeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    return () => controller.current?.abort();
  }, []);
  const refresh = async () => {
    if (controller.current) return;
    const c = new AbortController();
    controller.current = c;
    setBusy(true);
    setStatus(null);
    setIssue("");
    try {
      const next = await membershipRequest<RuntimeStatus>(
        "/api/v1/stars/organizations/" + encodeURIComponent(organization.team_scope) + "/runtime",
        c.signal
      );
      if (c.signal.aborted) return;
      if (
        next.team_scope !== organization.team_scope ||
        next.organization_version !== organization.version ||
        next.execution_enabled !== false ||
        next.handoff_enabled !== false ||
        next.local.available !== false ||
        next.cloud.available !== false ||
        next.scheduler_location !== "api_server"
      )
        throw Error("RUNTIME_STATUS_MISMATCH");
      setStatus(next);
    } catch {
      if (!c.signal.aborted)
        setIssue("Статус не подтверждён. Проверьте доступ и версию организации.");
    } finally {
      if (controller.current === c) controller.current = null;
      if (!c.signal.aborted) setBusy(false);
    }
  };
  return (
    <section className={styles.panel} aria-label="Гибридное исполнение">
      <h2>Hybrid Runtime</h2>
      <p className={styles.muted}>
        Подключение исполнительных узлов требует подтверждённой серверной регистрации. Наличие
        локального сервера не подтверждает доступность компьютера владельца.
      </p>
      <button type="button" disabled={busy} onClick={() => void refresh()}>
        Проверить состояние исполнения
      </button>
      {issue && <p className={styles.notice}>{issue}</p>}
      {status && (
        <div>
          <p>Локальное исполнение: организационный runner не подключён.</p>
          <p>Облачное исполнение: удалённый узел не настроен.</p>
          <p>Перенос исполнения: выключен.</p>
          <p>
            Планировщик инициатив находится на API-сервере. При выключении этого сервера он не
            выполняет проверки.
          </p>
        </div>
      )}
    </section>
  );
}
