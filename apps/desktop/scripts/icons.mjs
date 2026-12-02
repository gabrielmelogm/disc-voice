// Generates the app icons from src-tauri/icons/source.svg: the files Tauri
// bundles (tauri.conf.json > bundle.icon) and public/app-icon.png (favicon).
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL("..", import.meta.url));
const icons = join(here, "src-tauri", "icons");
const out = mkdtempSync(join(tmpdir(), "noxxie-icons-"));
try {
  execFileSync("npx", ["tauri", "icon", join(icons, "source.svg"), "-o", out], { cwd: here, stdio: "inherit", shell: process.platform === "win32" });
  for (const file of ["32x32.png", "128x128.png", "128x128@2x.png", "icon.ico", "icon.icns"]) copyFileSync(join(out, file), join(icons, file));
  copyFileSync(join(out, "icon.png"), join(here, "..", "..", "public", "app-icon.png"));
  copyFileSync(join(out, "128x128@2x.png"), join(here, "..", "website", "src", "app", "icon.png"));
  copyFileSync(join(out, "ios", "AppIcon-60x60@3x.png"), join(here, "..", "website", "src", "app", "apple-icon.png"));
} finally {
  rmSync(out, { recursive: true, force: true });
}
