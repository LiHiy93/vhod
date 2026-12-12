// Encrypted vault storage.
// Layout in the "vault" store:
//   <vid>/meta        {r, w, t}  SHA-256 hex of the read and write tokens
//   <vid>/index       ciphertext of the item list
//   <vid>/f/<fid>     ciphertext of one file
// Tokens are derived on the phone from the vault key; the server only keeps
// their hashes, so it can check access without being able to decrypt anything.
import { getStore } from "@netlify/blobs";
import { bearer, bytes, empty, envNumber, fail, isB64url, json, safeEqual, sha256hex } from "../lib/util.mts";

const MAX_INDEX = 2 * 1024 * 1024;
const MAX_FILE = 4 * 1024 * 1024 + 4096; // 4 MB plaintext + IV/tag headroom
const HEX64 = /^[0-9a-f]{64}$/;

const vaultStore = () => getStore({ name: "vault", consistency: "strong" });

type Meta = { r: string; w: string; t: number };

async function readBody(req: Request, limit: number): Promise<ArrayBuffer | null> {
  const declared = Number(req.headers.get("content-length") || "0");
  if (declared > limit) return null;
  const data = await req.arrayBuffer();
  return data.byteLength > limit ? null : data;
}

async function allowed(req: Request, meta: Meta, need: "r" | "w"): Promise<boolean> {
  const token = bearer(req);
  if (!token) return false;
  return safeEqual(await sha256hex(token), meta[need]);
}

export default async (req: Request) => {
  const path = new URL(req.url).pathname.replace(/^\/api\/vault\/?/, "");
  const parts = path.split("/").filter(Boolean);
  const vid = parts[0];
  if (!isB64url(vid, 22, 22)) return fail(400, "bad-vault");

  const store = vaultStore();
  const method = req.method;

  // Create a vault: POST /api/vault/<vid>  {r, w}
  if (parts.length === 1 && method === "POST") {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return fail(400, "bad-json");
    }
    if (!HEX64.test(body?.r || "") || !HEX64.test(body?.w || "")) return fail(400, "bad-input");
    if (await store.get(`${vid}/meta`)) return fail(409, "exists");
    const { directories } = await store.list({ directories: true });
    if (directories.length >= envNumber("MAX_VAULTS", 20)) return fail(507, "too-many-vaults");
    const meta: Meta = { r: body.r, w: body.w, t: Date.now() };
    await store.setJSON(`${vid}/meta`, meta);
    return json({ ok: true }, 201);
  }

  const meta = (await store.get(`${vid}/meta`, { type: "json" })) as Meta | null;
  if (!meta) return fail(404, "no-vault");

  // Delete the whole vault: DELETE /api/vault/<vid>
  if (parts.length === 1 && method === "DELETE") {
    if (!(await allowed(req, meta, "w"))) return fail(401, "auth");
    const { blobs } = await store.list({ prefix: `${vid}/` });
    for (const blob of blobs) if (blob.key !== `${vid}/meta`) await store.delete(blob.key);
    await store.delete(`${vid}/meta`);
    return json({ ok: true });
  }

  // Item list: GET|PUT /api/vault/<vid>/index
  if (parts.length === 2 && parts[1] === "index") {
    if (method === "GET") {
      if (!(await allowed(req, meta, "r"))) return fail(401, "auth");
      const data = await store.get(`${vid}/index`, { type: "arrayBuffer" });
      return data ? bytes(data) : empty(204);
    }
    if (method === "PUT") {
      if (!(await allowed(req, meta, "w"))) return fail(401, "auth");
      const data = await readBody(req, MAX_INDEX);
      if (!data || data.byteLength < 28) return fail(413, "too-big");
      await store.set(`${vid}/index`, data);
      return json({ ok: true });
    }
  }

  // Files: GET|PUT|DELETE /api/vault/<vid>/f/<fid>
  if (parts.length === 3 && parts[1] === "f" && isB64url(parts[2], 16, 32)) {
    const key = `${vid}/f/${parts[2]}`;
    if (method === "GET") {
      if (!(await allowed(req, meta, "r"))) return fail(401, "auth");
      const data = await store.get(key, { type: "arrayBuffer" });
      return data ? bytes(data) : fail(404, "no-file");
    }
    if (method === "PUT") {
      if (!(await allowed(req, meta, "w"))) return fail(401, "auth");
      const data = await readBody(req, MAX_FILE);
      if (!data || data.byteLength < 28) return fail(413, "too-big");
      if (!(await store.getMetadata(key))) {
        const { blobs } = await store.list({ prefix: `${vid}/f/` });
        if (blobs.length >= envNumber("MAX_FILES", 500)) return fail(507, "too-many-files");
      }
      await store.set(key, data);
      return json({ ok: true });
    }
    if (method === "DELETE") {
      if (!(await allowed(req, meta, "w"))) return fail(401, "auth");
      await store.delete(key);
      return json({ ok: true });
    }
  }

  return fail(404, "route");
};

export const config = {
  path: "/api/vault/*",
  method: ["GET", "POST", "PUT", "DELETE"],
};
