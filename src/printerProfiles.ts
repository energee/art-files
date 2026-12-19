// printerProfiles.ts — imported printer ICC profiles in IndexedDB, keyed by
// a fresh id per import so a replacement never changes bytes in use.
import type { PrinterProfile } from "@/icc";
import { t } from "@/i18n";

const DATABASE = "labellab.printer-profiles";
const STORE = "profiles";
/** A stored profile chosen in Output settings: its storage key and file name. */
export type ProfileSelection = { id: string; name: string };

function openProfiles(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    let blocked = false;
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error("Printer profile storage is blocked"));
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      if (blocked) db.close();
      else resolve(db);
    };
  });
}

/** Unlike the master cache, these bytes are required to reproduce the selected
 *  print colour conversion. Storage errors must reach the importer/exporter. */
async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openProfiles();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = action(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? request.error ?? new Error("Printer profile transaction failed"));
    });
  } finally {
    db.close();
  }
}

/** Call only after validating with createPrinterTransform. A fresh id keeps a
 *  replacement from changing bytes already being read by an export. */
export async function savePrinterProfile(profile: PrinterProfile): Promise<ProfileSelection> {
  const selection = { id: crypto.randomUUID(), name: profile.name };
  await run("readwrite", (store) => store.put(profile.bytes, selection.id));
  return selection;
}

/** The stored bytes for a selection (icc.ts loadPrinterProfile parses them). */
export async function readPrinterProfile(selection: ProfileSelection): Promise<PrinterProfile> {
  const bytes: unknown = await run("readonly", (store) => store.get(selection.id));
  if (!(bytes instanceof Uint8Array)) throw new Error(t("Could not read printer profile. Please choose the file again."));
  return { name: selection.name, bytes };
}

export async function deletePrinterProfile(selection: ProfileSelection): Promise<void> {
  await run("readwrite", (store) => store.delete(selection.id));
}
