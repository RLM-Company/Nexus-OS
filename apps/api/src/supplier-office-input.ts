import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type {
  CreateSupplierWorkHandoff,
  OfficeCursor,
  SupplierDocumentEvidence
} from "@cosmora/contracts";
import type { SupplierComparisonInput } from "@cosmora/core";

const maxSourceBytes = 2 * 1024 * 1024;
const require = createRequire(import.meta.url);
const bundled = new URL("./document-workspace/office-edit.cjs", import.meta.url);
const officeDirectory = existsSync(bundled)
  ? new URL("./document-workspace/", import.meta.url)
  : new URL("../../../desktop/windows/workspace/", import.meta.url);
const engine = require(fileURLToPath(new URL("office-edit.cjs", officeDirectory))) as {
  inspectOffice(
    name: string,
    bytes: Buffer,
    options?: { cursor: OfficeCursor; expectedVersion: string }
  ): OfficeView;
};
type XmlNode = { uri: string; local: string };
const officeText = require(fileURLToPath(new URL("office-text.cjs", officeDirectory))) as {
  unpack(bytes: Buffer, limit: number): { entries: Map<string, Buffer> };
  xml(
    bytes: Buffer,
    visit: (node: XmlNode & { event: string; text: string }, stack: XmlNode[]) => void
  ): void;
};

type Cell = { address: string; text: string; type: string; formula: string | null };
type Target = { id: string; text?: string; name?: string; cells?: Cell[] };
type OfficeView = {
  sha256: string;
  version: string;
  targets: Target[];
  next_cursor: OfficeCursor | null;
};
type OfficeFile = NonNullable<CreateSupplierWorkHandoff["office_documents"]>[number];
type Field = SupplierDocumentEvidence["fields"][number];
type RecordField = (
  location: string,
  field: string,
  value: string,
  status?: Field["status"],
  reason?: string,
  reasonCode?: Field["reason_code"]
) => void;
type Offer = SupplierComparisonInput["offers"][number];
type WorkingOffer = Omit<Offer, "lines" | "additionalCosts"> & {
  lines: Offer["lines"][number][];
  additionalCosts: NonNullable<Offer["additionalCosts"]>[number][];
};

const invalid = () => new Error("INVALID_SUPPLIER_DOCUMENT");
const limit = () => new Error("SUPPLIER_DOCUMENT_LIMIT");
const parseNumber = (input: string) => {
  const raw = input.trim();
  if (!/^(?:\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:[.,]\d{1,6})?$/u.test(raw)) return null;
  const number = raw.replace(/[ \u00a0\u202f]/gu, "").replace(",", ".");
  return /^\d{1,12}(?:\.\d{1,6})?$/u.test(number) ? Number(number) : null;
};
const textCell = (cell?: Cell) =>
  cell && cell.formula === null && ["s", "inlineStr", "str"].includes(cell.type)
    ? cell.text.trim()
    : "";

function wordLines(bytes: Buffer): Target[] {
  const { entries } = officeText.unpack(bytes, 16 * 1024 * 1024);
  const word = entries.get("word/document.xml");
  if (!word) throw invalid();
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const targets: Target[] = [];
  let paragraph = 0;
  let text = "";
  officeText.xml(word, (node, stack) => {
    if (node.event === "open" && node.uri === ns && node.local === "p") {
      paragraph++;
      text = "";
    } else if (node.event === "text" && stack.at(-1)?.uri === ns && stack.at(-1)?.local === "t") {
      if (!stack.some((parent) => parent.uri === ns && parent.local === "del")) text += node.text;
    } else if (
      node.event === "open" &&
      node.uri === ns &&
      ["br", "cr", "tab"].includes(node.local)
    ) {
      text += node.local === "tab" ? "\t" : "\n";
    } else if (node.event === "close" && node.uri === ns && node.local === "p") {
      const lines = text.split("\n");
      for (const [index, line] of lines.entries())
        targets.push({
          id: `paragraph:${paragraph}${lines.length === 1 ? "" : "/line:" + (index + 1)}`,
          text: line
        });
    }
  });
  return targets;
}

