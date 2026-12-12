// Computer side: show a rotating QR, wait for the phone, open the archive.
// Nothing is stored in the browser: the capability lives in memory only,
// so closing or reloading the tab ends the session.
import { createArchive } from "./archive.js";
import { errorText, relay, Vault } from "./api.js";
import { b64u, compressPub, concat, ecdhPair, rand, relayKey, unb64u, unpackCap, unseal } from "./crypto.js";
import { clear, h, toast } from "./dom.js";
import { drawQR, encodeQR } from "./qr.js";

const ROTATE_MS = 10000;
const POLL_MS = 900;
const QR_ACTIVE_MS = 3 * 60000;
const SESSION_IDLE_MS = 15 * 60000;

export function startDesktop(root, { onPhoneSetup }) {
  clear(root);
  document.body.className = "mode-gate";

  const canvas = h("canvas", { class: "qr-canvas", role: "img", "aria-label": "QR-код для входа" });
  const resume = h("button", { class: "btn btn-primary qr-resume", type: "button", hidden: true }, "Показать новый код");
  const plate = h("div", { class: "plate" }, canvas, resume);
  const bar = h("div", { class: "qr-timer", "aria-hidden": "true" }, h("span"));
  const lamp = h("span", { class: "lamp", "aria-hidden": "true" });
  const statusText = h("span", {}, "Жду телефон");
  const signal = h("p", { class: "gate-signal", role: "status", "aria-live": "polite" }, lamp, statusText);

  root.append(
    h(
      "main",
      { class: "gate" },
      h("header", { class: "gate-top" }, h("span", { class: "wordmark" }, "vhod")),
      h(
        "div",
        { class: "gate-center" },
        plate,
        bar,
        signal,
        h("h1", { class: "gate-title" }, "Наведи камеру телефона на код"),
        h("p", { class: "gate-hint" }, "Открой vhod на своём телефоне, и архив сразу откроется здесь. Закроешь вкладку — выйдешь."),
      ),
      h(
        "footer",
        { class: "gate-foot" },
        h("button", { class: "link-btn", type: "button", onclick: () => onPhoneSetup() }, "Это мой телефон"),
        h("span", {}, "Код меняется каждые 10 секунд"),
      ),
    ),
  );

  let sessions = [];
  let rotateTimer = 0;
  let pollTimer = 0;
  let shownSince = Date.now();
  let stopped = false;
  let busy = false;

  const setStatus = (text, kind = "") => {
    statusText.textContent = text;
    lamp.className = `lamp ${kind}`.trim();
  };

  async function rotate() {
    if (stopped) return;
    if (Date.now() - shownSince > QR_ACTIVE_MS) return pause();
    const kp = await ecdhPair();
    const sidBytes = rand(12);
    const session = { sid: b64u(sidBytes), sidBytes, priv: kp.priv, pub: kp.pub };
    sessions = [session, ...sessions].slice(0, 2); // the previous code stays valid for one more cycle
    drawQR(canvas, encodeQR("V" + session.sid + b64u(compressPub(kp.pub)), "M"), { scale: 12 });
    bar.classList.remove("run");
    void bar.offsetWidth;
    bar.classList.add("run");
    rotateTimer = setTimeout(rotate, ROTATE_MS);
  }

  function pause() {
    clearTimeout(rotateTimer);
    sessions = [];
    plate.classList.add("is-paused");
    bar.classList.remove("run");
    resume.hidden = false;
    setStatus("Код спрятан, пока ты не вернёшься");
  }

  resume.addEventListener("click", () => {
    plate.classList.remove("is-paused");
    resume.hidden = true;
    shownSince = Date.now();
    setStatus("Жду телефон");
    rotate();
  });

  async function poll() {
    if (stopped) return;
    if (!document.hidden && sessions.length && !busy) {
      try {
        const res = await relay.poll(sessions.map((s) => s.sid));
        if (res && res.s) await accept(res);
        else if (lamp.classList.contains("is-stop")) setStatus("Жду телефон");
      } catch (e) {
        if (e.code === "network") setStatus("Нет связи с сервером", "is-stop");
      }
    }
    if (!stopped) pollTimer = setTimeout(poll, POLL_MS);
  }

  async function accept(res) {
    const session = sessions.find((s) => s.sid === res.s);
    if (!session) return;
    busy = true;
    let cap;
    try {
      const phonePub = unb64u(res.p);
      const key = await relayKey(session.priv, phonePub, session.sidBytes, session.pub, phonePub);
      cap = unpackCap(await unseal(key, concat(unb64u(res.i), unb64u(res.c)), session.sidBytes));
    } catch {
      busy = false;
      setStatus("Пришёл неверный ответ. Сканируй ещё раз.", "is-stop");
      return;
    }
    stop();
    setStatus("Проходите", "is-go");
    document.body.classList.add("is-pass");
    try {
      const vault = await Vault.open(cap);
      const index = await vault.loadIndex();
      openSession(root, vault, index);
    } catch (e) {
      toast(errorText(e), "is-error");
      startDesktop(root, { onPhoneSetup });
    }
  }

  function stop() {
    stopped = true;
    clearTimeout(rotateTimer);
    clearTimeout(pollTimer);
    sessions = [];
  }

  rotate();
  poll();
  return stop;
}

function openSession(root, vault, firstIndex) {
  clear(root);
  document.body.className = "mode-session";
  const archive = createArchive(vault, { place: "desktop" });
  const timer = h("span", { class: "session-timer" });

  const lock = () => {
    archive.destroy();
    clear(root);
    location.replace(location.pathname);
  };

  root.append(
    h(
      "header",
      { class: "session-bar" },
      h("span", { class: "wordmark" }, "vhod"),
      h(
        "div",
        { class: "session-right" },
        vault.canWrite ? null : h("span", { class: "badge" }, "Только чтение"),
        timer,
        h("button", { class: "btn btn-on-blue", type: "button", onclick: lock }, "Выйти"),
      ),
    ),
    h("main", { class: "session-main" }, archive.el),
  );
  archive.show(firstIndex);

  // Lock after 15 minutes without activity.
  let deadline = Date.now() + SESSION_IDLE_MS;
  const bump = () => (deadline = Date.now() + SESSION_IDLE_MS);
  for (const type of ["pointerdown", "keydown", "wheel", "touchstart", "mousemove"]) {
    window.addEventListener(type, bump, { passive: true });
  }
  const tick = () => {
    const left = deadline - Date.now();
    if (left <= 0) return lock();
    const m = Math.floor(left / 60000);
    const s = Math.floor((left % 60000) / 1000);
    timer.textContent = `Выход через ${m}:${String(s).padStart(2, "0")}`;
  };
  tick();
  setInterval(tick, 1000);
}
