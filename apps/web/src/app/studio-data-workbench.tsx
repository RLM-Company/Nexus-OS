"use client";
import { ComposerSourcePicker, type ComposerSources } from "./composer-handoff";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  formulaKey,
  spreadsheetAddress,
  materializeFormulaValues,
  type FormulaValue
} from "@cosmora/contracts/data-formulas";
import {
  replaceWorkbookSheet,
  changeWorkbookSheet,
  serializeDataWorkbook,
  workbookHasFormulas,
  WORKBOOK_SHEETS,
  type DataWorkbook
} from "@cosmora/contracts/data-workbook";
import { TableGenerationPanel } from "./studio-data-generation-panel";
import { QualityPanel } from "./studio-data-quality-panel";
import {
  applyQualityCleaning,
  removeQualityDuplicates,
  type QualityResult
} from "./studio-data-quality";
import { TableAiEditPanel } from "./studio-data-ai-edit-panel";
import { applyAiEdit } from "./studio-data-ai-edit";
import { TableRecoveryPanel } from "./studio-data-recovery-panel";
import { parseRecoveryContent } from "./studio-data-recovery";
import { WorkbookPanel } from "./studio-data-workbook-panel";
import {
  formattedCell,
  styleMap,
  styleKey,
  type CellStyle
} from "@cosmora/contracts/data-cell-styles";
import { TableFormatPanel, cellCss } from "./studio-data-format-panel";
import { AdvancedChartPanel } from "./studio-data-advanced-chart-panel";
import type { AdvancedChartResult } from "./studio-data-advanced-chart";
import { PivotPanel } from "./studio-data-pivot-panel";
import type { PivotResult } from "./studio-data-pivot";
import type { ChatAttachment } from "@cosmora/contracts/chat-attachments";
import type { CsvTable } from "./studio-csv";
import type { DataCellEdit } from "./studio-data-edit";
import {
  applyTableStructure,
  applyFormulaEdit,
  applyTableHistory,
  createTableState,
  makeCellHistory,
  makeStructureHistory,
  pushTableHistory,
  type TableState,
  type TableHistoryEntry,
  type TableStructureOperation
} from "./studio-data-structure";
import { TableCreatePanel, TableStructurePanel } from "./studio-data-structure-panel";
import {
  DATA_LIMITS,
  type DataChart,
  type DataFilter,
  type DataOperator,
  type DataResult,
  type DataSettings,
  type DataType
} from "./studio-data-core";
import {
  attachmentData,
  dataReport,
  dataSvg,
  exportData,
  exportWorkspace
} from "./studio-data-export";
import { StudioFiles } from "./studio-files";
import styles from "./studio-data-workbench.module.css";
import { ShiningText, SystemMessage } from "./ui/kosmora-controls";
import { ProjectTables } from "./project-tables";
import type { XlsxSheet } from "./studio-data-xlsx-import";

type Response =
  | {
      id: number;
      kind: "loaded";
      name: string;
      table: CsvTable;
      settings: DataSettings;
      warnings?: string[];
      book?: DataWorkbook;
    }
  | { id: number; kind: "xlsx-index"; sheets: XlsxSheet[] }
  | {
      id: number;
      kind: "result";
      result: DataResult;
      formulas: FormulaValue[];
      advanced: AdvancedChartResult | null;
      pivot: PivotResult | null;
      quality: QualityResult | null;
    }
  | { id: number; kind: "restored" }
  | { id: number; kind: "progress"; message: string }
  | { id: number; kind: "error"; message: string };
const textNumber = (n: number | null) =>
  n === null ? "—" : n.toLocaleString("ru", { maximumFractionDigits: 5 });
const cleanFilename = (value: string) =>
  value.replace(/[^\p{L}\p{N}._-]/gu, "_").slice(0, 70) || "данные";

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const element = document.createElement("a");
  element.href = url;
  element.download = name;
  element.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function StudioDataSurface({
  composerSources,
  initialData = false,
  onCompose,
  projectId,
  onProjectCreated,
  onProjectAvailable,
  recoveryOwner = null
}: {
  initialData?: boolean;
  composerSources?: ComposerSources;
  onCompose: (prompt: string, files?: ChatAttachment[]) => void;
  projectId: string | null;
  recoveryOwner?: string | null;
  onProjectCreated?: (id: string) => void;
  onProjectAvailable?: () => void;
}) {
  const [tab, setTab] = useState<"data" | "documents">(initialData ? "data" : "documents");
  return (
    <div className={styles.surface}>
      <nav aria-label="Раздел файлов Studio" className={styles.tabs}>
        <button
          type="button"
          aria-current={tab === "data" ? "page" : undefined}
          onClick={() => setTab("data")}
        >
          Таблицы и диаграммы
        </button>
        <button
          type="button"
          aria-current={tab === "documents" ? "page" : undefined}
          onClick={() => setTab("documents")}
        >
          Документы и текст
        </button>
      </nav>
      <div hidden={tab !== "data"}>
        <DataWorkbench
          {...(composerSources ? { composerSources } : {})}
          onCompose={onCompose}
          projectId={projectId}
          recoveryOwner={recoveryOwner}
          {...(onProjectAvailable ? { onProjectAvailable } : {})}
        />
      </div>
      <div hidden={tab !== "documents"}>
        <StudioFiles
          {...(composerSources ? { composerSources } : {})}
          onCompose={onCompose}
          projectId={projectId}
          {...(onProjectCreated ? { onProjectCreated } : {})}
        />
      </div>
    </div>
  );
}

