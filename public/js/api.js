import { aesKey, seal, sha256hex, td, te, unseal } from "./crypto.js";

export class ApiError extends Error {
  constructor(code, status) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

async function call(path, options = {}) {
  let res;
  try {
    res = await fetch(path, { cache: "no-store", credentials: "omit", ...options });
  } catch {
    throw new ApiError("network", 0);
  }
  if (!res.ok) {
    let code = `http-${res.status}`;
    try {
      code = (await res.json()).error || code;
    } catch {}
    throw new ApiError(code, res.status);
  }
  return res;
}

const JSON_HEADERS = { "content-type": "application/json" };
const BIN_HEADERS = { "content-type": "application/octet-stream" };

export const relay = {
  async send(s, p, i, c) {
    await call("/api/relay", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ s, p, i, c }) });
  },
  async poll(sids) {
    const res = await call(`/api/relay?s=${sids.join(",")}`);
    return res.json();
  },
};

export const emptyIndex = () => ({ v: 1, items: [], updated: 0 });

// Client for one vault, built from a capability {vid, ek, r, w|null}.
export class Vault {
  static async open(cap) {
    const v = new Vault();
    v.cap = cap;
    v.vid = cap.vid;
    v.canWrite = Boolean(cap.w);
    v.key = await aesKey(cap.ek);
    return v;
  }

  static async create(material) {
    const body = JSON.stringify({ r: await sha256hex(material.r), w: await sha256hex(material.w) });
    await call(`/api/vault/${material.vid}`, { method: "POST", headers: JSON_HEADERS, body });
  }

  auth(write) {
    return { authorization: `Bearer ${write ? this.cap.w : this.cap.r}` };
  }

  aad(path) {
    return te.encode(`${this.vid}/${path}`);
  }

  async loadIndex() {
    const res = await call(`/api/vault/${this.vid}/index`, { headers: this.auth(false) });
    if (res.status === 204) return emptyIndex();
    const plain = await unseal(this.key, await res.arrayBuffer(), this.aad("index"));
    const index = JSON.parse(td.decode(plain));
    if (!Array.isArray(index.items)) throw new ApiError("bad-index", 0);
    return index;
  }

  async saveIndex(index) {
    const body = await seal(this.key, te.encode(JSON.stringify(index)), this.aad("index"));
    await call(`/api/vault/${this.vid}/index`, {
      method: "PUT",
      headers: { ...this.auth(true), ...BIN_HEADERS },
      body,
    });
  }

  // Read the freshest index, change it, write it back.
  async mutate(change) {
    const index = await this.loadIndex();
    change(index);
    index.updated = Date.now();
    await this.saveIndex(index);
    return index;
  }

  async loadFile(fid) {
    const res = await call(`/api/vault/${this.vid}/f/${fid}`, { headers: this.auth(false) });
    return unseal(this.key, await res.arrayBuffer(), this.aad(`f/${fid}`));
  }

  async saveFile(fid, bytes) {
    const body = await seal(this.key, bytes, this.aad(`f/${fid}`));
    await call(`/api/vault/${this.vid}/f/${fid}`, {
      method: "PUT",
      headers: { ...this.auth(true), ...BIN_HEADERS },
      body,
    });
  }

  async deleteFile(fid) {
    await call(`/api/vault/${this.vid}/f/${fid}`, { method: "DELETE", headers: this.auth(true) });
  }

  async destroy() {
    await call(`/api/vault/${this.vid}`, { method: "DELETE", headers: this.auth(true) });
  }
}

export function errorText(err) {
  const code = err && err.code;
  if (code === "network") return "Нет связи с сервером. Проверь интернет.";
  if (code === "no-vault") return "Архив не найден на сервере.";
  if (code === "auth") return "Ключ не подходит к этому архиву.";
  if (code === "too-big") return "Файл слишком большой: максимум 4 МБ.";
  if (code === "too-many-files") return "В архиве слишком много файлов.";
  if (code === "too-many-vaults") return "На сайте создано слишком много архивов.";
  if (code === "used") return "Этот код уже использован. Дождись нового.";
  if (err && err.name === "OperationError") return "Не удалось расшифровать данные.";
  return "Что-то пошло не так. Попробуй ещё раз.";
}
