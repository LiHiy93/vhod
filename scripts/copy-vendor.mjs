// Copies the jsQR decoder into public/vendor so the phone loads it from our
// own origin (no third-party CDN on the device that holds the key).
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "package.json"));
const source = require.resolve("jsqr"); // package "main" -> dist/jsQR.js (UMD, sets window.jsQR)
mkdirSync(join(root, "public", "vendor"), { recursive: true });
copyFileSync(source, join(root, "public", "vendor", "jsQR.js"));
console.log(`vendor: copied ${source} -> public/vendor/jsQR.js`);