export function DataWorkbench({
  composerSources,
  onCompose,
  projectId = null,
  onProjectAvailable,
  recoveryOwner = null
}: {
  onCompose: (prompt: string, files?: ChatAttachment[]) => void;
  projectId?: string | null;
  composerSources?: ComposerSources;
  recoveryOwner?: string | null;
  onProjectAvailable?: () => void;
}) {
  const workerRef = useRef<Worker | null>(null);
  const generation = useRef(0);
  const nextId = useRef(0);
  const queryId = useRef(0);
  const exportRef = useRef<AbortController | null>(null);
  const [clipboardText, setClipboardText] = useState("");
  const [table, setTable] = useState<CsvTable | null>(null);
  const [settings, setSettings] = useState<DataSettings | null>(null);
  const [name, setName] = useState("");
  const [book, setBook] = useState<DataWorkbook | null>(null);
  const currentBook =
    book && table && settings ? replaceWorkbookSheet(book, table, settings) : null;
  const [result, setResult] = useState<DataResult | null>(null);
  const [advanced, setAdvanced] = useState<AdvancedChartResult | null>(null);
  const [pivot, setPivot] = useState<PivotResult | null>(null);
  const [qualityEnabled, setQualityEnabled] = useState(false);
  const [quality, setQuality] = useState<QualityResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [question, setQuestion] = useState(
    "Сделай выводы по приложенной выборке данных. Укажи ограничения покрытия."
  );
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState(false);
  const [cellEdit, setCellEdit] = useState<DataCellEdit | null>(null);
  const [formulaEnabled, setFormulaEnabled] = useState(false);
  const [formulaValues, setFormulaValues] = useState<FormulaValue[]>([]);
  const cellStyles = useMemo(
    () => (settings ? styleMap(settings) : new Map<string, CellStyle>()),
    [settings]
  );
  const calculated = useMemo(
    () =>
      table
        ? materializeFormulaValues(
            table,
            formulaValues.filter(
              (cell) => cell.row < table.rows.length && cell.column < table.headers.length
            )
          )
        : null,
    [table, formulaValues]
  );
  const formulaMap = useMemo(
    () => new Map(formulaValues.map((cell) => [formulaKey(cell.row, cell.column), cell.value])),
    [formulaValues]
  );
  const [undoEdits, setUndoEdits] = useState<TableHistoryEntry[]>([]);
  const [redoEdits, setRedoEdits] = useState<TableHistoryEntry[]>([]);
  const [serverBusy, setServerBusy] = useState(false);
  const [sourceEpoch, setSourceEpoch] = useState(0);
  const [xlsxSheets, setXlsxSheets] = useState<XlsxSheet[] | null>(null);
  const [xlsxSheet, setXlsxSheet] = useState(-1);
  const [xlsxHeader, setXlsxHeader] = useState(1);

  function stopAll() {
    generation.current++;
    workerRef.current?.terminate();
    workerRef.current = null;
    exportRef.current?.abort();
    exportRef.current = null;
  }
  useEffect(
    () => () => {
      workerRef.current?.terminate();
      exportRef.current?.abort();
    },
    []
  );

  function makeWorker() {
    const worker = new Worker(new URL("./studio-data-worker.ts", import.meta.url), {
      type: "module"
    });
    const generationId = ++generation.current;
    workerRef.current = worker;
    worker.onmessage = (message: MessageEvent<Response>) => {
      if (generation.current !== generationId) return;
      const response = message.data;
      if (response.kind === "progress" && response.id === nextId.current) {
        setProgress(response.message);
        return;
      }
      if (response.kind === "error") {
        if (response.id !== queryId.current && response.id !== nextId.current) return;
        setBusy(false);
        setError(response.message);
        setProgress("");
        return;
      }
      if (response.kind === "xlsx-index") {
        if (response.id !== nextId.current) return;
        setXlsxSheets(response.sheets);
        setXlsxSheet(response.sheets.length === 1 ? 0 : -1);
        setBusy(false);
        setProgress("");
        return;
      }
      if (response.kind === "loaded") {
        setXlsxSheets(null);
        if (response.warnings?.length) setNotice(response.warnings.join(" "));
        setBook(response.book ?? null);
        setName(response.name);
        setTable(response.table);
        setSettings(response.settings);
        setFormulaValues([]);
        setResult(null);
        setBusy(false);
        setProgress("");
        setPage(0);
      } else if (response.kind === "result" && response.id === queryId.current) {
        setFormulaValues(response.formulas);
        setAdvanced(response.advanced);
        setPivot(response.pivot);
        setQuality(response.quality);
        setResult(response.result);
        setBusy(false);
        setProgress("");
        setPage(0);
      }
    };
    worker.onerror = () => {
      if (generation.current !== generationId) return;
      setBusy(false);
      setProgress("");
      setError("Рабочий поток остановлен из-за ошибки. Попробуйте повторить.");
      worker.terminate();
      workerRef.current = null;
    };
    return worker;
  }

  async function loadFile(file: File, fromProject = false) {
    if (
      book &&
      !fromProject &&
      !window.confirm("Закрыть текущую книгу? Сначала сохраните её JSON, если правки нужны.")
    )
      return;
    if (!fromProject) setSourceEpoch((value) => value + 1);
    setBook(null);
    stopAll();
    setBusy(false);
    setExporting(false);
    setProgress("");
    setError("");
    setNotice("");
    setTable(null);
    setSettings(null);
    setResult(null);
    setXlsxSheets(null);
    setXlsxSheet(-1);
    setXlsxHeader(1);
    setCellEdit(null);
    setUndoEdits([]);
    setRedoEdits([]);
    const workspace = file.name.toLowerCase().endsWith(".json");
    const xlsx = /\.xlsx$/i.test(file.name);
    if (!(workspace || xlsx || /\.(csv|tsv)$/i.test(file.name))) {
      setError("Поддерживаются CSV, TSV, XLSX и workspace JSON.");
      return;
    }
    const maxBytes = workspace
      ? DATA_LIMITS.workspaceBytes
      : xlsx
        ? 24_000_000
        : DATA_LIMITS.csvBytes;
    if (file.size > maxBytes) {
      setError(`Файл превышает лимит ${Math.floor(maxBytes / 1_000_000)} МБ.`);
      return;
    }
    let loadGeneration = generation.current;
    setBusy(true);
    setProgress("Читаю файл и проверяю границы…");
    try {
      const buffer = await file.arrayBuffer();
      if (generation.current !== loadGeneration) return;
      const worker = makeWorker(),
        id = ++nextId.current;
      loadGeneration = generation.current;
      worker.postMessage(
        workspace
          ? { id, kind: "workspace", buffer }
          : xlsx
            ? { id, kind: "xlsx", buffer, name: file.name }
            : { id, kind: "csv", buffer, name: file.name },
        [buffer]
      );
    } catch (reason) {
      if (generation.current === loadGeneration) {
        setBusy(false);
        setProgress("");
        setError(reason instanceof Error ? reason.message : "Ошибка чтения файла.");
      }
    }
  }

  function openXlsxSheet() {
    if (
      !xlsxSheets ||
      xlsxSheet < 0 ||
      xlsxSheet >= xlsxSheets.length ||
      !Number.isInteger(xlsxHeader) ||
      xlsxHeader < 1 ||
      xlsxHeader > 80_000
    ) {
      setError("Выберите лист и строку заголовков от 1 до 80000.");
      return;
    }
    if (!workerRef.current || busy) return;
    setError("");
    setBusy(true);
    setProgress("Импортирую выбранный лист…");
    workerRef.current.postMessage({
      id: ++nextId.current,
      kind: "xlsx-sheet",
      sheetIndex: xlsxSheet,
      headerRow: xlsxHeader
    });
  }

  useEffect(() => {
    if (!table || !settings) return;
    setResult(null);
    setError("");
    setBusy(true);
    setProgress("Обновляю таблицу и статистику…");
    try {
      let worker = workerRef.current;
      if (!worker) {
        worker = makeWorker();
        worker.postMessage({ id: ++nextId.current, kind: "restore", table, name });
      }
      const id = ++nextId.current;
      queryId.current = id;
      worker.postMessage({
        id,
        kind: "query",
        settings,
        quality: qualityEnabled,
        ...(currentBook ? { book: currentBook } : {})
      });
    } catch {
      stopAll();
      setBusy(false);
      setProgress("");
      setError(
        "Не удалось пересчитать таблицу. Данные сохранены в текущем окне; повторите пересчёт."
      );
    }
    // Settings are immutable; queries supersede stale results by id.
  }, [table, settings, book, qualityEnabled]);

  function activateWorkbook(next: DataWorkbook) {
    serializeDataWorkbook(next);
    const sheet = next.sheets.find((item) => item.id === next.active_sheet)!;
    stopAll();
    setBook(next);
    setName(next.name);
    setFormulaValues([]);
    setResult(null);
    setTable(sheet.table);
    setSettings(sheet.settings);
    setBusy(true);
    setCellEdit(null);
    setUndoEdits([]);
    setRedoEdits([]);
    setPage(0);
  }
  function workbookAction(
    action:
      "start" | "add" | "select" | "rename" | "delete" | "save" | "xlsx-values" | "xlsx-formulas",
    value?: string
  ) {
    if (!table || !settings || busy || exporting || serverBusy || cellEdit) return;
    try {
      if (action === "start") {
        if (book) return;
        setSourceEpoch((epoch) => epoch + 1);
        activateWorkbook({
          schema: "kosmora.studio.workbook",
          version: 1,
          name: name || "Книга",
          active_sheet: "sheet-1",
          sheets: [{ id: "sheet-1", name: "Лист 1", table, settings }]
        });
        return;
      }
      if (!currentBook) return;
      if (action === "xlsx-values" || action === "xlsx-formulas") {
        void saveBookXlsx(action === "xlsx-formulas" ? "formulas" : "values");
        return;
      }
      if (action === "save") {
        const json = serializeDataWorkbook(currentBook);
        download(
          new Blob([json], { type: "application/json;charset=utf-8" }),
          cleanFilename(currentBook.name) + ".workbook.json"
        );
        setNotice("Вся книга сохранена локально, включая формулы и настройки листов.");
        return;
      }
      if (action === "add") {
        const sheet = createTableState(10, 5, "blank");
        activateWorkbook(
          changeWorkbookSheet(currentBook, {
            kind: "add",
            sheet: { id: crypto.randomUUID(), name: value ?? "", ...sheet }
          })
        );
      } else if (action === "select") {
        if (value !== currentBook.active_sheet)
          activateWorkbook(changeWorkbookSheet(currentBook, { kind: "select", id: value ?? "" }));
      } else if (action === "rename") {
        activateWorkbook(
          changeWorkbookSheet(currentBook, {
            kind: "rename",
            id: currentBook.active_sheet,
            name: value ?? ""
          })
        );
      } else if (action === "delete") {
        if (window.confirm("Удалить активный лист и его данные?"))
          activateWorkbook(
            changeWorkbookSheet(currentBook, { kind: "delete", id: currentBook.active_sheet })
          );
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Ошибка книги.");
    }
  }
  function openXlsxBook() {
    if (
      !xlsxSheets ||
      !workerRef.current ||
      busy ||
      !Number.isInteger(xlsxHeader) ||
      xlsxHeader < 1 ||
      xlsxHeader > 80000
    )
      return;
    setError("");
    setBusy(true);
    setProgress("Импортирую все видимые листы…");
    workerRef.current.postMessage({
      id: ++nextId.current,
      kind: "xlsx-book",
      headerRow: xlsxHeader
    });
  }

  function applyState(next: TableState) {
    if (book) serializeDataWorkbook(replaceWorkbookSheet(book, next.table, next.settings));
    setFormulaValues([]);
    stopAll();
    setResult(null);
    setBusy(true);
    setTable(next.table);
    setSettings(next.settings);
    setCellEdit(null);
    setNotice("Таблица изменена. Сохраните её в проекте или выгрузите workspace JSON.");
  }
  function createTable(
    title: string,
    rows: number,
    columns: number,
    preset: "blank" | "budget" | "tasks"
  ) {
    if (busy || exporting || serverBusy) return;
    try {
      const next = createTableState(rows, columns, preset);
      if (
        (table || xlsxSheets) &&
        !window.confirm(
          "Открыть новую таблицу? Несохранённые изменения текущей таблицы будут потеряны."
        )
      )
        return;
      setSourceEpoch((value) => value + 1);
      setBook(null);
      setName(title);
      setXlsxSheets(null);
      setXlsxSheet(-1);
      setUndoEdits([]);
      setRedoEdits([]);
      setEditing(true);
      stopAll();
      setFormulaValues([]);
      setResult(null);
      setBusy(true);
      setTable(next.table);
      setSettings(next.settings);
      setCellEdit(null);
      setNotice("Новая таблица создана.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось создать таблицу.");
    }
  }
  function commitStructure(operation: TableStructureOperation) {
    if (!table || !settings || busy || exporting || serverBusy || cellEdit) return;
    try {
      if (
        currentBook &&
        workbookHasFormulas(currentBook) &&
        ["insert_row", "delete_row", "insert_column", "delete_column"].includes(operation.kind)
      )
        throw Error("Отключите формулы во всех листах перед изменением координат.");
      const before = { table, settings },
        after = applyTableStructure(before, operation);
      if (after === before) return;
      applyState(after);
      setUndoEdits((items) => pushTableHistory(items, makeStructureHistory(before, after)));
      setRedoEdits([]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось изменить структуру.");
    }
  }
  function commitCell(edit: DataCellEdit) {
    if (!table || !settings || busy || exporting || serverBusy) return;
    try {
      const before = { table, settings };
      const next = applyFormulaEdit(before, edit, formulaEnabled);
      if (next === before) {
        setCellEdit(null);
        return;
      }
      applyState(next);
      setUndoEdits((items) =>
        pushTableHistory(
          items,
          next.settings === settings ? makeCellHistory(edit) : makeStructureHistory(before, next)
        )
      );
      setRedoEdits([]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось изменить ячейку.");
    }
  }
  function moveHistory(undo: boolean) {
    if (!table || !settings || busy || exporting || serverBusy || cellEdit) return;
    const entries = undo ? undoEdits : redoEdits;
    const entry = entries[entries.length - 1];
    if (!entry) return;
    try {
      applyState(applyTableHistory({ table, settings }, entry, undo));
      if (undo) {
        setUndoEdits((items) => items.slice(0, -1));
        setRedoEdits((items) => pushTableHistory(items, entry));
      } else {
        setRedoEdits((items) => items.slice(0, -1));
        setUndoEdits((items) => pushTableHistory(items, entry));
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "История недоступна.");
    }
  }

  function update(next: (current: DataSettings) => DataSettings) {
    // Fence old query responses and abort an export of a now-stale selection.
    queryId.current = ++nextId.current;
    exportRef.current?.abort();
    exportRef.current = null;
    setExporting(false);
    setProgress("");
    setResult(null);
    setBusy(true);
    setSettings((current) => (current ? next(current) : current));
  }
  function typeColumn(column: number, value: DataType) {
    update((s) => ({
      ...s,
      types: s.types.map((t, i) => (i === column ? value : t)),
      filters: s.filters.filter(
        (f) =>
          !(f.column === column && ["greater", "less"].includes(f.operator) && value !== "number")
      )
    }));
  }
  function setFilter(index: number, patch: Partial<DataFilter>) {
    update((s) => ({
      ...s,
      filters: s.filters.map((f, i) => (i === index ? { ...f, ...patch } : f))
    }));
  }
  function cancel() {
    stopAll();
    setXlsxSheets(null);
    setXlsxSheet(-1);
    setBusy(false);
    setExporting(false);
    setProgress("");
    setResult(null);
    setError("Операция отменена. Измените настройки, чтобы пересчитать результат.");
  }

  async function exportFile(kind: "csv" | "json" | "xlsx") {
    if (!table || !settings || !result || exporting || busy) return;
    const controller = new AbortController();
    exportRef.current = controller;
    setExporting(true);
    setError("");
    setProgress("Формирую полный файл…");
    try {
      const exportRows =
        kind === "xlsx"
          ? (await import("./studio-data-xlsx")).exportDataXlsx
          : (
              table: CsvTable,
              indexes: readonly number[],
              settings: DataSettings,
              signal: AbortSignal,
              progress: (rows: number) => void
            ) => exportData(table, indexes, settings, kind, signal, progress);
      const blob = await exportRows(
        calculated ?? table,
        result.indexes,
        settings,
        controller.signal,
        (value) => {
          if (!controller.signal.aborted)
            setProgress(`Выгружено ${value} из ${result.indexes.length} строк`);
        }
      );
      controller.signal.throwIfAborted();
      download(blob, `${cleanFilename(name)}-filtered.${kind}`);
      setNotice(`Экспортировано ${result.indexes.length} полных строк (${blob.size} байт).`);
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(reason instanceof Error ? reason.message : "Ошибка экспорта.");
    } finally {
      if (exportRef.current === controller) {
        exportRef.current = null;
        setExporting(false);
        setProgress("");
      }
    }
  }
  async function saveBookXlsx(mode: "values" | "formulas") {
    if (!currentBook || busy || exporting || serverBusy || cellEdit) return;
    if (
      mode === "formulas" &&
      !window.confirm(
        "Экспортировать активные формулы Excel? Excel может иначе вычислять числовой текст, округление и приоритет операций. Сохраните также JSON."
      )
    )
      return;
    const controller = new AbortController();
    exportRef.current = controller;
    setExporting(true);
    setError("");
    setProgress("Экспортирую всю книгу XLSX…");
    try {
      const blob = await (
        await import("./studio-data-xlsx")
      ).exportWorkbookXlsx(currentBook, mode, controller.signal, (n) => {
        if (!controller.signal.aborted) setProgress("Строк экспортировано: " + n);
      });
      controller.signal.throwIfAborted();
      download(blob, cleanFilename(currentBook.name) + ".xlsx");
      setNotice("Вся книга XLSX сохранена. JSON остаётся форматом без потерь.");
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : "Ошибка XLSX.");
    } finally {
      if (exportRef.current === controller) {
        exportRef.current = null;
        setExporting(false);
        setProgress("");
      }
    }
  }
  async function saveWorkspace() {
    if (currentBook) {
      workbookAction("save");
      return;
    }
    if (!table || !settings || busy || exporting) return;
    const controller = new AbortController();
    exportRef.current = controller;
    setExporting(true);
    setError("");
    setProgress("Сохраняю workspace без усечения…");
    try {
      const blob = await exportWorkspace(name, table, settings, controller.signal, (value) => {
        if (!controller.signal.aborted)
          setProgress(`Сохранено ${value} из ${table.rows.length} строк`);
      });
      controller.signal.throwIfAborted();
      download(blob, `${cleanFilename(name)}.workspace.json`);
      setNotice("Workspace сохранён локально по вашему действию.");
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(reason instanceof Error ? reason.message : "Не удалось сохранить workspace.");
    } finally {
      if (exportRef.current === controller) {
        exportRef.current = null;
        setExporting(false);
        setProgress("");
      }
    }
  }
  function attach() {
    if (!table || !settings || !result || !question.trim() || busy) return;
    try {
      const attach = attachmentData(calculated ?? table, result.indexes, settings.columns);
      if (result.indexes.length && attach.includedRows === 0)
        throw new Error(
          "Ни одна полная строка не помещается во вложение. Выберите меньше столбцов."
        );
      onCompose(
        `Проанализируй приложенную выборку «${name}». Вложено ${attach.includedRows} из ${result.indexes.length} строк после фильтров, ` +
          `${settings.columns.length} столбцов, всего в файле ${table.rows.length} строк. ` +
          `includedRows=${attach.includedRows}; truncated=${attach.truncated}. ` +
          `Не выдавай ограниченную выборку за полные данные.\n\n${question.trim()}`,
        [{ name: "data-selection.csv", content: attach.content }]
      );
      setNotice(`Подготовлено ${attach.includedRows} из ${result.indexes.length} строк для чата.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось создать вложение.");
    }
  }
  const columns = table?.headers ?? [];
  const numericColumns =
    settings?.types.map((type, i) => (type === "number" ? i : -1)).filter((x) => x >= 0) ?? [];
  const preview = result?.indexes.slice(page * 100, (page + 1) * 100) ?? [];
  const chartReady =
    !!settings &&
    numericColumns.includes(settings.chart.x) &&
    numericColumns.includes(settings.chart.y) &&
    settings.columns.includes(settings.chart.x) &&
    settings.columns.includes(settings.chart.y);
  const chartText =
    result && settings && chartReady
      ? dataSvg(
          result.plot.points,
          `Kosmora · ${settings.chart.kind}`,
          columns[settings.chart.x]!,
          columns[settings.chart.y]!,
          settings.chart.kind
        )
      : null;
  return (
    <section className={styles.root} aria-label="Data Workbench">
      {!table && !book && !xlsxSheets && (
        <div className="grid-launch">
          <div>
            <h2>Открыть данные</h2>
            {composerSources && (
              <ComposerSourcePicker
                target="tables"
                sources={composerSources}
                disabled={busy || serverBusy || exporting}
                onPick={(item) => {
                  if (!("content" in item)) return;
                  const name = /\.(csv|tsv)$/i.test(item.name)
                    ? item.name
                    : item.content.includes("\t")
                      ? "Чат.tsv"
                      : "Чат.csv";
                  void loadFile(new File([item.content], name, { type: "text/plain" }));
                }}
              />
            )}

            <p>CSV, TSV, Excel или сохранённый проект</p>
            <button
              type="button"
              disabled={serverBusy || busy}
              onClick={() => document.getElementById("data-file")?.click()}
            >
              Выбрать файл
            </button>
            <textarea
              maxLength={1000000}
              aria-label="Строки таблицы"
              placeholder="Или вставьте строки из Excel вместе с заголовками…"
              value={clipboardText}
              onChange={(e) => setClipboardText(e.target.value)}
            />
            <button
              type="button"
              disabled={!clipboardText.trim() || busy || serverBusy}
              onClick={() =>
                void loadFile(
                  new File(
                    [clipboardText],
                    clipboardText.includes("\t") ? "Буфер.tsv" : "Буфер.csv",
                    { type: "text/plain" }
                  )
                )
              }
            >
              Открыть из буфера
            </button>
          </div>
          <SampleSheet busy={serverBusy || busy} load={(file) => void loadFile(file)} />
        </div>
      )}
      <details className="sheet-library" open={!!table || undefined}>
        <summary>Сохранение и версии</summary>
        <ProjectTables
          projectId={projectId}
          hasTable={!!table && !!settings}
          blocked={busy || exporting}
          sourceEpoch={sourceEpoch}
          onBusy={setServerBusy}
          {...(onProjectAvailable ? { onProjectAvailable } : {})}
          snapshot={async () => {
            if (!table || !settings) throw new Error("Сначала откройте таблицу.");
            if (currentBook) return serializeDataWorkbook(currentBook);
            return (
              await exportWorkspace(name, table, settings, new AbortController().signal)
            ).text();
          }}
          report={() => {
            if (!table || !settings || !result) throw new Error("Сначала дождитесь пересчёта.");
            return dataReport(name, calculated ?? table, settings, result);
          }}
          onLoad={(content) =>
            void loadFile(
              new File([content], "project.workspace.json", { type: "application/json" }),
              true
            )
          }
        />
      </details>
      <fieldset className={styles.workingBody} disabled={serverBusy}>
        <TableRecoveryPanel
          owner={recoveryOwner}
          projectId={projectId}
          name={name}
          state={table && settings ? { table, settings } : null}
          book={currentBook}
          disabled={busy || exporting || serverBusy || !!cellEdit}
          onRestore={(content) => {
            if (
              (table || xlsxSheets) &&
              !window.confirm("Восстановить снимок вместо текущих несохранённых данных?")
            )
              return false;
            try {
              const recovered = parseRecoveryContent(content);
              if (recovered.schema === "kosmora.studio.workbook") {
                activateWorkbook(recovered);
              } else {
                stopAll();
                setBook(null);
                setName(recovered.name);
                setTable(recovered.table);
                setSettings(recovered.settings);
                setFormulaValues([]);
                setResult(null);
                setBusy(true);
                setCellEdit(null);
                setUndoEdits([]);
                setRedoEdits([]);
                setPage(0);
              }
              setSourceEpoch((epoch) => epoch + 1);
              setXlsxSheets(null);
              setXlsxSheet(-1);
              setEditing(true);
              setNotice("Локальный снимок восстановлен. Проверьте и сохраните данные явно.");
              return true;
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : "Ошибка восстановления.");
              return false;
            }
          }}
        />
        <TableGenerationPanel
          projectId={projectId}
          disabled={busy || exporting || serverBusy || !!cellEdit}
          onApply={(next) => {
            if (
              (table || xlsxSheets) &&
              !window.confirm(
                "Открыть новую книгу? Несохранённые изменения текущей таблицы будут потеряны."
              )
            )
              return;
            try {
              activateWorkbook(next);
              setSourceEpoch((epoch) => epoch + 1);
              setXlsxSheets(null);
              setXlsxSheet(-1);
              setEditing(true);
              setNotice("Черновик ИИ открыт. Проверьте значения и сохраните книгу явно.");
            } catch (reason) {
              setError(reason instanceof Error ? reason.message : "Ошибка черновика.");
            }
          }}
        />
        <TableCreatePanel disabled={busy || exporting || serverBusy} onCreate={createTable} />
        {table && settings && (
          <WorkbookPanel
            book={currentBook}
            disabled={busy || exporting || serverBusy || !!cellEdit}
            onAction={workbookAction}
          />
        )}
        {book && (
          <small>
            Книга сохраняется целиком в workbook JSON. Версии всей книги можно сохранять в проекте
            до 2 МиБ. История отмены относится к текущему листу. CSV/XLSX и отчёты ниже относятся
            только к активному листу.
          </small>
        )}
        <div className={styles.box}>
          <label className={styles.fileLabel} htmlFor="data-file">
            Открыть таблицу или сохранённый проект
          </label>
          <input
            id="data-file"
            type="file"
            accept=".csv,.tsv,.xlsx,.json,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/json"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void loadFile(file);
              e.target.value = "";
            }}
          />
          <small>
            CSV/TSV до 8 МБ; XLSX до 24 МБ, без вычисления формул (только сохранённые результаты).
            До 80 000 строк, 100 столбцов, 1 млн ячеек; workspace — до 16 МБ, выгрузка — до 32 МБ.
          </small>
          {xlsxSheets && (
            <div className={styles.box} role="group" aria-label="Параметры импорта XLSX">
              <label>
                Лист XLSX {xlsxSheets.length > 1 ? "(выберите явно)" : ""}
                <select
                  aria-label="Лист XLSX"
                  value={xlsxSheet}
                  onChange={(e) => setXlsxSheet(Number(e.target.value))}
                >
                  <option value={-1}>Выберите лист</option>
                  {xlsxSheets.map((sheet, i) => (
                    <option key={i} value={i}>
                      {sheet.name}
                      {sheet.hidden ? " (скрыт)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Строка заголовков
                <input
                  aria-label="Строка заголовков XLSX"
                  type="number"
                  min={1}
                  max={80_000}
                  value={xlsxHeader}
                  onChange={(e) => setXlsxHeader(Number(e.target.value))}
                />
              </label>
              <button type="button" disabled={busy || xlsxSheet < 0} onClick={openXlsxSheet}>
                Импортировать выбранный лист
              </button>
              <button
                type="button"
                disabled={
                  busy || xlsxSheets.filter((sheet) => !sheet.hidden).length > WORKBOOK_SHEETS
                }
                onClick={openXlsxBook}
              >
                Импортировать все видимые листы в книгу
              </button>
              <small>
                Поддерживаемое прямое оформление и однозначно числовые столбцы импортируются.
                Формулы Excel не активируются; используются сохранённые значения. Даты и сложные
                форматы требуют проверки.
              </small>
            </div>
          )}
          {(busy || exporting || xlsxSheets) && (
            <button type="button" onClick={cancel}>
              Отменить обработку
            </button>
          )}
          {table && settings && !busy && !exporting && (
            <button type="button" onClick={() => update((s) => ({ ...s }))}>
              Пересчитать
            </button>
          )}

          {progress && (
            <p role="status">
              {busy || exporting ? <ShiningText>{progress}</ShiningText> : progress}
            </p>
          )}
          {error && <SystemMessage>{error}</SystemMessage>}
          {notice && <SystemMessage kind="success">{notice}</SystemMessage>}
        </div>
        {table && settings && (
          <>
            <div className={styles.summary}>
              <strong>
                {name}
                {currentBook
                  ? " / " +
                    currentBook.sheets.find((sheet) => sheet.id === currentBook.active_sheet)?.name
                  : ""}
              </strong>{" "}
              · {table.rows.length.toLocaleString("ru")} строк · {columns.length} колонок · после
              фильтра: {result ? result.indexes.length.toLocaleString("ru") : "пересчёт"}
            </div>
            <TableStructurePanel
              table={table}
              disabled={busy || exporting || serverBusy || !!cellEdit}
              onChange={commitStructure}
            />
            <div className={styles.box}>
              <h3>Столбцы и явные типы</h3>
              <p className={styles.muted}>
                По умолчанию все значения — текст. Идентификаторы остаются исходными строками; числа
                распознаются только после выбора типа.
              </p>
              <div className={styles.columns}>
                {columns.map((label, i) => (
                  <div key={i} className={styles.column}>
                    <label>
                      <input
                        type="checkbox"
                        checked={settings.columns.includes(i)}
                        onChange={(e) =>
                          update((s) => ({
                            ...s,
                            columns: e.target.checked
                              ? [...s.columns, i].sort((a, b) => a - b)
                              : s.columns.length > 1
                                ? s.columns.filter((x) => x !== i)
                                : s.columns
                          }))
                        }
                      />{" "}
                      {i + 1}. {label}
                    </label>
                    <select
                      aria-label={`Тип столбца ${i + 1} ${label}`}
                      value={settings.types[i]}
                      onChange={(e) => typeColumn(i, e.target.value as DataType)}
                    >
                      <option value="text">Текст</option>
                      <option value="number">Число</option>
                    </select>
                  </div>
                ))}
              </div>
            </div>
            <div className={styles.box}>
              <h3>Фильтры и сортировка</h3>
              <div className={styles.filters}>
                {settings.filters.map((f, i) => (
                  <div className={styles.filter} key={i}>
                    <select
                      aria-label={`Столбец фильтра ${i + 1}`}
                      value={f.column}
                      onChange={(e) =>
                        setFilter(i, { column: Number(e.target.value), operator: "contains" })
                      }
                    >
                      {columns.map((label, j) => (
                        <option key={j} value={j}>
                          {j + 1}. {label}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label={`Условие фильтра ${i + 1}`}
                      value={f.operator}
                      onChange={(e) => setFilter(i, { operator: e.target.value as DataOperator })}
                    >
                      <option value="contains">Содержит</option>
                      <option value="equals">Равно</option>
                      {settings.types[f.column] === "number" && (
                        <>
                          <option value="greater">≥ число</option>
                          <option value="less">≤ число</option>
                        </>
                      )}
                      <option value="empty">Пусто</option>
                      <option value="nonempty">Не пусто</option>
                    </select>
                    {!["empty", "nonempty"].includes(f.operator) && (
                      <input
                        aria-label={`Значение фильтра ${i + 1}`}
                        value={f.value}
                        maxLength={200}
                        onChange={(e) => setFilter(i, { value: e.target.value })}
                      />
                    )}
                    <button
                      type="button"
                      aria-label={`Удалить фильтр ${i + 1}`}
                      onClick={() =>
                        update((s) => ({ ...s, filters: s.filters.filter((_, j) => j !== i) }))
                      }
                    >
                      Убрать
                    </button>
                  </div>
                ))}
              </div>
              <button
                type="button"
                disabled={settings.filters.length >= 8}
                onClick={() =>
                  update((s) => ({
                    ...s,
                    filters: [...s.filters, { column: 0, operator: "contains", value: "" }]
                  }))
                }
              >
                Добавить фильтр
              </button>
              <div className={styles.controls}>
                <label>
                  Сортировать по{" "}
                  <select
                    value={settings.sort?.column ?? ""}
                    onChange={(e) =>
                      update((s) => ({
                        ...s,
                        sort:
                          e.target.value === ""
                            ? null
                            : {
                                column: Number(e.target.value),
                                direction: s.sort?.direction ?? "asc"
                              }
                      }))
                    }
                  >
                    <option value="">По порядку файла</option>
                    {columns.map((c, i) => (
                      <option key={i} value={i}>
                        {i + 1}. {c}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Направление{" "}
                  <select
                    disabled={!settings.sort}
                    value={settings.sort?.direction ?? "asc"}
                    onChange={(e) =>
                      update((s) => ({
                        ...s,
                        sort: s.sort
                          ? { ...s.sort, direction: e.target.value as "asc" | "desc" }
                          : null
                      }))
                    }
                  >
                    <option value="asc">По возрастанию</option>
                    <option value="desc">По убыванию</option>
                  </select>
                </label>
              </div>
            </div>
            <div className={styles.box}>
              <h3>Статистика и группировка</h3>
              <div className={styles.controls}>
                <label>
                  Числовая колонка{" "}
                  <select
                    value={settings.measure}
                    onChange={(e) => update((s) => ({ ...s, measure: Number(e.target.value) }))}
                  >
                    {columns.map((c, i) => (
                      <option key={i} value={i}>
                        {i + 1}. {c}
                        {settings.types[i] === "number" ? " (число)" : " (текст)"}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Группировать по{" "}
                  <select
                    value={settings.group ?? ""}
                    onChange={(e) =>
                      update((s) => ({
                        ...s,
                        group: e.target.value === "" ? null : Number(e.target.value)
                      }))
                    }
                  >
                    <option value="">Без группировки</option>
                    {columns.map((c, i) => (
                      <option key={i} value={i}>
                        {i + 1}. {c}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {settings.types[settings.measure] !== "number" ? (
                <p role="status">
                  Для числовой статистики укажите тип «Число» у выбранной колонки.
                </p>
              ) : (
                result && (
                  <>
                    <dl className={styles.metrics}>
                      {(
                        [
                          "scanned",
                          "count",
                          "missing",
                          "invalid",
                          "sum",
                          "min",
                          "max",
                          "mean"
                        ] as const
                      ).map((key) => (
                        <div key={key}>
                          <dt>
                            {
                              {
                                scanned: "Проверено",
                                count: "Чисел",
                                missing: "Пропуски",
                                invalid: "Некорректные",
                                sum: "Сумма",
                                min: "Минимум",
                                max: "Максимум",
                                mean: "Среднее"
                              }[key]
                            }
                          </dt>
                          <dd>{textNumber(result.stats[key])}</dd>
                        </div>
                      ))}
                    </dl>
                    {settings.group !== null && (
                      <>
                        <p>
                          Групп: {result.groups.length} (максимум {DATA_LIMITS.groups}).
                        </p>
                        <div className={styles.tableWrap}>
                          <table>
                            <thead>
                              <tr>
                                <th>Группа</th>
                                <th>Чисел</th>
                                <th>Пустых</th>
                                <th>Ошибок</th>
                                <th>Сумма</th>
                                <th>Мин.</th>
                                <th>Макс.</th>
                                <th>Среднее</th>
                              </tr>
                            </thead>
                            <tbody>
                              {result.groups.slice(0, 40).map((g, i) => (
                                <tr key={i}>
                                  <td>{g.key || "(пусто)"}</td>
                                  {(
                                    [
                                      "count",
                                      "missing",
                                      "invalid",
                                      "sum",
                                      "min",
                                      "max",
                                      "mean"
                                    ] as const
                                  ).map((key) => (
                                    <td key={key}>{textNumber(g.stats[key])}</td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        <small>
                          Показаны до 40 групп; отчёт включает все {result.groups.length}.
                        </small>
                      </>
                    )}
                  </>
                )
              )}
            </div>
            <PivotPanel
              settings={settings}
              headers={columns}
              result={result ? pivot : null}
              disabled={busy || exporting || serverBusy || !!cellEdit}
              onChange={(next) =>
                update((s) => {
                  const { pivot: previous, ...rest } = s;
                  void previous;
                  return next ? { ...rest, pivot: next } : rest;
                })
              }
            />
            <div className={styles.box}>
              <h3>Диаграмма</h3>
              <AdvancedChartPanel
                settings={settings}
                headers={columns}
                result={result ? advanced : null}
                disabled={busy || exporting || serverBusy}
                onChange={(chart) =>
                  update((s) => {
                    const { advanced_chart: previous, ...rest } = s;
                    void previous;
                    return chart ? { ...rest, advanced_chart: chart } : rest;
                  })
                }
              />
              {!settings.advanced_chart && (
                <>
                  <div className={styles.controls}>
                    <label>
                      Вид{" "}
                      <select
                        value={settings.chart.kind}
                        onChange={(e) =>
                          update((s) => ({
                            ...s,
                            chart: { ...s.chart, kind: e.target.value as DataChart["kind"] }
                          }))
                        }
                      >
                        <option value="bar">Столбчатая</option>
                        <option value="line">Линейная</option>
                        <option value="scatter">Точечная (scatter)</option>
                      </select>
                    </label>
                    {(["x", "y"] as const).map((axis) => (
                      <label key={axis}>
                        Ось {axis.toUpperCase()}{" "}
                        <select
                          value={
                            settings.columns.includes(settings.chart[axis]) &&
                            numericColumns.includes(settings.chart[axis])
                              ? settings.chart[axis]
                              : ""
                          }
                          onChange={(e) => {
                            if (e.target.value !== "")
                              update((s) => ({
                                ...s,
                                chart: { ...s.chart, [axis]: Number(e.target.value) }
                              }));
                          }}
                        >
                          <option value="">Выберите числовую колонку</option>
                          {settings.columns
                            .filter((col) => numericColumns.includes(col))
                            .map((i) => (
                              <option key={i} value={i}>
                                {i + 1}. {columns[i]}
                              </option>
                            ))}
                        </select>
                      </label>
                    ))}
                  </div>
                  {!chartReady ? (
                    <p role="status">
                      Выберите две числовые колонки среди отмеченных и укажите оси X и Y.
                    </p>
                  ) : (
                    chartText && (
                      <>
                        <div
                          className={styles.chart}
                          role="img"
                          aria-label={`${settings.chart.kind}: ${columns[settings.chart.x]} по X, ${columns[settings.chart.y]} по Y`}
                          dangerouslySetInnerHTML={{
                            __html: chartText.replace(/^<\?xml[^>]*>\s*/u, "")
                          }}
                        />
                        <p>
                          Числовых пар: {result?.plot.valid}; пропусков: {result?.plot.missing};
                          ошибок: {result?.plot.invalid}; точек на графике:{" "}
                          {result?.plot.points.length}
                          {result?.plot.sampled
                            ? " (визуальная выборка, полный экспорт не ограничен)"
                            : ""}
                          . Линия упорядочена по X.
                        </p>
                        <button
                          type="button"
                          disabled={busy || exporting}
                          onClick={() =>
                            download(
                              new Blob([chartText], { type: "image/svg+xml" }),
                              `${cleanFilename(name)}-chart.svg`
                            )
                          }
                        >
                          Скачать SVG
                        </button>
                      </>
                    )
                  )}
                </>
              )}
            </div>
            <div className={styles.box}>
              <h3>Таблица</h3>
              <QualityPanel
                state={{ table, settings }}
                enabled={qualityEnabled}
                onEnable={setQualityEnabled}
                result={result ? quality : null}
                disabled={busy || exporting || serverBusy || !!cellEdit}
                hasFormulas={
                  currentBook ? workbookHasFormulas(currentBook) : !!settings.formula_cells?.length
                }
                onApply={(plan) => {
                  if (busy || exporting || serverBusy || cellEdit) return false;
                  try {
                    const before = { table, settings };
                    const after =
                      plan.kind === "duplicates"
                        ? removeQualityDuplicates(before, plan.duplicates, currentBook)
                        : applyQualityCleaning(before, plan.changes, plan.kind, currentBook);
                    applyState(after);
                    setUndoEdits((items) =>
                      pushTableHistory(items, makeStructureHistory(before, after))
                    );
                    setRedoEdits([]);
                    setNotice("Очистка применена одной операцией. Её можно отменить.");
                    return true;
                  } catch (cause) {
                    setError(cause instanceof Error ? cause.message : "Очистка отклонена.");
                    return false;
                  }
                }}
              />
              <TableAiEditPanel
                projectId={projectId}
                state={{ table, settings }}
                book={book}
                disabled={busy || exporting || serverBusy || !!cellEdit}
                onApply={(draft) => {
                  if (
                    draft.table !== table ||
                    draft.settings !== settings ||
                    draft.book !== book ||
                    busy ||
                    exporting ||
                    serverBusy ||
                    cellEdit
                  ) {
                    setError("Таблица изменилась.");
                    return false;
                  }
                  try {
                    const before = { table, settings };
                    const after = applyAiEdit(before, draft.input, draft.proposal, currentBook);
                    if (after === before) return true;
                    applyState(after);
                    setUndoEdits((items) =>
                      pushTableHistory(items, makeStructureHistory(before, after))
                    );
                    setRedoEdits([]);
                    setNotice("Правки ИИ применены одной операцией. Их можно отменить.");
                    return true;
                  } catch (cause) {
                    setError(cause instanceof Error ? cause.message : "Правки отклонены.");
                    return false;
                  }
                }}
              />
              <TableFormatPanel
                height={table.rows.length}
                width={table.headers.length}
                disabled={busy || exporting || serverBusy || !!cellEdit}
                onApply={(range, style) => commitStructure({ kind: "format", range, style })}
              />
              <small>
                Формулы: {settings.formula_cells?.length ?? 0} · ошибок:{" "}
                {formulaValues.filter((cell) => cell.value.startsWith("#")).length}. CSV/XLSX и
                отчёты содержат вычисленные значения; workspace JSON сохраняет формулы. При активных
                формулах изменение координат строк и столбцов заблокировано.
              </small>
              <div className={styles.controls}>
                <label>
                  <input
                    type="checkbox"
                    checked={editing}
                    onChange={(event) => {
                      setEditing(event.target.checked);
                      setCellEdit(null);
                    }}
                  />
                  Редактировать ячейки
                </label>
                <button
                  type="button"
                  disabled={busy || exporting || !undoEdits.length || !!cellEdit}
                  onClick={() => moveHistory(true)}
                >
                  Отменить правку
                </button>
                <button
                  type="button"
                  disabled={busy || exporting || !redoEdits.length || !!cellEdit}
                  onClick={() => moveHistory(false)}
                >
                  Повторить правку
                </button>
              </div>
              {cellEdit && (
                <div className={styles.cellEditor}>
                  <label htmlFor="data-cell-value">
                    Строка {cellEdit.row + 1}, столбец {cellEdit.column + 1}:{" "}
                    {columns[cellEdit.column]}
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={formulaEnabled}
                      onChange={(event) => setFormulaEnabled(event.target.checked)}
                    />
                    Вычислять как формулу
                  </label>
                  <small>
                    Адрес {spreadsheetAddress(cellEdit.row, cellEdit.column)}; строка 1 — заголовки,
                    данные начинаются с A2. Например =SUM(A2:A5), =A2*B2. Десятичная точка;
                    аргументы через запятую или точку с запятой.
                  </small>
                  <textarea
                    id="data-cell-value"
                    aria-label="Новое значение ячейки"
                    value={cellEdit.after}
                    onChange={(event) => setCellEdit({ ...cellEdit, after: event.target.value })}
                  />
                  <div className={styles.controls}>
                    <button
                      type="button"
                      disabled={busy || exporting}
                      onClick={() => commitCell(cellEdit)}
                    >
                      Применить ячейку
                    </button>
                    <button type="button" onClick={() => setCellEdit(null)}>
                      Отменить ввод
                    </button>
                  </div>
                </div>
              )}
              <p>
                {result
                  ? `Показано ${preview.length} из ${result.indexes.length} строк`
                  : "Идёт пересчёт…"}
                . Просмотр постраничный, выгрузка всегда полная.
              </p>
              <div className={styles.tableWrap}>
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Строка</th>
                      {settings.columns.map((col) => (
                        <th
                          key={col}
                          scope="col"
                          style={cellCss(cellStyles.get(styleKey(-1, col)))}
                        >
                          {col + 1}. {columns[col]}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {preview.map((idx) => (
                      <tr key={idx}>
                        <th scope="row">{idx + 1}</th>
                        {settings.columns.map((col) => (
                          <td key={col} style={cellCss(cellStyles.get(styleKey(idx, col)))}>
                            {editing ? (
                              <button
                                type="button"
                                className={styles.cellButton}
                                style={cellCss(cellStyles.get(styleKey(idx, col)))}
                                disabled={busy || exporting}
                                aria-label={`Изменить ячейку: строка ${idx + 1}, столбец ${col + 1}`}
                                onClick={() => {
                                  setFormulaEnabled(
                                    settings.formula_cells?.some(
                                      (cell) => cell.row === idx && cell.column === col
                                    ) ?? false
                                  );
                                  setCellEdit({
                                    row: idx,
                                    column: col,
                                    before: table.rows[idx]![col]!,
                                    after: table.rows[idx]![col]!
                                  });
                                }}
                              >
                                {formattedCell(
                                  formulaMap.get(formulaKey(idx, col)) ??
                                    (table.rows[idx]?.[col] || "—"),
                                  cellStyles.get(styleKey(idx, col)),
                                  settings.types[col] === "number"
                                )}
                              </button>
                            ) : (
                              formattedCell(
                                formulaMap.get(formulaKey(idx, col)) ??
                                  table.rows[idx]?.[col] ??
                                  "",
                                cellStyles.get(styleKey(idx, col)),
                                settings.types[col] === "number"
                              )
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className={styles.controls}>
                <button
                  type="button"
                  disabled={!page || busy}
                  onClick={() => setPage((p) => p - 1)}
                >
                  ← Назад
                </button>
                <span>
                  Страница {page + 1} из{" "}
                  {Math.max(1, Math.ceil((result?.indexes.length ?? 0) / 100))}
                </span>
                <button
                  type="button"
                  disabled={busy || (page + 1) * 100 >= (result?.indexes.length ?? 0)}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Далее →
                </button>
              </div>
            </div>
            <div className={styles.box}>
              <h3>Полный экспорт и сохранение</h3>
              <p>
                CSV/JSON/XLSX (не более 32 МБ) выгружают все строки фильтра и все выбранные столбцы,
                без ограничения страниц. Заголовки-дубликаты сохраняются в JSON через индексы. Excel
                сохраняет текстовые идентификаторы и длинные числа без округления.
              </p>
              <div className={styles.controls}>
                <button
                  type="button"
                  disabled={!result || busy || exporting}
                  onClick={() => void exportFile("csv")}
                >
                  Выгрузить CSV
                </button>
                <button
                  type="button"
                  disabled={!result || busy || exporting}
                  onClick={() => void exportFile("json")}
                >
                  Выгрузить JSON
                </button>
                <button
                  type="button"
                  disabled={!result || busy || exporting}
                  onClick={() => void exportFile("xlsx")}
                >
                  Выгрузить Excel
                </button>
                <button
                  type="button"
                  disabled={!result || busy || exporting}
                  onClick={() =>
                    download(
                      new Blob([dataReport(name, calculated ?? table, settings, result!)], {
                        type: "text/markdown;charset=utf-8"
                      }),
                      `${cleanFilename(name)}-report.md`
                    )
                  }
                >
                  Скачать отчёт
                </button>
                <button
                  type="button"
                  disabled={busy || exporting}
                  onClick={() => void saveWorkspace()}
                >
                  {book ? "Сохранить книгу JSON" : "Сохранить workspace JSON"}
                </button>
              </div>
              <p className={styles.muted}>
                Сохраните проект вместе с таблицей и настройками, чтобы продолжить позже. Откройте
                сохранённый JSON через выбор файла выше.
              </p>
            </div>
            <div className={styles.box}>
              <h3>В чат через скрепку</h3>
              <label htmlFor="data-question">Задача для чата</label>
              <textarea
                id="data-question"
                maxLength={1900}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
              />
              <p>
                В чат попадёт выборка целых строк до 8 000 символов. Её размер и ограничения будут
                указаны в сообщении.
              </p>
              <button
                type="button"
                disabled={!result || busy || exporting || !question.trim()}
                onClick={attach}
              >
                Подготовить CSV во вложении
              </button>
            </div>
          </>
        )}
      </fieldset>
    </section>
  );
}

function SampleSheet({ busy, load }: { busy: boolean; load: (file: File) => void }) {
  const [cost, showCost] = useState(false);
  const rows = [
    ["Январь", 42000, 28000],
    ["Февраль", 61000, 32000],
    ["Март", 57000, 36000],
    ["Апрель", 92000, 42000],
    ["Май", 108000, 52000],
    ["Июнь", 129000, 59000]
  ] as const;
  return (
    <section className="sample-sheet">
      <h3>Пример · Полугодие</h3>
      <div>
        {["Продажи", "Расходы"].map((label, i) => (
          <button
            type="button"
            key={label}
            aria-pressed={cost === !!i}
            onClick={() => showCost(!!i)}
          >
            {label}
          </button>
        ))}
      </div>
      <figure>
        {rows.map(([month, sales, expenses]) => {
          const amount = cost ? expenses : sales;
          return (
            <div key={month}>
              <b>{amount / 1000}</b>
              <i style={{ height: amount / 1000 + "px" }} />
              <span>{month.slice(0, 3)}</span>
            </div>
          );
        })}
      </figure>
      <p>Суммы в тысячах рублей</p>
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          load(
            new File(
              [["Месяц,Продажи,Расходы", ...rows.map((row) => row.join(","))].join("\n")],
              "Пример.csv",
              { type: "text/csv" }
            )
          )
        }
      >
        Открыть пример
      </button>
    </section>
  );
}
