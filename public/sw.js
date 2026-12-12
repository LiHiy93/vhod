// vhod service worker. Registered only on the phone that holds the key —
// never on a computer you log in from.
// Its single job: receive files and text from Android's share sheet
// ("Поделиться" → vhod) and hand them to the app. All other requests go
// straight to the network; nothing is cached.

const DB = "vhod-inbox";
const STORE = "shared";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function stash(entry) {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).add(entry);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "POST" || url.pathname !== "/share-target") return;
  event.respondWith(
    (async () => {
      try {
        const form = await event.request.formData();
        const text = (key) => (typeof form.get(key) === "string" ? form.get(key) : "");
        const files = form.getAll("files").filter((f) => f && typeof f !== "string" && f.size > 0);
        await stash({ title: text("title"), text: text("text"), url: text("url"), files, t: Date.now() });
      } catch (e) {
        // fall through: the app simply opens without shared content
      }
      return Response.redirect("/?shared=1", 303);
    })(),
  );
});
