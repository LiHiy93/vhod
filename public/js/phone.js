// Phone side: holds the vault key, scans a computer's QR and lets it in
// instantly — no confirmation step. Also: archive editing and settings.
import { createArchive } from "./archive.js";
import { ApiError, errorText, relay, Vault } from "./api.js";
import {
  b64u,
  codeToKey,
  decompressPub,
  ecdhPair,
  keyToCode,
  packCap,
  rand,
  relayKey,
  seal,
  unb64u,
  vaultMaterial,
} from "./crypto.js";
import { clear, confirmBox, copyButton, formatSize, h, modal, toast } from "./dom.js";
import { registerShareWorker, removeShareWorker, takeShared } from "./inbox.js";
import { drawQR, encodeQR } from "./qr.js";
import { cameraErrorText, createScanner } from "./scanner.js";

const LS_KEY = "vhod.key";
const LS_RW = "vhod.rw";
const LS_CAM = "vhod.autocam";
const LS_SHARE_FOLDER = "vhod.shareFolder";

export function loadKey() {
  try {
    const v = localStorage.getItem(LS_KEY);
    return v ? unb64u(v) : null;
  } catch {
    return null;
  }
}

function saveKey(K) {
  localStorage.setItem(LS_KEY, b64u(K));
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}

function getFlag(name, fallback) {
  try {
    const v = localStorage.getItem(name);
    return v == null ? fallback : v === "1";
  } catch {
    return fallback;
  }
}

function setFlag(name, value) {
  localStorage.setItem(name, value ? "1" : "0");
}

const fullCap = (m) => ({ vid: m.vid, ek: m.ek, r: m.r, w: m.w });

// ---------- Recovery key ----------

async function showRecovery(K, { first = false } = {}) {
  const code = await keyToCode(K);
  const words = h("div", { class: "code-words", "aria-label": "Ключ восстановления" }, code.split(" ").map((g) => h("span", {}, g)));
  const qrBox = h("div", { class: "key-qr", hidden: true });
  const qrToggle = h("button", { class: "btn", type: "button" }, "Показать QR для второго телефона");
  qrToggle.addEventListener("click", () => {
    if (!qrBox.childElementCount) {
      const canvas = h("canvas", { class: "qr-canvas", role: "img", "aria-label": "QR с ключом" });
      drawQR(canvas, encodeQR("K" + b64u(K), "M"), { scale: 8 });
      qrBox.append(canvas, h("p", { class: "hint" }, "На втором телефоне: «У меня есть ключ» → «Сканировать QR ключа»."));
    }
    qrBox.hidden = !qrBox.hidden;
    qrToggle.textContent = qrBox.hidden ? "Показать QR для второго телефона" : "Спрятать QR";
  });
  return new Promise((resolve) => {
    const m = modal({
      title: first ? "Сохрани ключ восстановления" : "Ключ восстановления",
      onClose: resolve,
      body: [
        h(
          "p",
          {},
          "Если телефон потеряется или сбросится, вернуть архив можно только этим ключом. Перепиши его на бумагу или сохрани в надёжном месте, но не в самом архиве.",
        ),
        words,
        h("div", { class: "row-buttons" }, copyButton(() => code, "Копировать ключ", "on-light"), qrToggle),
        qrBox,
      ],
      actions: [h("button", { class: "btn btn-primary", type: "button", onclick: () => m.close() }, first ? "Сохранил, дальше" : "Готово")],
    });
  });
}

// ---------- Setup (phone without a key) ----------

export function startSetup(root, { onDone, onShowGate }) {
  clear(root);
  document.body.className = "mode-setup";
  const createBtn = h("button", { class: "btn btn-big btn-white", type: "button" }, "Создать архив");
  const restoreBtn = h("button", { class: "btn btn-big btn-ghost-white", type: "button" }, "У меня есть ключ");

  root.append(
    h(
      "main",
      { class: "setup" },
      h("span", { class: "wordmark" }, "vhod"),
      h("h1", {}, "Этот телефон станет ключом"),
      h(
        "p",
        {},
        "Наводишь камеру на код на любом компьютере, и там сразу открывается твой архив. Ключ хранится только на телефоне, сервер видит одни зашифрованные данные.",
      ),
      h("div", { class: "setup-actions" }, createBtn, restoreBtn),
      h("button", { class: "link-btn", type: "button", onclick: () => onShowGate() }, "Это чужое устройство — показать код для входа"),
    ),
  );

  createBtn.addEventListener("click", async () => {
    createBtn.disabled = true;
    createBtn.textContent = "Создаю…";
    try {
      const K = rand(32);
      await Vault.create(await vaultMaterial(K));
      saveKey(K);
      setFlag(LS_RW, true);
      setFlag(LS_CAM, true);
      await showRecovery(K, { first: true });
      onDone();
    } catch (e) {
      toast(errorText(e), "is-error");
      createBtn.disabled = false;
      createBtn.textContent = "Создать архив";
    }
  });

  restoreBtn.addEventListener("click", () => restoreFlow(onDone));
}

