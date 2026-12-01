// Downloads the emoji font bundled in the AppImage (src-tauri/appimage/fonts),
// pinned by version and sha256. It is Noto Color Emoji in CBDT (bitmaps): the
// AppImage's WebKitGTK aborts on COLRv1 fonts with a newer host FreeType
// (see src-tauri/appimage/fonts.conf). License: SIL OFL 1.1 (OFL.txt).
// Usage: node scripts/emoji-font.mjs
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "v2.051";
const URL = `https://raw.githubusercontent.com/googlefonts/noto-emoji/${VERSION}/fonts/NotoColorEmoji.ttf`;
const SHA256 = "72a635cb3d2f3524c51620cdde406b217204e8a6a06c6a096ff8ed4b5fd6e27b";

const target = join(
  dirname(fileURLToPath(import.meta.url)),
  "../src-tauri/appimage/fonts/NotoColorEmoji.ttf",
);
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

const current = await readFile(target).catch(() => null);
if (current && sha256(current) === SHA256) process.exit(0);

const response = await fetch(URL);
if (!response.ok) {
  console.error(`Não foi possível baixar a fonte de emoji (${response.status}): ${URL}`);
  process.exit(1);
}
const data = Buffer.from(await response.arrayBuffer());
const actual = sha256(data);
if (actual !== SHA256) {
  console.error(`A fonte de emoji baixada não confere: sha256 ${actual}, esperado ${SHA256}.`);
  process.exit(1);
}
await mkdir(dirname(target), { recursive: true });
await writeFile(`${target}.tmp`, data);
await rename(`${target}.tmp`, target);
console.log(`Noto Color Emoji ${VERSION} salva em ${target}.`);
