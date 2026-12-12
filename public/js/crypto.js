// All cryptography runs in the browser (WebCrypto). The server only ever
// receives ciphertext and SHA-256 hashes of access tokens.
//
// Vault key K (32 random bytes) lives only on the phone. From it:
//   vid  — vault id (public, used in URLs)
//   ek   — AES-256-GCM key for the index and files
//   r, w — read / write tokens (server stores only their hashes)
// A computer receives {vid, ek, r[, w]} — never K itself.

export const te = new TextEncoder();
export const td = new TextDecoder();
const subtle = crypto.subtle;

export function rand(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function b64u(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64u(str) {
  const s = str.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(s + "===".slice((s.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export async function sha256hex(text) {
  return hex(new Uint8Array(await subtle.digest("SHA-256", te.encode(text))));
}

async function hkdf(ikm, salt, info, length = 32) {
  const key = await subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8);
  return new Uint8Array(bits);
}

const SALT = te.encode("vhod/v1");

export async function vaultMaterial(K) {
  const [id, ek, r, w] = await Promise.all(
    ["id", "enc", "read", "write"].map((label) => hkdf(K, SALT, te.encode(label))),
  );
  return { vid: b64u(id.slice(0, 16)), ek, r: b64u(r), w: b64u(w) };
}

export function aesKey(raw) {
  return subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

// Output: 12-byte IV || ciphertext+tag. `aad` binds the ciphertext to its place.
export async function seal(key, data, aad) {
  const iv = rand(12);
  const ct = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, key, data);
  return concat(iv, new Uint8Array(ct));
}

export async function unseal(key, sealed, aad) {
  const b = new Uint8Array(sealed);
  const pt = await subtle.decrypt({ name: "AES-GCM", iv: b.slice(0, 12), additionalData: aad }, key, b.slice(12));
  return new Uint8Array(pt);
}

// Capability handed to a computer: version, flags, vid, ek, r, [w].
export function packCap(m, canWrite) {
  const parts = [Uint8Array.of(1, canWrite ? 1 : 0), unb64u(m.vid), m.ek, unb64u(m.r)];
  if (canWrite) parts.push(unb64u(m.w));
  return concat(...parts);
}

export function unpackCap(b) {
  if (b[0] !== 1) throw new Error("cap-version");
  const canWrite = (b[1] & 1) === 1;
  if (b.length !== (canWrite ? 114 : 82)) throw new Error("cap-length");
  return {
    vid: b64u(b.slice(2, 18)),
    ek: b.slice(18, 50),
    r: b64u(b.slice(50, 82)),
    w: canWrite ? b64u(b.slice(82, 114)) : null,
  };
}

// ---- One-time ECDH (P-256) for the QR handshake ----

export async function ecdhPair() {
  const kp = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const pub = new Uint8Array(await subtle.exportKey("raw", kp.publicKey));
  return { priv: kp.privateKey, pub };
}

export async function relayKey(priv, peerPub, sidBytes, desktopPub, phonePub) {
  const peer = await subtle.importKey("raw", peerPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: peer }, priv, 256));
  const raw = await hkdf(shared, sidBytes, concat(te.encode("vhod/relay"), desktopPub, phonePub));
  return aesKey(raw);
}

// Compressed points keep the QR small (33 bytes instead of 65).
export function compressPub(raw65) {
  const out = new Uint8Array(33);
  out[0] = 2 | (raw65[64] & 1);
  out.set(raw65.slice(1, 33), 1);
  return out;
}

const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;

function modpow(base, exp, mod) {
  let result = 1n;
  base %= mod;
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % mod;
    base = (base * base) % mod;
    exp >>= 1n;
  }
  return result;
}

export function decompressPub(c) {
  if (c.length !== 33 || (c[0] !== 2 && c[0] !== 3)) throw new Error("bad-point");
  const x = BigInt("0x" + hex(c.slice(1)));
  if (x >= P) throw new Error("bad-point");
  const rhs = (((x * x * x - 3n * x + B) % P) + P) % P;
  let y = modpow(rhs, (P + 1n) / 4n, P);
  if ((y * y) % P !== rhs) throw new Error("bad-point");
  if ((y & 1n) !== BigInt(c[0] & 1)) y = P - y;
  const yHex = y.toString(16).padStart(64, "0");
  const yBytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) yBytes[i] = parseInt(yHex.slice(i * 2, i * 2 + 2), 16);
  return concat(Uint8Array.of(4), c.slice(1), yBytes);
}

// ---- Recovery code: K + 3-byte checksum, base32, 14 groups of 4 ----

const A32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export async function keyToCode(K) {
  const sum = new Uint8Array(await subtle.digest("SHA-256", K)).slice(0, 3);
  const data = concat(K, sum);
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of data) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += A32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out.match(/.{4}/g).join(" ");
}

export async function codeToKey(code) {
  const clean = code.toUpperCase().replace(/0/g, "O").replace(/1/g, "I").replace(/8/g, "B").replace(/[^A-Z2-7]/g, "");
  if (clean.length !== 56) return null;
  const out = new Uint8Array(35);
  let bits = 0;
  let value = 0;
  let o = 0;
  for (const ch of clean) {
    value = (value << 5) | A32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out[o++] = (value >>> (bits - 8)) & 255;
      bits -= 8;
    }
  }
  const K = out.slice(0, 32);
  const sum = new Uint8Array(await subtle.digest("SHA-256", K)).slice(0, 3);
  return sum.every((b, i) => b === out[32 + i]) ? K : null;
}