function restoreFlow(onDone) {
  const input = h("textarea", {
    class: "field field-code",
    rows: 4,
    spellcheck: "false",
    autocapitalize: "characters",
    placeholder: "ABCD EFGH IJKL …",
    "aria-label": "Ключ восстановления",
  });
  const video = h("video", { class: "mini-cam", playsinline: true, muted: true, hidden: true });
  const scanBtn = h("button", { class: "btn", type: "button" }, "Сканировать QR ключа");
  const okBtn = h("button", { class: "btn btn-primary", type: "button" }, "Войти");
  let scanner = null;

  const finish = async (K) => {
    okBtn.disabled = true;
    okBtn.textContent = "Проверяю…";
    try {
      const m = await vaultMaterial(K);
      const vault = await Vault.open(fullCap(m));
      try {
        await vault.loadIndex();
      } catch (e) {
        if (e.code !== "no-vault") throw e;
        const make = await confirmBox({
          title: "Архив не найден",
          text: "На сервере нет архива с этим ключом. Создать пустой архив с этим ключом?",
          ok: "Создать",
        });
        if (!make) throw new ApiError("cancel", 0);
        await Vault.create(m);
      }
      saveKey(K);
      setFlag(LS_RW, true);
      setFlag(LS_CAM, true);
      dialog.close();
      onDone();
    } catch (e) {
      if (e.code !== "cancel") toast(errorText(e), "is-error");
      okBtn.disabled = false;
      okBtn.textContent = "Войти";
    }
  };

  okBtn.addEventListener("click", async () => {
    const K = await codeToKey(input.value);
    if (!K) return toast("Ключ введён с ошибкой. Проверь буквы.", "is-error");
    finish(K);
  });

  scanBtn.addEventListener("click", async () => {
    if (scanner && scanner.running) {
      scanner.stop();
      video.hidden = true;
      scanBtn.textContent = "Сканировать QR ключа";
      return;
    }
    scanner = createScanner(video, (text) => {
      if (/^K[A-Za-z0-9_-]{43}$/.test(text)) {
        scanner.stop();
        video.hidden = true;
        finish(unb64u(text.slice(1)));
      }
    });
    try {
      video.hidden = false;
      scanBtn.textContent = "Остановить камеру";
      await scanner.start();
    } catch (e) {
      video.hidden = true;
      scanBtn.textContent = "Сканировать QR ключа";
      toast(cameraErrorText(e), "is-error");
    }
  });

  const dialog = modal({
    title: "Вход по ключу",
    onClose: () => scanner && scanner.stop(),
    body: [h("p", {}, "Введи ключ восстановления или отсканируй QR ключа с другого телефона."), input, scanBtn, video],
    actions: [h("button", { class: "btn", type: "button", onclick: () => dialog.close() }, "Отмена"), okBtn],
  });
}

// ---------- Main phone app ----------

