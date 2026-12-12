import { startDesktop } from "./desktop.js";
import { clear } from "./dom.js";
import { loadKey, startPhone, startSetup } from "./phone.js";

const root = document.getElementById("app");
let dispose = null;

// Never resurrect an open archive from the back/forward cache.
window.addEventListener("pagehide", () => {
  if (document.body.classList.contains("mode-session")) clear(root);
});
window.addEventListener("pageshow", (e) => {
  if (e.persisted) location.reload();
});

const isPhoneLike = () =>
  window.matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 700;

function swap(next) {
  if (typeof dispose === "function") dispose();
  dispose = null;
  Promise.resolve(next()).then((d) => (dispose = d));
}

function gate() {
  swap(() => startDesktop(root, { onPhoneSetup: setup }));
}

function setup() {
  swap(() =>
    startSetup(root, {
      onDone: boot,
      onShowGate: gate,
    }),
  );
}

function boot() {
  if (location.hash) history.replaceState(null, "", location.pathname);
  const K = loadKey();
  if (K) return swap(() => startPhone(root, K, { onReset: boot }));
  if (isPhoneLike()) return setup();
  gate();
}

if (location.hash === "#phone") {
  history.replaceState(null, "", location.pathname);
  loadKey() ? boot() : setup();
} else {
  boot();
}
