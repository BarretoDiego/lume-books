export type PendingChange = {
  id: string;
  key: string;
  entity: string;
  url: string;
  method: string;
  body: Record<string, any>;
  createdAt: number;
  conflict?: { current: any; message: string };
};
export type DeviceDownload = {
  key: string;
  bookId: string;
  index: number;
  title: string;
  format: string;
  bytes: number;
  url: string;
  savedAt: string;
};
let opened: Promise<IDBDatabase> | undefined;
function database() {
  return (opened ||= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("biblioteca-device", 1);
    request.onupgradeneeded = () => {
      for (const name of ["changes", "downloads", "responses"])
        if (!request.result.objectStoreNames.contains(name))
          request.result.createObjectStore(name, {
            keyPath: name === "changes" ? "id" : "key",
          });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      opened = undefined;
      reject(request.error);
    };
  }));
}
export async function deviceGet<T>(
  store: string,
  key: string,
): Promise<T | undefined> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const request = db.transaction(store).objectStore(store).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export async function deviceAll<T>(store: string): Promise<T[]> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const request = db.transaction(store).objectStore(store).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export async function deviceWrite(
  store: string,
  value: unknown,
  remove = false,
) {
  const db = await database();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    if (remove) tx.objectStore(store).delete(value as IDBValidKey);
    else tx.objectStore(store).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () =>
      reject(
        tx.error ||
          Error("O armazenamento deste aparelho não está disponível."),
      );
  });
}
export const deviceChanged = () =>
  window.dispatchEvent(new Event("biblioteca:device"));
