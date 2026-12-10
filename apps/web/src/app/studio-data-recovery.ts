import { parseDataWorkspace, type DataWorkspace } from "@cosmora/contracts/data-workspace";
import {
  parseDataWorkbook,
  serializeDataWorkbook,
  type DataWorkbook
} from "@cosmora/contracts/data-workbook";
import type { TableState } from "./studio-data-structure";

export const RECOVERY_BYTES = 2 * 1024 * 1024;
export const RECOVERY_PREFIX = "kosmora.tables.recovery.v1:";
export type RecoverySnapshot = { version: 1; savedAt: string; content: string };
export type RecoveryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export function recoveryKey(
  owner: string | null | undefined,
  project: string | null
): string | null {
  if (!owner || owner.length > 200 || (project !== null && (!project || project.length > 200)))
    return null;
  return RECOVERY_PREFIX + JSON.stringify([owner, project]);
}
export function recoveryContent(
  name: string,
  state: TableState,
  book: DataWorkbook | null
): string {
  const content = book
    ? serializeDataWorkbook(book)
    : JSON.stringify({
        schema: "kosmora.studio.data",
        version: 1,
        name,
        table: state.table,
        settings: state.settings
      });
  if (new TextEncoder().encode(content).byteLength > RECOVERY_BYTES)
    throw Error("Черновик больше 2 МиБ. Сохраните книгу вручную в JSON.");
  parseRecoveryContent(content);
  return content;
}
export function parseRecoveryContent(content: string): DataWorkspace | DataWorkbook {
  if (new TextEncoder().encode(content).byteLength > RECOVERY_BYTES)
    throw Error("Снимок превышает 2 МиБ.");
  const marker: unknown = JSON.parse(content);
  return marker &&
    typeof marker === "object" &&
    "schema" in marker &&
    marker.schema === "kosmora.studio.workbook"
    ? parseDataWorkbook(content)
    : parseDataWorkspace(content);
}
export function readRecovery(storage: RecoveryStorage, key: string): RecoverySnapshot | null {
  const raw = storage.getItem(key);
  if (raw === null) return null;
  if (raw.length > RECOVERY_BYTES * 2 + 1024)
    throw Error("Повреждённый или слишком большой снимок.");
  const value: unknown = JSON.parse(raw);
  if (
    !value ||
    typeof value !== "object" ||
    !("version" in value) ||
    value.version !== 1 ||
    !("savedAt" in value) ||
    typeof value.savedAt !== "string" ||
    !Number.isFinite(Date.parse(value.savedAt)) ||
    !("content" in value) ||
    typeof value.content !== "string"
  )
    throw Error("Снимок не распознан.");
  parseRecoveryContent(value.content);
  return { version: 1, savedAt: value.savedAt, content: value.content };
}
/** A single atomic storage write. On quota/failure do not delete the previous good snapshot. */
export function writeRecovery(
  storage: RecoveryStorage,
  key: string,
  content: string
): RecoverySnapshot {
  parseRecoveryContent(content);
  const snapshot: RecoverySnapshot = { version: 1, savedAt: new Date().toISOString(), content };
  const encoded = JSON.stringify(snapshot);
  if (new TextEncoder().encode(encoded).byteLength > RECOVERY_BYTES + 128 * 1024)
    throw Error("Снимок не помещается в лимит восстановления.");
  storage.setItem(key, encoded);
  return snapshot;
}
