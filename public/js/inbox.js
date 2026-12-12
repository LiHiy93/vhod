// Phone-only: picks up what was shared into vhod from other apps
// (see /sw.js). Never used on a computer, so nothing is left behind there.

const DB = "vhod-inbox";
const STORE = "shared";

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Returns everything waiting in the inbox and empties it.
export async function takeShared() {
  if (!("indexedDB" in window)) return [];
  try {
    const db = await openDb();
    const entries = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const all = store.getAll();
      all.onsuccess = () => store.clear();
      tx.oncomplete = () => resolve(all.result || []);
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return entries;
  } catch {
    return [];
  }
}

export function registerShareWorker() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
}

export async function removeShareWorker() {
  try {
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
    if ("indexedDB" in window) indexedDB.deleteDatabase(DB);
  } catch {}
}
