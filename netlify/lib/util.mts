// Shared helpers for vhod functions. The server never sees plaintext:
// it only stores ciphertext and SHA-256 hashes of access tokens.

const B64URL = /^[A-Za-z0-9_-]+$/;

export function isB64url(value: unknown, min: number, max: number): value is string {
  return typeof value === "string" && value.length >= min && value.length <= max && B64URL.test(value);
}

const NO_STORE = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...NO_STORE, "content-type": "application/json; charset=utf-8" },
  });
}

export function fail(status: number, error: string): Response {
  return json({ error }, status);
}

export function bytes(data: ArrayBuffer, status = 200): Response {
  return new Response(data, {
    status,
    headers: { ...NO_STORE, "content-type": "application/octet-stream" },
  });
}

export function empty(status = 204): Response {
  return new Response(null, { status, headers: NO_STORE });
}

export async function sha256hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function safeEqual(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function bearer(req: Request): string | null {
  const header = req.headers.get("authorization") || "";
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(header);
  return match ? match[1] : null;
}

export function envNumber(name: string, fallback: number): number {
  try {
    const raw = Netlify.env.get(name);
    const value = raw ? Number(raw) : NaN;
    return Number.isFinite(value) && value > 0 ? value : fallback;
  } catch {
    return fallback;
  }
}
