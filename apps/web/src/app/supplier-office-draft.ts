export type SupplierOfficeDraft = {
  name: string;
  bytes: string;
  size: number;
  sha256: string;
};

export type SupplierAttemptReceipt = { requestId: string; workId: string };

export const SUPPLIER_OFFICE_FILE_LIMIT = 4;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const storeName = "documents";

export function purgeLegacySupplierHandoffs(storage: Storage) {
  for (let index = storage.length - 1; index >= 0; index--) {
    const key = storage.key(index);
    if (key?.startsWith("cosmora:supplier-handoff:")) storage.removeItem(key);
  }
}

export async function supplierFileHash(bytes: BufferSource): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function readSupplierOfficeFile(file: File): Promise<SupplierOfficeDraft> {
  if (!/^[^/\\]+\.(?:docx|xlsx)$/i.test(file.name) || file.name.length > 160)
    throw Error("Выберите файлы DOCX или XLSX.");
  if (file.size === 0 || file.size > MAX_FILE_BYTES)
    throw Error("Размер каждого оригинала должен быть от 1 байта до 2 МиБ.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return {
    name: file.name,
    bytes: btoa(binary),
    size: bytes.length,
    sha256: await supplierFileHash(bytes)
  };
}

function openDraftDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("cosmora-supplier-office-drafts", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("Не удалось открыть хранилище черновика."));
  });
}

export async function loadSupplierOfficeDraft(key: string) {
  const db = await openDraftDatabase();
  try {
    return await new Promise<SupplierOfficeDraft[]>((resolve, reject) => {
      const request = db.transaction(storeName).objectStore(storeName).get(key);
      request.onsuccess = () =>
        resolve((request.result as SupplierOfficeDraft[] | undefined) ?? []);
      request.onerror = () => reject(new Error("Не удалось прочитать черновик."));
    });
  } finally {
    db.close();
  }
}

export async function saveSupplierOfficeDraft(key: string, files: SupplierOfficeDraft[]) {
  const db = await openDraftDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(new Error("Не удалось записать черновик."));
      const store = tx.objectStore(storeName);
      if (files.length > 0) store.put(files, key);
      else store.delete(key);
    });
  } finally {
    db.close();
  }
}

export async function clearAcceptedSupplierOfficeDraft(key: string, files: SupplierOfficeDraft[]) {
  const db = await openDraftDatabase();
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      let changed = false;
      tx.oncomplete = () => resolve(changed);
      tx.onabort = () => reject(new Error("Не удалось удалить принятый черновик."));
      const store = tx.objectStore(storeName);
      const request = store.get(key);
      request.onsuccess = () => {
        const current = request.result as SupplierOfficeDraft[] | undefined;
        if (!current?.length) return;
        changed =
          current.length !== files.length ||
          current.some(
            (file, index) =>
              file.name !== files[index]?.name || file.sha256 !== files[index]?.sha256
          );
        if (!changed) store.delete(key);
      };
    });
  } finally {
    db.close();
  }
}

export async function supplierAttemptReceipt(
  key: string,
  accepted?: SupplierAttemptReceipt,
  previous?: string
) {
  const db = await openDraftDatabase();
  try {
    return await new Promise<SupplierAttemptReceipt | null>((resolve, reject) => {
      const tx = db.transaction(storeName, accepted ? "readwrite" : "readonly");
      let receipt: SupplierAttemptReceipt | null = null;
      tx.oncomplete = () => resolve(receipt);
      tx.onabort = () => reject(new Error("Квитанция черновика недоступна."));
      const store = tx.objectStore(storeName);
      const request = store.get("receipt:" + key);
      request.onsuccess = () => {
        receipt = (request.result as SupplierAttemptReceipt | undefined) ?? null;
        if (accepted && (!receipt || receipt.requestId === previous)) {
          receipt = accepted;
          store.put(accepted, "receipt:" + key);
        }
      };
    });
  } finally {
    db.close();
  }
}
