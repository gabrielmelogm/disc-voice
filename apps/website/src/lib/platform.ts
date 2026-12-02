export type Platform = "windows" | "mac" | "linux";
/** What the visitor runs: a desktop platform, a phone/tablet, or not detected (yet). */
export type Visitor = Platform | "mobile" | "unknown";

export const PLATFORM_ORDER: Platform[] = ["windows", "linux", "mac"];

const RELEASES = "https://github.com/gabrielmelogm/noxxie/releases/latest";

/** Redirects to a signed link for the latest installer (src/app/download/windows/route.ts). */
const WINDOWS_INSTALLER = "/download/windows";

/** stable: ready to download. alpha: downloadable, marked as early version. */
export type PlatformStatus = "stable" | "alpha";

/** Download links. Override them with NEXT_PUBLIC_DOWNLOAD_* at build time. */
export const PLATFORMS: Record<Platform, { name: string; detail: string; href: string; status: PlatformStatus }> = {
  windows: {
    name: "Windows",
    detail: "Windows 10 e 11 · instalador .exe",
    href: process.env.NEXT_PUBLIC_DOWNLOAD_WINDOWS || WINDOWS_INSTALLER,
    status: "stable",
  },
  mac: {
    name: "macOS",
    detail: "Apple Silicon ou Intel · macOS 13+ · .dmg",
    // The Mac button opens MAC_PACKAGES instead of linking here.
    href: process.env.NEXT_PUBLIC_DOWNLOAD_MAC || RELEASES,
    status: "alpha",
  },
  linux: {
    name: "Linux",
    detail: "AppImage, .deb, .rpm ou Flatpak · x86_64",
    // The Linux button opens LINUX_PACKAGES instead of linking here.
    href: process.env.NEXT_PUBLIC_DOWNLOAD_LINUX || RELEASES,
    status: "alpha",
  },
};

/**
 * The Linux packages, each redirecting to a signed link
 * (src/app/download/linux/[format]/route.ts).
 */
export const LINUX_PACKAGES = [
  { id: "appimage", label: "AppImage", ext: ".AppImage", hint: "Qualquer distro · sem instalação", href: "/download/linux/appimage" },
  { id: "deb", label: "Debian / Ubuntu", ext: ".deb", hint: "Ubuntu, Debian, Mint, Pop!_OS", href: "/download/linux/deb" },
  { id: "rpm", label: "Fedora / RHEL", ext: ".rpm", hint: "Fedora, RHEL, openSUSE", href: "/download/linux/rpm" },
  { id: "flatpak", label: "Flatpak", ext: ".flatpak", hint: "Silverblue, Bazzite, SteamOS · isolado", href: "/download/linux/flatpak" },
] as const;

/**
 * The macOS builds, one per processor, each redirecting to a signed link
 * (src/app/download/mac/[arch]/route.ts).
 */
export const MAC_PACKAGES = [
  { id: "aarch64", label: "Apple Silicon", ext: ".dmg", hint: "M1, M2, M3, M4 e mais novos", href: "/download/mac/aarch64" },
  { id: "x64", label: "Intel", ext: ".dmg", hint: "Macs com processador Intel", href: "/download/mac/x64" },
] as const;

/** A downloadable package listed in a PackageDrawer. */
export type Package = { id: string; label: string; ext: string; hint: string; href: string };

/** Platforms whose button opens a drawer of packages instead of a single link. */
export const PACKAGES: Partial<Record<Platform, readonly Package[]>> = {
  linux: LINUX_PACKAGES,
  mac: MAC_PACKAGES,
};

/**
 * Runs in <head> before the first paint and stores the visitor's system in
 * <html data-os>, so the right download is highlighted without a flash.
 * iPadOS reports "Macintosh", so touch support tells it apart from a Mac;
 * Android reports "Linux", so phones are checked first.
 */
export const DETECT_PLATFORM_SCRIPT = `(function(){try{var n=navigator,p=((n.userAgentData&&n.userAgentData.platform)||n.platform||"")+" "+n.userAgent,o="unknown";if(/android|iphone|ipad|ipod|mobile/i.test(p)||(/mac/i.test(p)&&n.maxTouchPoints>1))o="mobile";else if(/win/i.test(p))o="windows";else if(/mac/i.test(p))o="mac";else if(/linux|x11|cros|bsd/i.test(p))o="linux";document.documentElement.dataset.os=o}catch(e){}})();`;

export function readVisitor(): Visitor {
  const os = document.documentElement.dataset.os;
  return os === "windows" || os === "mac" || os === "linux" || os === "mobile" ? os : "unknown";
}