function readOffice(file: OfficeFile) {
  if (/[\p{Cc}]/u.test(file.name)) throw invalid();
  const bytes = Buffer.from(file.bytes, "base64");
  if (bytes.length > maxSourceBytes) throw limit();
  if (!bytes.length || bytes.toString("base64") !== file.bytes) throw invalid();
  let page = engine.inspectOffice(file.name, bytes);
  const { version } = page;
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (page.sha256 !== sha256) throw invalid();
  const source = { id: "office:" + sha256, version, name: file.name, sha256, bytes: bytes.length };
  if (/\.docx$/iu.test(file.name)) return { source, targets: wordLines(bytes) };
  const targets = new Map<string, Target>();
  for (let part = 1; ; part++) {
    if (part > 24) throw limit();
    for (const target of page.targets) {
      const saved = targets.get(target.id);
      if (!saved) targets.set(target.id, target);
      else if (saved.cells && target.cells) saved.cells.push(...target.cells);
      else if (saved.text !== undefined && target.text !== undefined) saved.text += target.text;
      else throw invalid();
    }
    if (!page.next_cursor) break;
    page = engine.inspectOffice(file.name, bytes, {
      cursor: page.next_cursor,
      expectedVersion: version
    });
    if (page.sha256 !== sha256 || page.version !== version) throw invalid();
  }
  return {
    source,
    targets: [...targets.values()]
  };
}

function readRequirements(targets: Target[], record: RecordField) {
  const rows: SupplierComparisonInput["requirements"][number][] = [];
  const labels = ["Артикул", "Позиция", "Количество", "Ед."] as const;
  for (const target of targets) {
    const text = target.text?.trim();
    if (!target.id.startsWith("paragraph:") || !text) continue;
    const match =
      /^Артикул:\s*([^|]+)\|\s*Позиция:\s*([^|]+)\|\s*Количество:\s*([^|]+)\|\s*Ед\.:\s*([^|]+)$/iu.exec(
        text
      );
    const quantity = match ? parseNumber(match[3]!) : null;
    if (
      !match ||
      quantity === null ||
      quantity <= 0 ||
      match.slice(1).some((value) => !value.trim())
    ) {
      record(target.id, "Абзац", text, "skipped", "Абзац не содержит полной строки требований.");
      continue;
    }
    const [itemId, label, , unit] = match.slice(1).map((value) => value.trim()) as [
      string,
      string,
      string,
      string
    ];
    labels.forEach((field, index) => record(target.id, field, match[index + 1]!.trim()));
    rows.push({ itemId, label, quantity, unit });
  }
  return rows;
}

const requiredColumns = ["поставщик", "валюта", "артикул", "количество", "ед.", "цена за ед."];

