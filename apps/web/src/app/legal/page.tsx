"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import styles from "../personal-settings/personal-settings.module.css";
type LegalDocument = {
  kind: "terms" | "privacy_notice";
  version: string;
  text: string;
  sha256: string;
  acknowledged: boolean;
};
export default function LegalPage() {
  const [documents, setDocuments] = useState<LegalDocument[] | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/v1/legal/current", {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal
    })
      .then(async (response) => {
        if (!response.ok) throw Error("LEGAL_UNAVAILABLE");
        const result = (await response.json()) as { documents: LegalDocument[] };
        if (!controller.signal.aborted) {
          setDocuments(result.documents);
          setError(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setDocuments(null);
          setError(true);
        }
      });
    return () => controller.abort();
  }, [revision]);
  const acknowledge = async (doc: LegalDocument) => {
    setBusy(true);
    setError(false);
    try {
      const response = await fetch("/api/v1/legal/acknowledge", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: doc.kind,
          version: doc.version,
          sha256: doc.sha256,
          acknowledged: true
        })
      });
      if (!response.ok) throw Error("LEGAL_ACKNOWLEDGMENT_FAILED");
      setRevision((value) => value + 1);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className={styles.page}>
      <Link href="/">← Kosmora</Link>
      <h1>Документы и подтверждения</h1>
      {error && (
        <p role="alert">Не удалось получить или подтвердить документ. Обновите страницу.</p>
      )}
      {documents === null ? (
        <p>Документы пока недоступны.</p>
      ) : documents.length === 0 ? (
        <p>Утверждённые документы ещё не опубликованы.</p>
      ) : (
        documents.map((doc) => (
          <section key={doc.kind + doc.sha256}>
            <h2>
              {doc.kind === "terms" ? "Условия использования" : "Уведомление о конфиденциальности"}
            </h2>
            <p>Версия: {doc.version}</p>
            <pre
              style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontFamily: "inherit" }}
            >
              {doc.text}
            </pre>
            {doc.acknowledged ? (
              <p>Эта версия подтверждена.</p>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void acknowledge(doc);
                }}
              >
                {doc.kind === "terms"
                  ? "Подтверждаю условия этой версии"
                  : "Подтверждаю ознакомление"}
              </button>
            )}
          </section>
        ))
      )}
    </main>
  );
}
