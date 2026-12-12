// Tiny DOM helpers. Everything is built with textContent — never innerHTML —
// so nothing stored in the archive can inject markup.

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "value" || k === "checked" || k === "disabled" || k === "hidden") el[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

export function clear(el) {
  while (el.firstChild) el.firstChild.remove();
  return el;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {}
  const ta = h("textarea", { class: "clip-helper", readonly: true });
  ta.value = text;
  document.body.append(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {}
  ta.remove();
  return ok;
}

export function copyButton(getText, label = "Копировать", extraClass = "") {
  const btn = h("button", { class: `btn-copy ${extraClass}`.trim(), type: "button" }, label);
  let timer;
  btn.addEventListener("click", async (e) => {
    e.stopPropagation();
    const ok = await copyText(getText());
    btn.textContent = ok ? "Скопировано" : "Не скопировалось";
    btn.classList.toggle("is-done", ok);
    clearTimeout(timer);
    timer = setTimeout(() => {
      btn.textContent = label;
      btn.classList.remove("is-done");
    }, 1600);
  });
  return btn;
}

let toastTimer;
export function toast(message, kind = "") {
  let el = document.querySelector(".toast");
  if (!el) {
    el = h("div", { class: "toast", role: "status", "aria-live": "polite" });
    document.body.append(el);
  }
  el.textContent = message;
  el.className = `toast is-shown ${kind}`.trim();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("is-shown"), 3200);
}

// Modal: returns { el, close }. `actions` are buttons placed at the bottom.
export function modal({ title, body = [], actions = [], onClose, wide = false }) {
  const previous = document.activeElement;
  const close = () => {
    overlay.remove();
    document.removeEventListener("keydown", onKey);
    if (onClose) onClose();
    if (previous && previous.focus) previous.focus();
  };
  const onKey = (e) => {
    if (e.key === "Escape") close();
  };
  const panel = h(
    "div",
    { class: `modal${wide ? " modal-wide" : ""}`, role: "dialog", "aria-modal": "true", "aria-label": title },
    h("h2", { class: "modal-title" }, title),
    h("div", { class: "modal-body" }, body),
    actions.length ? h("div", { class: "modal-actions" }, actions) : null,
  );
  const overlay = h("div", { class: "overlay" }, panel);
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener("keydown", onKey);
  document.body.append(overlay);
  const focusable = panel.querySelector("input, textarea, button");
  if (focusable) focusable.focus();
  return { el: panel, close };
}

export function confirmBox({ title, text, ok = "Да", danger = false }) {
  return new Promise((resolve) => {
    let answered = false;
    const m = modal({
      title,
      body: [h("p", {}, text)],
      onClose: () => {
        if (!answered) resolve(false);
      },
      actions: [
        h("button", { class: "btn", type: "button", onclick: () => m.close() }, "Отмена"),
        h(
          "button",
          {
            class: danger ? "btn btn-danger" : "btn btn-primary",
            type: "button",
            onclick: () => {
              answered = true;
              m.close();
              resolve(true);
            },
          },
          ok,
        ),
      ],
    });
  });
}

export function formatSize(n) {
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} КБ`;
  return `${(n / 1024 / 1024).toFixed(1).replace(".", ",")} МБ`;
}

export function formatDate(ts) {
  const d = new Date(ts);
  const now = new Date();
  const time = d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return `сегодня, ${time}`;
  return d.toLocaleDateString("ru-RU", { day: "numeric", month: "short" }) + `, ${time}`;
}

export function plural(n, one, few, many) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}
