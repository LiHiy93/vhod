// QR login relay.
// The computer shows a QR with a random session id (sid) and its one-time
// ECDH public key. The phone scans it, encrypts the vault capability to that
// key and POSTs it here. The computer polls GET and picks it up once.
// The relay only ever holds ciphertext it cannot decrypt.
import { getStore } from "@netlify/blobs";
import { fail, isB64url, json } from "../lib/util.mts";

const TTL_MS = 2 * 60 * 1000;
const SID = [16, 16] as const; // 12 random bytes, base64url
const PUB = [87, 87] as const; // uncompressed P-256 point, 65 bytes
const IV = [16, 16] as const; // 12 bytes
const CT = [22, 400] as const;

const relayStore = () => getStore({ name: "relay", consistency: "strong" });

type Entry = { p: string; i: string; c: string; t: number };

export default async (req: Request) => {
  if (req.method === "POST") {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return fail(400, "bad-json");
    }
    const { s, p, i, c } = body || {};
    if (!isB64url(s, ...SID) || !isB64url(p, ...PUB) || !isB64url(i, ...IV) || !isB64url(c, ...CT)) {
      return fail(400, "bad-input");
    }
    const store = relayStore();
    const existing = (await store.get(s, { type: "json" })) as Entry | null;
    if (existing && Date.now() - existing.t < TTL_MS) return fail(409, "used");
    const entry: Entry = { p, i, c, t: Date.now() };
    await store.setJSON(s, entry);
    return json({ ok: true });
  }

  if (req.method === "GET") {
    const sids = (new URL(req.url).searchParams.get("s") || "").split(",").filter(Boolean);
    if (!sids.length || sids.length > 3 || !sids.every((s) => isB64url(s, ...SID))) {
      return fail(400, "bad-input");
    }
    const store = relayStore();
    for (const s of sids) {
      const entry = (await store.get(s, { type: "json" })) as Entry | null;
      if (!entry) continue;
      await store.delete(s);
      if (Date.now() - entry.t > TTL_MS) continue;
      return json({ s, p: entry.p, i: entry.i, c: entry.c });
    }
    return json({ wait: true });
  }

  return fail(405, "method");
};

export const config = {
  path: "/api/relay",
  method: ["GET", "POST"],
};
