// The archive view: notes with copy buttons and encrypted files.
// Used on the computer (after QR login) and on the phone (Архив tab).
import { errorText } from "./api.js";
import { b64u, rand, td } from "./crypto.js";
import { clear, confirmBox, copyButton, formatDate, formatSize, h, modal, plural, toast } from "./dom.js";

const MAX_FILE = 4 * 1024 * 1024;
const TEXT_EXT =
  /\.(txt|md|py|c|h|cc|cpp|hpp|cs|java|kt|js|mjs|cjs|ts|tsx|jsx|go|rs|rb|php|swift|sql|sh|bash|bat|ps1|json|xml|yaml|yml|toml|ini|cfg|csv|tsv|html|htm|css|scss|tex|r|pas|lua|asm|s|vb|f90|hs|scala|dart|log|m|pl)$/i;

// Split a note into prose and ``` fenced code blocks.
export function parseNote(text) {
  const out = [];
  const re = /```([^\n`]*)\n([\s\S]*?)(?:```|$)/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ t: "text", v: text.slice(last, m.index) });
    out.push({ t: "code", lang: m[1].trim(), v: m[2].replace(/\n$/, "") });
    last = re.lastIndex;
    if (m[0].length === 0) re.lastIndex++;
  }
  if (last < text.length) out.push({ t: "text", v: text.slice(last) });
  return out
    .map((s) => (s.t === "text" ? { ...s, v: s.v.replace(/^\n+|\s+$/g, "") } : s))
    .filter((s) => s.t === "code" || s.v);
}

function stripFences(text) {
  return text.replace(/^```[^\n`]*\n?/gm, "").replace(/\n?```\s*$/gm, "");
}

function prose(text) {
  const p = h("div", { class: "prose" });
  for (const part of text.split(/(`[^`\n]+`)/)) {
    if (/^`[^`\n]+`$/.test(part)) p.append(h("code", {}, part.slice(1, -1)));
    else if (part) p.append(part);
  }
  return p;
}

function codeBlock(code, lang) {
  return h(
    "figure",
    { class: "code" },
    h("div", { class: "code-bar" }, h("span", { class: "code-lang" }, lang || "код"), copyButton(() => code)),
    h("pre", {}, h("code", {}, code)),
  );
}

function fileExt(name) {
  const m = /\.([A-Za-z0-9]{1,6})$/.exec(name || "");
  return m ? m[1].toLowerCase() : "файл";
}

function isTextFile(item) {
  return (
    item.size <= 1024 * 1024 &&
    ((item.mime || "").startsWith("text/") || /json|xml|javascript/.test(item.mime || "") || TEXT_EXT.test(item.name))
  );
}

async function shrinkImage(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    return blob || file;
  } catch {
    return file;
  }
}

