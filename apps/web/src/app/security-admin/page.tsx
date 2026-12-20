"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import styles from "../personal-settings/personal-settings.module.css";
type Summary = {
  generated_at: string;
  active_owners: number;
  mfa_enrolled: number;
  active_sessions: number;
  mfa_sessions: number;
  auth_audit_events_24h: number;
  privacy_errors: number;
  privacy_operations: number;
  process_stop: boolean;
  legal_documents_configured: boolean;
};
export default function SecurityAdmin() {
  const [data, setData] = useState<Summary | null>(null);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/v1/security-admin/summary", {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal
    })
      .then(async (response) => {
        if (!response.ok) throw Error("SECURITY_ADMIN_UNAVAILABLE");
        const summary = (await response.json()) as Summary;
        if (!controller.signal.aborted) {
          setData(summary);
          setError(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setData(null);
          setError(true);
        }
      });
    return () => controller.abort();
  }, [revision]);
  return (
    <main className={styles.page}>
      <Link href="/">← Kosmora</Link>
      <h1>Безопасность Kosmora</h1>
      <button
        type="button"
        onClick={() => {
          setData(null);
          setRevision((value) => value + 1);
        }}
      >
        Обновить
      </button>
      {error ? (
        <p role="alert">Требуется разрешённый аккаунт с MFA.</p>
      ) : !data ? (
        <p>Загрузка…</p>
      ) : (
        <>
          <p>
            Активные владельцы: {data.active_owners}. Настроили MFA: {data.mfa_enrolled}.
          </p>
          <p>
            Сеансы: {data.active_sessions}, из них MFA: {data.mfa_sessions}.
          </p>
          <p>События аудита за 24 часа: {data.auth_audit_events_24h}.</p>
          <p>
            Операции с данными: {data.privacy_operations}; ошибки: {data.privacy_errors}.
          </p>
          <p>Emergency Stop: {data.process_stop ? "активен" : "не активен"}.</p>
          <p>
            Юридические документы:{" "}
            {data.legal_documents_configured ? "заданы оператором" : "не утверждены"}.
          </p>
          <p>Проверка резервных копий и внешних уведомлений здесь не подтверждается.</p>
          <small>{data.generated_at}</small>
        </>
      )}
    </main>
  );
}