export async function startPhone(root, K, { onReset }) {
  clear(root);
  document.body.className = "mode-phone";
  const material = await vaultMaterial(K);
  const vault = await Vault.open(fullCap(material));
  registerShareWorker();
  const shared = await takeShared();
  if (location.search) history.replaceState(null, "", location.pathname);

  // --- Scan view ---
  const video = h("video", { class: "cam", playsinline: true, muted: true, autoplay: true });
  const frame = h("div", { class: "cam-frame", "aria-hidden": "true" });
  const lamp = h("span", { class: "lamp", "aria-hidden": "true" });
  const statusText = h("span", {}, "Наведи на код на экране компьютера");
  const status = h("div", { class: "cam-status", role: "status", "aria-live": "polite" }, lamp, statusText);
  const startBtn = h("button", { class: "btn btn-primary btn-big cam-start", type: "button", hidden: true }, "Включить камеру");
  const scanView = h(
    "section",
    { class: "ph-view ph-scan" },
    video,
    frame,
    h("div", { class: "ph-top" }, h("span", { class: "wordmark" }, "vhod")),
    startBtn,
    status,
  );

  // --- Archive view ---
  const archive = createArchive(vault, { place: "phone" });
  const archiveView = h("section", { class: "ph-view ph-archive", hidden: true }, h("h2", { class: "ph-title" }, "Архив"), archive.el);

  // --- Settings view ---
  const settingsView = h("section", { class: "ph-view ph-settings", hidden: true });

  // --- Tabs ---
  const tabs = [
    { id: "scan", label: "Скан", view: scanView },
    { id: "archive", label: "Архив", view: archiveView },
    { id: "settings", label: "Настройки", view: settingsView },
  ];
  let current = "scan";
  const tabButtons = tabs.map((t) =>
    h("button", { class: "tab", type: "button", role: "tab", "aria-selected": String(t.id === current), onclick: () => showTab(t.id) }, t.label),
  );
  root.append(h("div", { class: "phone" }, scanView, archiveView, settingsView, h("nav", { class: "tabbar", role: "tablist" }, tabButtons)));

  function showTab(id) {
    current = id;
    tabs.forEach((t, i) => {
      t.view.hidden = t.id !== id;
      tabButtons[i].setAttribute("aria-selected", String(t.id === id));
    });
    if (id === "scan") startCamera();
    else scanner.stop();
    if (id === "archive") {
      archive.refresh().catch((e) => {
        if (e.code === "no-vault") offerRecreate();
        else toast(errorText(e), "is-error");
      });
    }
    if (id === "settings") renderSettings();
  }

  // --- Scanning & instant login ---
  let resetTimer = 0;
  const setStatus = (text, kind = "") => {
    statusText.textContent = text;
    lamp.className = `lamp ${kind}`.trim();
    frame.classList.toggle("is-go", kind === "is-go");
    clearTimeout(resetTimer);
    if (kind) resetTimer = setTimeout(() => setStatus("Наведи на код на экране компьютера"), kind === "is-go" ? 2500 : 3500);
  };

  let spare = ecdhPair(); // pre-generated so the scan → send path does no extra work
  const recent = new Map();
  let lastWrong = 0;

  async function letIn(text) {
    const sid = text.slice(1, 17);
    const now = Date.now();
    for (const [k, t] of recent) if (now - t > 60000) recent.delete(k);
    if (recent.has(sid)) return;
    recent.set(sid, now);
    setStatus("Открываю…");
    try {
      const sidBytes = unb64u(sid);
      const desktopPub = decompressPub(unb64u(text.slice(17)));
      const eph = await spare;
      spare = ecdhPair();
      const key = await relayKey(eph.priv, desktopPub, sidBytes, desktopPub, eph.pub);
      const sealed = await seal(key, packCap(material, getFlag(LS_RW, true)), sidBytes);
      await relay.send(sid, b64u(eph.pub), b64u(sealed.slice(0, 12)), b64u(sealed.slice(12)));
      if (navigator.vibrate) navigator.vibrate(40);
      setStatus("Готово, компьютер открыт", "is-go");
    } catch (e) {
      recent.delete(sid);
      setStatus(e.message === "bad-point" ? "Код не распознан. Попробуй ещё раз." : errorText(e), "is-stop");
    }
  }

  function onCode(text) {
    if (current !== "scan") return;
    if (/^V[A-Za-z0-9_-]{60}$/.test(text)) return letIn(text);
    if (Date.now() - lastWrong < 3000) return;
    lastWrong = Date.now();
    if (/^K[A-Za-z0-9_-]{43}$/.test(text)) setStatus("Это QR с ключом, а не код входа", "is-stop");
    else setStatus("Это не код vhod", "is-stop");
  }

  const scanner = createScanner(video, onCode);

  async function startCamera() {
    if (current !== "scan" || document.hidden || scanner.running) return;
    startBtn.hidden = true;
    try {
      await scanner.start();
    } catch (e) {
      startBtn.hidden = false;
      setStatus(cameraErrorText(e), "is-stop");
      clearTimeout(resetTimer);
    }
  }
  startBtn.addEventListener("click", startCamera);

  const onVisibility = () => {
    if (document.hidden) scanner.stop();
    else if (current === "scan") startCamera();
  };
  document.addEventListener("visibilitychange", onVisibility);

  if (shared.length) {
    showTab("archive");
    shareDialog(shared);
  } else if (getFlag(LS_CAM, true)) startCamera();
  else startBtn.hidden = false;
  scanner.prepare().catch(() => {});

  if (location.hostname === "localhost") window.__vhodScan = onCode; // local testing only

  // --- Content shared from other apps (Android "Поделиться" → vhod) ---
  async function shareDialog(entries) {
    const files = entries.flatMap((e) => e.files || []);
    const text = entries
      .map((e) => [e.text, e.url].filter(Boolean).join("\n"))
      .filter(Boolean)
      .join("\n\n");
    if (!files.length && !text) return;
    try {
      await archive.refresh();
    } catch {}
    const folders = archive.folders();
    const urls = [];
    const fileRows = files.map((f) => {
      let thumb = null;
      if ((f.type || "").startsWith("image/")) {
        const url = URL.createObjectURL(f);
        urls.push(url);
        thumb = h("img", { src: url, alt: "" });
      }
      return h("div", { class: "share-file" }, thumb, h("span", {}, `${f.name || "файл"}, ${formatSize(f.size)}`));
    });
    const title = text
      ? h("input", {
          class: "field",
          type: "text",
          maxlength: 200,
          placeholder: "Название заметки",
          value: entries.map((e) => e.title).find(Boolean) || "",
          "aria-label": "Название",
        })
      : null;
    const body = text ? h("textarea", { class: "field share-text", "aria-label": "Текст" }) : null;
    if (body) body.value = text;
    let folderSelect = null;
    if (folders.length) {
      folderSelect = h(
        "select",
        { class: "field", "aria-label": "Папка" },
        h("option", { value: "" }, "Без папки"),
        folders.map((f) => h("option", { value: f.id }, f.name)),
      );
      const last = localStorage.getItem(LS_SHARE_FOLDER);
      folderSelect.value = folders.some((f) => f.id === last) ? last : "";
    }
    const saveBtn = h("button", { class: "btn btn-primary", type: "button" }, "Сохранить");
    saveBtn.addEventListener("click", async () => {
      saveBtn.disabled = true;
      saveBtn.textContent = "Сохраняю…";
      const folder = folderSelect ? folderSelect.value || null : null;
      if (folderSelect) localStorage.setItem(LS_SHARE_FOLDER, folderSelect.value);
      try {
        if (files.length) await archive.addFiles(files, folder);
        if (text) await archive.addNote({ title: title.value.trim() || "Из «Поделиться»", text: body.value, folder });
        dialog.close();
        toast("Сохранено в архив", "is-ok");
      } catch (e) {
        toast(errorText(e), "is-error");
        saveBtn.disabled = false;
        saveBtn.textContent = "Сохранить";
      }
    });
    const dialog = modal({
      title: "Сохранить в vhod",
      onClose: () => urls.forEach((u) => URL.revokeObjectURL(u)),
      body: [
        fileRows.length ? h("div", { class: "share-files" }, fileRows) : null,
        title,
        body,
        folderSelect,
      ],
      actions: [h("button", { class: "btn", type: "button", onclick: () => dialog.close() }, "Отмена"), saveBtn],
    });
  }

  // --- Missing vault on server ---
  async function offerRecreate() {
    const ok = await confirmBox({
      title: "Архив не найден на сервере",
      text: "Возможно, его удалили. Создать пустой архив с текущим ключом?",
      ok: "Создать",
    });
    if (!ok) return;
    try {
      await Vault.create(material);
      archive.refresh().catch(() => {});
    } catch (e) {
      toast(errorText(e), "is-error");
    }
  }

  // --- Settings ---
  function toggleRow(title, hint, flag, fallback) {
    const input = h("input", { class: "switch", type: "checkbox", checked: getFlag(flag, fallback), "aria-label": title });
    input.addEventListener("change", () => setFlag(flag, input.checked));
    return h("label", { class: "set-row" }, h("div", {}, h("strong", {}, title), h("p", {}, hint)), input);
  }
  function actionRow(title, hint, label, onClick, danger = false) {
    return h(
      "div",
      { class: "set-row" },
      h("div", {}, h("strong", {}, title), h("p", {}, hint)),
      h("button", { class: `btn btn-small${danger ? " btn-danger" : ""}`, type: "button", onclick: onClick }, label),
    );
  }

  function renderSettings() {
    clear(settingsView);
    settingsView.append(
      h("h2", { class: "ph-title" }, "Настройки"),
      toggleRow("Компьютер может менять архив", "Если выключить, на компьютере архив откроется только для чтения.", LS_RW, true),
      toggleRow("Сразу включать камеру", "Камера запускается, как только открываешь vhod.", LS_CAM, true),
      actionRow("Ключ восстановления", "Нужен, чтобы вернуть архив на новом телефоне.", "Показать", () => showRecovery(K)),
      actionRow("Сменить ключ", "Если ключ мог утечь. Старый перестанет работать везде.", "Сменить", rotateKey),
      actionRow("Отвязать телефон", "Ключ удалится с этого телефона, архив на сервере останется.", "Отвязать", unlink),
      actionRow("Удалить архив", "Все записи и файлы будут стёрты с сервера.", "Удалить", destroyVault, true),
      h(
        "div",
        { class: "tips" },
        h("h3", {}, "Чтобы всё было мгновенно"),
        h("p", {}, "Добавь vhod на экран «Домой»: в Safari — «Поделиться» → «На экран Домой», в Chrome — меню → «Добавить на главный экран»."),
        h("p", {}, "Разреши камеру для сайта насовсем, чтобы браузер не спрашивал каждый раз."),
        h(
          "p",
          {},
          "На Android скриншот или текст из любого приложения можно отправить сюда через «Поделиться» → vhod. Для этого vhod должен быть добавлен на главный экран. На iPhone так нельзя, там загружай через «Архив» → «Загрузить файл».",
        ),
        h("p", {}, "На iPhone ключ, сохранённый в Safari, не виден приложению с экрана «Домой» — настраивай vhod там, где будешь им пользоваться."),
      ),
    );
  }

  function dispose() {
    scanner.stop();
    document.removeEventListener("visibilitychange", onVisibility);
    archive.destroy();
  }

  async function unlink() {
    const ok = await confirmBox({
      title: "Отвязать телефон?",
      text: "Ключ будет удалён с этого телефона. Без ключа восстановления вернуть доступ к архиву не получится.",
      ok: "Отвязать",
      danger: true,
    });
    if (!ok) return;
    localStorage.removeItem(LS_KEY);
    await removeShareWorker();
    dispose();
    onReset();
  }

  async function destroyVault() {
    const ok = await confirmBox({
      title: "Удалить архив?",
      text: "Все заметки и файлы будут стёрты с сервера навсегда, ключ удалится с телефона.",
      ok: "Удалить навсегда",
      danger: true,
    });
    if (!ok) return;
    try {
      await vault.destroy().catch((e) => {
        if (e.code !== "no-vault") throw e;
      });
      localStorage.removeItem(LS_KEY);
      await removeShareWorker();
      dispose();
      onReset();
    } catch (e) {
      toast(errorText(e), "is-error");
    }
  }

  async function rotateKey() {
    const ok = await confirmBox({
      title: "Сменить ключ?",
      text: "Архив перешифруется новым ключом, старый ключ и старый ключ восстановления перестанут работать. Это займёт немного времени.",
      ok: "Сменить",
    });
    if (!ok) return;
    const progress = h("p", {}, "Готовлю…");
    const box = modal({ title: "Меняю ключ", body: [progress] });
    const K2 = rand(32);
    const m2 = await vaultMaterial(K2);
    let created = false;
    try {
      await Vault.create(m2);
      created = true;
      const v2 = await Vault.open(fullCap(m2));
      const index = await vault.loadIndex();
      const files = index.items.filter((x) => x.kind === "file");
      for (let i = 0; i < files.length; i++) {
        progress.textContent = `Перешифровываю файлы: ${i + 1} из ${files.length}`;
        await v2.saveFile(files[i].fid, await vault.loadFile(files[i].fid));
      }
      progress.textContent = "Сохраняю список…";
      await v2.saveIndex(index);
      saveKey(K2);
      await vault.destroy().catch(() => {});
      box.close();
      await showRecovery(K2, { first: true });
      dispose();
      onReset();
    } catch (e) {
      box.close();
      if (created) {
        try {
          await (await Vault.open(fullCap(m2))).destroy();
        } catch {}
      }
      toast(errorText(e), "is-error");
    }
  }

  return dispose;
}