export function createArchive(vault, { place = "desktop" } = {}) {
  let index = null;
  let query = "";
  let current = null; // selected folder id, null = all
  const blobs = new Map(); // fid -> object URL, revoked on destroy
  const writable = vault.canWrite;

  const search = h("input", {
    class: "search",
    type: "search",
    placeholder: "Найти в архиве",
    "aria-label": "Найти в архиве",
    autocomplete: "off",
  });
  const fileInput = h("input", { type: "file", multiple: true, hidden: true });
  const folderBar = h("div", { class: "folders", role: "toolbar", "aria-label": "Папки" });
  const folderTools = h("div", { class: "folder-tools", hidden: true });
  const count = h("p", { class: "archive-count" });
  const list = h("div", { class: "archive-list" });
  const dropHint = h("div", { class: "drop-hint", hidden: true }, "Отпусти, чтобы загрузить в архив");

  const tools = h(
    "div",
    { class: "archive-tools" },
    search,
    writable ? h("button", { class: "btn btn-primary", type: "button", onclick: () => editNote(null) }, "Новая заметка") : null,
    writable ? h("button", { class: "btn", type: "button", onclick: () => fileInput.click() }, "Загрузить файл") : null,
    h("button", { class: "btn", type: "button", title: "Обновить список", onclick: () => refresh(true).catch(() => {}) }, "Обновить"),
  );
  const el = h("section", { class: `archive archive-${place}` }, tools, folderBar, folderTools, count, list, fileInput, dropHint);

  search.addEventListener("input", () => {
    query = search.value.trim().toLowerCase();
    render();
  });
  fileInput.addEventListener("change", () => {
    addFiles([...fileInput.files]);
    fileInput.value = "";
  });

  const folders = () => (index && Array.isArray(index.folders) ? index.folders : []);
  const folderById = (id) => folders().find((f) => f.id === id) || null;
  const folderOf = (item) => (item.folder && folderById(item.folder) ? item.folder : null);

  function matches(item) {
    if (current && folderOf(item) !== current) return false;
    if (!query) return true;
    return [item.title, item.text, item.name].some((v) => (v || "").toLowerCase().includes(query));
  }

  function renderFolders() {
    clear(folderBar);
    clear(folderTools);
    folderTools.hidden = true;
    const all = folders();
    if (current && !folderById(current)) current = null;
    if (!all.length && !writable) {
      folderBar.hidden = true;
      return;
    }
    folderBar.hidden = false;
    const chip = (label, id, n) =>
      h(
        "button",
        {
          class: "chip",
          type: "button",
          "aria-pressed": String(current === id),
          onclick: () => {
            current = id;
            render();
          },
        },
        label,
        h("span", { class: "chip-count" }, String(n)),
      );
    if (all.length) {
      folderBar.append(chip("Все", null, index.items.length));
      for (const f of all) folderBar.append(chip(f.name, f.id, index.items.filter((i) => folderOf(i) === f.id).length));
    }
    if (writable) {
      folderBar.append(h("button", { class: "chip chip-add", type: "button", onclick: () => folderDialog(null) }, "+ Папка"));
      if (current) {
        const f = folderById(current);
        folderTools.hidden = false;
        folderTools.append(
          h("button", { class: "btn btn-small", type: "button", onclick: () => folderDialog(f) }, "Переименовать папку"),
          h("button", { class: "btn btn-small btn-quiet", type: "button", onclick: () => deleteFolder(f) }, "Удалить папку"),
        );
      }
    }
  }

  function render() {
    clear(list);
    if (!index) return;
    renderFolders();
    const items = index.items.filter(matches);
    const total = index.items.length;
    const scope = current ? index.items.filter((i) => folderOf(i) === current).length : total;
    const where = current ? ` в «${folderById(current).name}»` : "";
    count.textContent = query
      ? `Найдено: ${items.length} из ${scope}${where}`
      : `${scope} ${plural(scope, "запись", "записи", "записей")}${where}${writable ? "" : ", только чтение"}`;
    if (current && !scope && !query) {
      list.append(
        h(
          "div",
          { class: "empty" },
          h("p", {}, "В этой папке пока пусто."),
          h("p", {}, writable ? "Новые заметки и файлы, добавленные сейчас, попадут сюда." : "Добавить записи можно с телефона."),
        ),
      );
      return;
    }
    if (!total) {
      list.append(
        h(
          "div",
          { class: "empty" },
          h("p", {}, "Здесь пока пусто."),
          h(
            "p",
            {},
            writable
              ? "Добавь заметку с решением или загрузи файл. Файлы можно просто перетащить в окно."
              : "Добавить записи можно с телефона.",
          ),
        ),
      );
      return;
    }
    if (!items.length) list.append(h("div", { class: "empty" }, h("p", {}, "Ничего не нашлось.")));
    for (const item of items) list.append(item.kind === "file" ? renderFile(item) : renderNote(item));
  }

  function itemActions(item, extra = []) {
    const actions = [...extra];
    if (writable) {
      if (item.kind !== "file") {
        actions.push(h("button", { class: "btn btn-small", type: "button", onclick: () => editNote(item) }, "Изменить"));
      } else if (folders().length) {
        actions.push(h("button", { class: "btn btn-small", type: "button", onclick: () => moveDialog(item) }, "В папку"));
      }
      actions.push(h("button", { class: "btn btn-small btn-quiet", type: "button", onclick: () => removeItem(item) }, "Удалить"));
    }
    return h("div", { class: "item-actions" }, actions);
  }

  function folderTag(item) {
    const id = folderOf(item);
    return !current && id ? h("span", { class: "item-folder" }, folderById(id).name) : null;
  }

  function renderNote(item) {
    const text = item.text || "";
    const body = h("div", { class: "note-body" });
    let segments;
    if (item.mono) {
      segments = [{ t: "code", v: text, lang: "" }];
    } else {
      segments = parseNote(text);
    }
    for (const seg of segments) body.append(seg.t === "code" ? codeBlock(seg.v, seg.lang) : prose(seg.v));
    const single = segments.length === 1 && segments[0].t === "code";
    const copyAll = !single && text ? copyButton(() => stripFences(text), "Копировать всё", "on-light") : null;
    return h(
      "article",
      { class: "item note" },
      h(
        "header",
        { class: "item-head" },
        h(
          "div",
          { class: "item-heading" },
          h("h3", { class: "item-title" }, item.title || "Без названия"),
          folderTag(item),
          h("span", { class: "item-meta" }, formatDate(item.updated || item.created)),
        ),
        itemActions(item, copyAll ? [copyAll] : []),
      ),
      segments.length ? body : null,
    );
  }

  async function blobUrl(item) {
    if (blobs.has(item.fid)) return blobs.get(item.fid);
    const bytes = await vault.loadFile(item.fid);
    const url = URL.createObjectURL(new Blob([bytes], { type: item.mime || "application/octet-stream" }));
    blobs.set(item.fid, url);
    return url;
  }

  function renderFile(item) {
    const preview = h("div", { class: "file-preview", hidden: true });
    const openBtn = h("button", { class: "btn btn-small", type: "button" }, "Открыть");
    const saveBtn = h(
      "button",
      { class: "btn btn-small", type: "button", title: "Файл сохранится в папку «Загрузки» этого устройства" },
      "Скачать",
    );
    openBtn.addEventListener("click", async () => {
      if (!preview.hidden) {
        preview.hidden = true;
        openBtn.textContent = "Открыть";
        return;
      }
      openBtn.disabled = true;
      openBtn.textContent = "Расшифровываю…";
      try {
        await fillPreview(item, preview);
        preview.hidden = false;
        openBtn.textContent = "Свернуть";
      } catch (e) {
        toast(errorText(e), "is-error");
        openBtn.textContent = "Открыть";
      }
      openBtn.disabled = false;
    });
    saveBtn.addEventListener("click", async () => {
      saveBtn.disabled = true;
      try {
        const a = h("a", { href: await blobUrl(item), download: item.name || "file" });
        document.body.append(a);
        a.click();
        a.remove();
      } catch (e) {
        toast(errorText(e), "is-error");
      }
      saveBtn.disabled = false;
    });
    return h(
      "article",
      { class: "item file" },
      h(
        "header",
        { class: "item-head" },
        h(
          "div",
          { class: "item-heading" },
          h("span", { class: "file-ext", "aria-hidden": "true" }, fileExt(item.name)),
          h("h3", { class: "item-title" }, item.name || "Файл"),
          folderTag(item),
          h("span", { class: "item-meta" }, `${formatSize(item.size || 0)}, ${formatDate(item.created)}`),
        ),
        itemActions(item, [openBtn, saveBtn]),
      ),
      preview,
    );
  }

  async function fillPreview(item, box) {
    if (box.childElementCount) return;
    const mime = item.mime || "";
    if (isTextFile(item)) {
      const bytes = await vault.loadFile(item.fid);
      box.append(codeBlock(td.decode(bytes), fileExt(item.name)));
      return;
    }
    const url = await blobUrl(item);
    if (mime.startsWith("image/")) {
      box.append(h("img", { class: "preview-img", src: url, alt: item.name || "" }));
    } else if (mime === "application/pdf" && place === "desktop") {
      box.append(h("iframe", { class: "preview-pdf", src: url, title: item.name || "PDF" }));
    } else if (mime === "application/pdf") {
      box.append(h("a", { class: "btn", href: url, target: "_blank", rel: "noopener" }, "Открыть PDF"));
    } else if (mime.startsWith("video/") || mime.startsWith("audio/")) {
      box.append(h(mime.startsWith("video/") ? "video" : "audio", { class: "preview-media", src: url, controls: true }));
    } else {
      box.append(h("p", { class: "hint" }, "Для этого типа файла нет предпросмотра — его можно только скачать."));
    }
  }

  function editNote(item) {
    const title = h("input", {
      class: "field",
      type: "text",
      maxlength: 200,
      placeholder: "Название, например «Задача 3»",
      value: item ? item.title || "" : "",
      "aria-label": "Название",
    });
    const text = h("textarea", {
      class: "field field-text",
      spellcheck: "false",
      placeholder: "Текст или код. Блок кода оберни в ``` — у него появится своя кнопка «Копировать».",
      "aria-label": "Текст",
    });
    text.value = item ? item.text || "" : "";
    const mono = h("input", { type: "checkbox", checked: Boolean(item && item.mono) });
    const folderSelect = folders().length
      ? h(
          "select",
          { class: "field", "aria-label": "Папка" },
          h("option", { value: "" }, "Без папки"),
          folders().map((f) => h("option", { value: f.id }, f.name)),
        )
      : null;
    if (folderSelect) folderSelect.value = (item ? folderOf(item) : current) || "";
    const saveBtn = h("button", { class: "btn btn-primary", type: "button" }, "Сохранить");
    const save = async () => {
      if (!title.value.trim() && !text.value.trim()) {
        toast("Заметка пустая.", "is-error");
        return;
      }
      saveBtn.disabled = true;
      saveBtn.textContent = "Сохраняю…";
      const now = Date.now();
      try {
        index = await vault.mutate((idx) => {
          const data = { title: title.value.trim(), text: text.value, mono: mono.checked, updated: now };
          const folder = folderSelect ? folderSelect.value || null : item ? item.folder || null : current;
          if (folder && (idx.folders || []).some((f) => f.id === folder)) data.folder = folder;
          else data.folder = undefined;
          const existing = item && idx.items.find((x) => x.id === item.id);
          if (existing) Object.assign(existing, data);
          else idx.items.unshift({ id: b64u(rand(12)), kind: "note", created: now, ...data });
        });
        m.close();
        render();
        toast("Сохранено", "is-ok");
      } catch (e) {
        toast(errorText(e), "is-error");
        saveBtn.disabled = false;
        saveBtn.textContent = "Сохранить";
      }
    };
    saveBtn.addEventListener("click", save);
    text.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") save();
    });
    const m = modal({
      title: item ? "Изменить заметку" : "Новая заметка",
      wide: true,
      body: [title, text, h("div", { class: "editor-row" }, h("label", { class: "check" }, mono, "Весь текст — код"), folderSelect)],
      actions: [h("button", { class: "btn", type: "button", onclick: () => m.close() }, "Отмена"), saveBtn],
    });
    if (item) text.focus();
  }

  async function removeItem(item) {
    const name = item.kind === "file" ? item.name : item.title || "без названия";
    const ok = await confirmBox({ title: "Удалить?", text: `«${name}» исчезнет из архива на всех устройствах.`, ok: "Удалить", danger: true });
    if (!ok) return;
    try {
      index = await vault.mutate((idx) => {
        idx.items = idx.items.filter((x) => x.id !== item.id);
      });
      render();
      if (item.kind === "file") {
        await vault.deleteFile(item.fid).catch(() => {});
        if (blobs.has(item.fid)) URL.revokeObjectURL(blobs.get(item.fid));
        blobs.delete(item.fid);
      }
      toast("Удалено");
    } catch (e) {
      toast(errorText(e), "is-error");
    }
  }

  async function addFiles(files, folder = current) {
    if (!writable || !files.length) return;
    for (const file of files) {
      let blob = file;
      let name = file.name || "file";
      if (/^image\.(png|jpe?g|gif|webp)$/i.test(name)) {
        name = `Скриншот ${new Date().toLocaleString("ru-RU").replace(/[/:]/g, "-")}.${name.split(".").pop()}`;
      }
      if (file.size > MAX_FILE && (file.type || "").startsWith("image/")) {
        blob = await shrinkImage(file);
        if (blob !== file) name = name.replace(/\.[^.]+$/, "") + ".jpg";
      }
      if (blob.size > MAX_FILE) {
        toast(`«${name}» больше 4 МБ, не загружен.`, "is-error");
        continue;
      }
      toast(`Загружаю «${name}»…`);
      try {
        const fid = b64u(rand(16));
        await vault.saveFile(fid, new Uint8Array(await blob.arrayBuffer()));
        const now = Date.now();
        index = await vault.mutate((idx) => {
          const item = { id: fid, kind: "file", fid, name, mime: blob.type || "application/octet-stream", size: blob.size, created: now, updated: now };
          if (folder && (idx.folders || []).some((f) => f.id === folder)) item.folder = folder;
          idx.items.unshift(item);
        });
        render();
        toast(`«${name}» загружен`, "is-ok");
      } catch (e) {
        toast(errorText(e), "is-error");
      }
    }
  }

  // Drag-and-drop and paste (computer only, when writing is allowed).
  const listeners = [];
  const on = (target, type, fn) => {
    target.addEventListener(type, fn);
    listeners.push([target, type, fn]);
  };
  if (writable && place === "desktop") {
    let depth = 0;
    const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
    on(window, "dragenter", (e) => {
      if (!hasFiles(e)) return;
      depth++;
      dropHint.hidden = false;
    });
    on(window, "dragleave", () => {
      depth = Math.max(0, depth - 1);
      if (!depth) dropHint.hidden = true;
    });
    on(window, "dragover", (e) => {
      if (hasFiles(e)) e.preventDefault();
    });
    on(window, "drop", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      dropHint.hidden = true;
      addFiles([...e.dataTransfer.files]);
    });
    on(document, "paste", (e) => {
      if (document.querySelector(".overlay")) return;
      const files = [...(e.clipboardData ? e.clipboardData.files : [])];
      if (files.length) {
        e.preventDefault();
        addFiles(files);
      }
    });
  }

  function folderDialog(folder) {
    const name = h("input", {
      class: "field",
      type: "text",
      maxlength: 60,
      placeholder: "Например, «Матан» или «Экзамен 20.12»",
      value: folder ? folder.name : "",
      "aria-label": "Название папки",
    });
    const saveBtn = h("button", { class: "btn btn-primary", type: "button" }, folder ? "Переименовать" : "Создать");
    const save = async () => {
      const value = name.value.trim();
      if (!value) return toast("Введи название папки.", "is-error");
      saveBtn.disabled = true;
      const id = folder ? folder.id : b64u(rand(9));
      try {
        index = await vault.mutate((idx) => {
          idx.folders = Array.isArray(idx.folders) ? idx.folders : [];
          const existing = idx.folders.find((f) => f.id === id);
          if (existing) existing.name = value;
          else idx.folders.push({ id, name: value, created: Date.now() });
        });
        current = id;
        m.close();
        render();
        toast(folder ? "Папка переименована" : "Папка создана", "is-ok");
      } catch (e) {
        toast(errorText(e), "is-error");
        saveBtn.disabled = false;
      }
    };
    saveBtn.addEventListener("click", save);
    name.addEventListener("keydown", (e) => {
      if (e.key === "Enter") save();
    });
    const m = modal({
      title: folder ? "Переименовать папку" : "Новая папка",
      body: [name],
      actions: [h("button", { class: "btn", type: "button", onclick: () => m.close() }, "Отмена"), saveBtn],
    });
  }

  async function deleteFolder(folder) {
    const ok = await confirmBox({
      title: `Удалить папку «${folder.name}»?`,
      text: "Записи из неё не удалятся, они останутся в архиве без папки.",
      ok: "Удалить папку",
      danger: true,
    });
    if (!ok) return;
    try {
      index = await vault.mutate((idx) => {
        idx.folders = (idx.folders || []).filter((f) => f.id !== folder.id);
        for (const it of idx.items) if (it.folder === folder.id) delete it.folder;
      });
      current = null;
      render();
      toast("Папка удалена");
    } catch (e) {
      toast(errorText(e), "is-error");
    }
  }

  function moveDialog(item) {
    const move = async (folderId) => {
      m.close();
      try {
        index = await vault.mutate((idx) => {
          const it = idx.items.find((x) => x.id === item.id);
          if (!it) return;
          if (folderId) it.folder = folderId;
          else delete it.folder;
        });
        render();
        toast(folderId ? `Перенесено в «${folderById(folderId).name}»` : "Убрано из папки");
      } catch (e) {
        toast(errorText(e), "is-error");
      }
    };
    const options = [{ id: null, name: "Без папки" }, ...folders()].map((f) =>
      h(
        "button",
        { class: "btn folder-option", type: "button", "aria-pressed": String(folderOf(item) === f.id), onclick: () => move(f.id) },
        f.name,
      ),
    );
    const m = modal({ title: `«${item.name || item.title}» в папку`, body: [h("div", { class: "folder-options" }, options)] });
  }

  async function addNote({ title = "", text = "", folder = current } = {}) {
    const now = Date.now();
    index = await vault.mutate((idx) => {
      const item = { id: b64u(rand(12)), kind: "note", title, text, mono: false, created: now, updated: now };
      if (folder && (idx.folders || []).some((f) => f.id === folder)) item.folder = folder;
      idx.items.unshift(item);
    });
    render();
  }

  async function refresh(manual = false) {
    try {
      index = await vault.loadIndex();
      render();
      if (manual) toast("Обновлено");
    } catch (e) {
      if (manual) toast(errorText(e), "is-error");
      throw e;
    }
  }

  function destroy() {
    for (const [target, type, fn] of listeners) target.removeEventListener(type, fn);
    for (const url of blobs.values()) URL.revokeObjectURL(url);
    blobs.clear();
    index = null;
    clear(list);
  }

  function show(newIndex) {
    index = newIndex;
    render();
  }

  return {
    el,
    refresh: () => refresh(false),
    show,
    destroy,
    addFiles,
    addNote,
    folders,
    get folder() {
      return current;
    },
  };
}