function readOffers(targets: Target[], record: RecordField, offers: Map<string, WorkingOffer>) {
  for (const target of targets) {
    const location = target.name ? target.id + " «" + target.name + "»" : target.id;
    const table = new Map<number, Map<string, Cell>>();
    for (const cell of target.cells ?? []) {
      const address = /^([A-Z]{1,3})([1-9]\d*)$/u.exec(cell.address);
      if (!address) throw invalid();
      const row = Number(address[2]);
      const columns = table.get(row) ?? new Map<string, Cell>();
      if (columns.has(address[1]!)) throw invalid();
      columns.set(address[1]!, cell);
      table.set(row, columns);
    }
    const headers = new Map<string, string>();
    for (const [column, cell] of table.get(1) ?? []) {
      const label = textCell(cell).toLowerCase();
      if (!label) continue;
      if (headers.has(label)) throw invalid();
      headers.set(label, column);
    }
    if (requiredColumns.some((field) => !headers.has(field))) {
      record(
        location,
        "Лист",
        target.name ?? target.id,
        "skipped",
        "Отсутствуют обязательные заголовки."
      );
      continue;
    }
    for (const [row, columns] of [...table].sort((left, right) => left[0] - right[0])) {
      if (row === 1) continue;
      const cellFor = (label: string) => columns.get(headers.get(label) ?? "");
      const cellLocation = (label: string) =>
        location + "!" + (cellFor(label)?.address ?? (headers.get(label) ?? "строка ") + row);
      const supplier = textCell(cellFor("поставщик"));
      const currency = textCell(cellFor("валюта")).toUpperCase();
      const itemId = textCell(cellFor("артикул"));
      const unit = textCell(cellFor("ед."));
      const quantity = readNumericCell(cellFor("количество"));
      const priceCell = cellFor("цена за ед.");
      const unitPrice = readNumericCell(priceCell);
      const days = readNumericCell(cellFor("срок в днях"));
      const deliveryDays = days !== null && Number.isSafeInteger(days) ? days : null;
      if (!supplier || !/^[A-Z]{3}$/u.test(currency) || !itemId || !unit || quantity === null) {
        record(
          cellLocation("артикул"),
          "Строка предложения",
          itemId,
          "skipped",
          !itemId
            ? "Нет текстового артикула. Числовой код может потерять ведущие нули."
            : "Неполные или неверные обязательные поля."
        );
        continue;
      }
      const prior = offers.get(supplier);
      if (prior && (prior.currency !== currency || prior.deliveryDays !== deliveryDays)) {
        record(
          cellLocation("валюта"),
          "Строка предложения",
          currency,
          "review",
          "Валюта или срок расходятся со строкой того же поставщика."
        );
        throw invalid();
      }
      const offer = prior ?? { supplier, currency, deliveryDays, lines: [], additionalCosts: [] };
      if (offer.lines.some((line) => line.itemId === itemId)) throw invalid();
      const sourceDate = textCell(cellFor("дата"));
      offer.lines.push({
        itemId,
        quantity,
        unit,
        unitPrice,
        ...(sourceDate ? { sourceDate } : {})
      });
      offers.set(supplier, offer);
      for (const label of requiredColumns) {
        const cell = cellFor(label);
        const value = cell?.formula === null ? cell.text : (cell?.formula ?? "");
        const unknownPrice = label === "цена за ед." && unitPrice === null;
        record(
          cellLocation(label),
          label,
          value,
          unknownPrice ? "review" : "confirmed",
          unknownPrice
            ? priceCell?.formula != null
              ? "Формула не пересчитывается. Нужна подтверждённая цена."
              : "Цена не подтверждена."
            : undefined,
          unknownPrice
            ? priceCell?.formula != null
              ? "formula_without_verified_value"
              : "missing_source_fact"
            : undefined
        );
      }
      if (headers.has("срок в днях"))
        record(
          cellLocation("срок в днях"),
          "срок в днях",
          cellFor("срок в днях")?.text ?? "",
          deliveryDays === null ? "review" : "confirmed",
          deliveryDays === null ? "Срок не подтверждён." : undefined
        );
      if (headers.has("дата"))
        record(
          cellLocation("дата"),
          "дата",
          sourceDate,
          sourceDate ? "confirmed" : "review",
          sourceDate ? undefined : "Дата в текстовом виде не подтверждена.",
          sourceDate ? undefined : "missing_source_fact"
        );
      const condition = textCell(cellFor("условие"));
      if (condition) {
        record(
          cellLocation("условие"),
          "условие",
          condition,
          "confirmed",
          "Условие приведено дословно. В полной цене требуются подтверждённые расходы."
        );
        if (!offer.additionalCosts.some((cost) => cost.label === condition))
          offer.additionalCosts.push({ label: condition, amount: null });
      }
    }
  }
}

function readNumericCell(cell?: Cell) {
  if (!cell || cell.formula !== null || !["n", "s", "inlineStr", "str"].includes(cell.type))
    return null;
  return parseNumber(cell.text);
}

export function extractSupplierOffice(files: readonly OfficeFile[]) {
  const documents: SupplierDocumentEvidence = { sources: [], fields: [] };
  const requirements: SupplierComparisonInput["requirements"][number][] = [];
  const offers = new Map<string, WorkingOffer>();
  for (const file of files) {
    const { source, targets } = readOffice(file);
    if (documents.sources.some((saved) => saved.id === source.id)) throw invalid();
    documents.sources.push(source);
    const record: RecordField = (
      location,
      field,
      value,
      status = "confirmed",
      reason,
      reasonCode
    ) => {
      if (value.length > 500 || documents.fields.length >= 300) throw limit();
      documents.fields.push({
        source_id: source.id,
        location,
        field,
        value,
        status,
        kind: status === "confirmed" ? "literal" : "unconfirmed",
        ...(reasonCode ? { reason_code: reasonCode } : {}),
        ...(reason ? { reason } : {})
      });
    };
    if (/\.docx$/iu.test(file.name)) requirements.push(...readRequirements(targets, record));
    else readOffers(targets, record, offers);
  }
  if (JSON.stringify(documents, null, 2).length > 45_000) throw limit();
  return { requirements, offers: [...offers.values()], documents };
}
