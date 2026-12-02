"use client";

import type { SupplierWorkEvidence, WorkArtifactVersion } from "@cosmora/contracts";
import { useEffect, useState } from "react";
import { SupplierWorkResult } from "../../../supplier-work-result";

type DeliveryView = {
  version: number;
  materials_version: number | null;
  can_accept: boolean;
  accepted_at: string | null;
  source_recheck?: "available" | "unavailable";
  source_changes?: {
    source_id: string;
    name: string;
    reason: "unavailable" | "changed";
    fields: string[];
  }[];
  evidence: SupplierWorkEvidence;
  files: Array<Pick<WorkArtifactVersion, "name" | "version" | "sha256">>;
};

export function Delivery({ projectId, workId }: { projectId: string; workId: string }) {
  const url = `/api/v1/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(workId)}/supplier-delivery`;
  const [view, setView] = useState<DeliveryView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const response = await fetch(url, { cache: "no-store", signal: controller.signal });
        if (response.status === 409) throw new Error("Не удалось подтвердить целостность файлов.");
        if (!response.ok) throw new Error("Поставка недоступна.");
        const delivery = (await response.json()) as DeliveryView;
        if (!controller.signal.aborted) setView(delivery);
      } catch (cause) {
        if (controller.signal.aborted) return;
        setView(null);
        setError(cause instanceof Error ? cause.message : "Поставка недоступна.");
      }
    };
    void load();
    return () => controller.abort();
  }, [url, refresh]);

  async function accept(version: number) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(url + "/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expected_version: version })
      });
      if (response.status === 409) {
        setError("Проверьте текущую версию поставки и повторите принятие.");
      } else if (!response.ok) {
        setError("Принятие поставки недоступно.");
      }
    } catch {
      setError("Не удалось подтвердить принятие. Проверьте состояние поставки.");
    } finally {
      setView(null);
      setRefresh((current) => current + 1);
      setBusy(false);
    }
  }

  return (
    <main style={{ padding: "clamp(16px, 4vw, 40px)", maxWidth: 1000, margin: "0 auto" }}>
      <h1>Поставка Koswork</h1>
      {error && <p role="alert">{error}</p>}
      {!view && !error && <p role="status">Загрузка поставки…</p>}
      {view && (
        <SupplierWorkResult
          projectId={projectId}
          workId={workId}
          source={undefined}
          instructions=""
          evidence={view.evidence}
          shared
        >
          <p>
            Версия задачи {view.version}
            {view.materials_version !== null && ` · версия материалов ${view.materials_version}`}
          </p>
          {view.source_recheck === "unavailable" && (
            <>
              <p>
                Один из исходных файлов недоступен для повторной сверки. Сохранённая поставка
                доступна.
              </p>
              <ul aria-label="Источники для повторной сверки">
                {view.source_changes?.map((change) => (
                  <li key={change.source_id}>
                    {change.name} ·{" "}
                    {change.reason === "changed"
                      ? "версия изменилась"
                      : "доступ отозван или файл удалён"}
                    {change.fields.length > 0 &&
                      ` · повторно сверить поля: ${change.fields.join(", ")}`}
                  </li>
                ))}
              </ul>
            </>
          )}
          <ul aria-label="Версии входных файлов">
            {view.evidence.source_files.map((file, index) => (
              <li key={index}>
                {file.name} · <code style={{ overflowWrap: "anywhere" }}>{file.sha256}</code>
              </li>
            ))}
          </ul>
          <ul aria-label="Готовые файлы">
            {view.files.map((file) => (
              <li key={file.name}>
                <a download href={`${url}/files/${encodeURIComponent(file.name)}`}>
                  {file.name}
                </a>{" "}
                · версия {file.version} ·{" "}
                <code style={{ overflowWrap: "anywhere" }}>{file.sha256}</code>
              </li>
            ))}
          </ul>
          {view.accepted_at ? (
            <p role="status">
              Результат принят {new Date(view.accepted_at).toLocaleString("ru-RU")}.
            </p>
          ) : (
            view.can_accept && (
              <button
                className="manager-work-action primary"
                type="button"
                disabled={busy}
                onClick={() => void accept(view.version)}
              >
                Принять результат
              </button>
            )
          )}
        </SupplierWorkResult>
      )}
    </main>
  );
}
