import type { CreateSupplierWorkHandoff } from "@cosmora/contracts";
import { useEffect, useRef, useState } from "react";
import { supplierFileHash } from "./supplier-office-draft";
import type { LibraryFileView } from "./studio-files-library-client";

type PdfReference = NonNullable<CreateSupplierWorkHandoff["pdf_sources"]>[number];
export type SupplierPdfSelection = PdfReference & { name: string; bytes: number };
type LibraryPdf = LibraryFileView & { updated_at: string };
const MAX_SOURCES = 4;

export function SupplierPdfPicker({
  projectId,
  disabled,
  selected,
  onChange,
  onBusy
}: {
  projectId: string;
  disabled: boolean;
  selected: SupplierPdfSelection[];
  onChange: (selection: SupplierPdfSelection[]) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [revision, setRevision] = useState(0);
  const [library, setLibrary] = useState<LibraryPdf[] | null>(null);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  const base = "/api/v1/projects/" + encodeURIComponent(projectId) + "/document-library";

  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!revision) return;
    const lifetime = new AbortController();
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)]);
    void fetch(base, { signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const { files } = (await response.json()) as { files: LibraryPdf[] };
        if (!lifetime.signal.aborted)
          setLibrary(
            files.filter(
              (file) =>
                file.project_id === projectId &&
                file.format === "pdf" &&
                file.status === "ready" &&
                file.updated_at
            )
          );
      })
      .catch(() => {
        if (!lifetime.signal.aborted) setError("Список готовых PDF недоступен. Обновите список.");
      });
    return () => lifetime.abort();
  }, [base, projectId, revision]);

  const select = async (id: string) => {
    if (!id || pending.current || disabled || selected.length >= MAX_SOURCES) return;
    const file = library?.find((item) => item.id === id);
    if (!file || selected.some((item) => item.file_id === file.id)) return;
    const lifetime = new AbortController();
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(12000)]);
    pending.current = lifetime;
    onBusy(true);
    setError("");
    try {
      const response = await fetch(`${base}/${encodeURIComponent(file.id)}/download`, {
        signal,
        cache: "no-store"
      });
      if (!response.ok) throw Error();
      const original = await response.arrayBuffer();
      if (original.byteLength !== file.bytes) throw Error();
      const sha256 = await supplierFileHash(original);
      if (!signal.aborted)
        onChange([
          ...selected,
          { file_id: file.id, name: file.name, bytes: file.bytes, version: file.updated_at, sha256 }
        ]);
    } catch {
      if (!lifetime.signal.aborted)
        setError("Оригинал PDF недоступен. Обновите список и проверьте доступ.");
    } finally {
      pending.current = null;
      if (!lifetime.signal.aborted) onBusy(false);
    }
  };

  return (
    <fieldset disabled={disabled}>
      <legend>PDF из библиотеки проекта</legend>
      <button
        type="button"
        className="secondary"
        onClick={() => {
          setError("");
          setRevision((value) => value + 1);
        }}
      >
        {revision ? "Обновить список PDF" : "Загрузить список PDF"}
      </button>
      {library && (
        <label>
          Выбрать готовый PDF
          <select
            value=""
            disabled={selected.length >= MAX_SOURCES}
            onChange={(event) => void select(event.target.value)}
          >
            <option value="">{library.length ? "Выберите документ" : "Нет готовых PDF"}</option>
            {library.map((file) => (
              <option
                key={file.id}
                value={file.id}
                disabled={selected.some((item) => item.file_id === file.id)}
              >
                {file.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {selected.length > 0 && (
        <ul aria-label="Выбранные PDF из библиотеки">
          {selected.map((file) => (
            <li key={file.file_id}>
              {file.name} · версия <time dateTime={file.version}>{file.version}</time> ·{" "}
              {file.bytes} байт · SHA-256{" "}
              <code style={{ overflowWrap: "anywhere" }}>{file.sha256}</code>{" "}
              <a href={`${base}/${encodeURIComponent(file.file_id)}/download`}>Скачать оригинал</a>{" "}
              <button
                type="button"
                aria-label={`Убрать ${file.name}`}
                onClick={() => onChange(selected.filter((item) => item.file_id !== file.file_id))}
              >
                Убрать
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
