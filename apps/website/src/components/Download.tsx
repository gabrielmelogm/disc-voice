"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { PACKAGES, PLATFORMS, PLATFORM_ORDER, readVisitor, type Platform, type Visitor } from "@/lib/platform";
import { ChevronIcon, PackageDrawer, useEscape } from "./LinuxPackages";
import { PlatformIcon } from "./PlatformIcon";
import { TiltCard } from "./TiltCard";

const noChanges = () => () => {};

/** The visitor's system; "unknown" while rendering on the server. */
export function useVisitor(): Visitor {
  return useSyncExternalStore(noChanges, readVisitor, () => "unknown");
}

/** Platforms whose button opens a drawer of packages (Linux formats, Mac processors). */
type DrawerPlatform = "linux" | "mac";
const hasDrawer = (platform: Platform): platform is DrawerPlatform => PACKAGES[platform] !== undefined;

function DownloadIcon({ className = "size-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" />
    </svg>
  );
}

/** "Alpha" tag; nothing for stable platforms. */
function StatusBadge({ platform, className = "" }: { platform: Platform; className?: string }) {
  if (PLATFORMS[platform].status === "stable") return null;
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[0.65rem] font-bold uppercase tracking-wider ${className || "bg-warning-soft text-warning-text"}`}>
      Alpha
    </span>
  );
}

/** The hero call to action: one big button for the detected platform. */
export function HeroDownload() {
  const visitor = useVisitor();
  const detected = visitor !== "mobile" && visitor !== "unknown" ? visitor : null;
  const others = PLATFORM_ORDER.filter(platform => platform !== detected);
  // One drawer open at a time.
  const [openDrawer, setOpenDrawer] = useState<DrawerPlatform | null>(null);
  const closeDrawer = useCallback(() => setOpenDrawer(null), []);
  useEscape(openDrawer !== null, closeDrawer);
  const toggle = (platform: DrawerPlatform) => setOpenDrawer(open => (open === platform ? null : platform));
  // Under the detected platform's button, or under the "Também disponível" row
  // (where -mt-5 cancels the column gap while closed).
  const drawer = (platform: DrawerPlatform, className: string) => (
    <PackageDrawer
      key={platform}
      id={`hero-${platform}-packages`}
      open={openDrawer === platform}
      packages={PACKAGES[platform]!}
      className={className}
    />
  );

  return (
    <div className="flex flex-col items-center gap-5 lg:items-start">
      {detected && hasDrawer(detected) ? (
        <div className="flex w-full max-w-md flex-col items-center lg:items-start">
          <button
            type="button"
            aria-expanded={openDrawer === detected}
            aria-controls={`hero-${detected}-packages`}
            onClick={() => toggle(detected)}
            className="btn-3d group inline-flex items-center gap-4 rounded-2xl px-7 py-4 text-on-brand sm:px-9 sm:py-5"
          >
            <PlatformIcon platform={detected} className="size-8 shrink-0" />
            <span className="flex flex-col text-left">
              <span className="flex items-center gap-2 text-lg font-extrabold leading-tight sm:text-xl">
                Baixar para {PLATFORMS[detected].name}
                <StatusBadge platform={detected} className="bg-on-brand/15 text-on-brand" />
              </span>
              <span className="text-sm font-medium text-on-brand/70">{PLATFORMS[detected].detail}</span>
            </span>
            <ChevronIcon open={openDrawer === detected} className="ml-2 size-6" />
          </button>
          {drawer(detected, "max-w-md")}
        </div>
      ) : detected ? (
        <a href={PLATFORMS[detected].href} className="btn-3d group inline-flex items-center gap-4 rounded-2xl px-7 py-4 text-on-brand sm:px-9 sm:py-5">
          <PlatformIcon platform={detected} className="size-8 shrink-0" />
          <span className="flex flex-col text-left">
            <span className="flex items-center gap-2 text-lg font-extrabold leading-tight sm:text-xl">
              Baixar para {PLATFORMS[detected].name}
              <StatusBadge platform={detected} className="bg-on-brand/15 text-on-brand" />
            </span>
            <span className="text-sm font-medium text-on-brand/70">{PLATFORMS[detected].detail}</span>
          </span>
          <DownloadIcon className="ml-2 size-6 shrink-0 transition-transform group-hover:translate-y-0.5" />
        </a>
      ) : (
        <a href="#download" className="btn-3d group inline-flex items-center gap-3 rounded-2xl px-8 py-5 text-lg font-extrabold text-on-brand sm:text-xl">
          <DownloadIcon className="size-6" />
          Baixar o noxxie
        </a>
      )}

      {visitor === "mobile" && (
        <p className="max-w-sm text-center text-sm text-ink-muted lg:text-left">
          O noxxie é um app para computador. Abra esta página no seu PC para baixar.
        </p>
      )}

      <p className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-sm text-ink-subtle lg:justify-start">
        <span>{detected ? "Também disponível para" : "Disponível para"}</span>
        {others.map(platform => hasDrawer(platform) ? (
          <button
            key={platform}
            type="button"
            aria-expanded={openDrawer === platform}
            aria-controls={`hero-${platform}-packages`}
            onClick={() => toggle(platform)}
            className="inline-flex items-center gap-1.5 font-semibold text-ink-muted transition-colors hover:text-brand-text"
          >
            <PlatformIcon platform={platform} className="size-4" />
            {PLATFORMS[platform].name}
            <StatusBadge platform={platform} />
            <ChevronIcon open={openDrawer === platform} className="size-4" />
          </button>
        ) : (
          <a key={platform} href={PLATFORMS[platform].href} className="inline-flex items-center gap-1.5 font-semibold text-ink-muted transition-colors hover:text-brand-text">
            <PlatformIcon platform={platform} className="size-4" />
            {PLATFORMS[platform].name}
            <StatusBadge platform={platform} />
          </a>
        ))}
      </p>
      {others.filter(hasDrawer).map(platform => drawer(platform, "-mt-5 max-w-md"))}
    </div>
  );
}

function PlatformCard({ platform, detected }: { platform: Platform; detected: boolean }) {
  const { name, detail, href } = PLATFORMS[platform];
  const packages = PACKAGES[platform];
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  useEscape(open, close);
  const buttonClass = `pop mt-7 inline-flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3.5 font-bold [--pop:40px] ${detected
    ? "btn-3d text-on-brand"
    : "bg-fill text-ink transition-colors hover:bg-fill-hover"}`;
  return (
    <TiltCard
      max={detected ? 8 : 12}
      className={`flex flex-col items-center rounded-3xl border p-8 text-center ${detected
        ? "border-brand-text/60 bg-surface shadow-[0_30px_80px_-30px_color-mix(in_srgb,var(--color-glow)_45%,transparent)] md:-translate-y-4 lg:scale-105"
        : "border-line bg-surface/80 hover:border-fill-hover"}`}
    >
      {detected && (
        <span className="pop absolute -top-3.5 rounded-full bg-brand px-3.5 py-1 text-xs font-bold tracking-wide text-on-brand shadow-lg [--pop:60px]">
          Detectamos seu sistema
        </span>
      )}
      <div className={`pop mb-5 grid size-20 place-items-center rounded-2xl [--pop:50px] ${detected
        ? "bg-brand text-on-brand shadow-[0_14px_30px_-10px_color-mix(in_srgb,var(--color-glow)_55%,transparent)]"
        : "bg-fill text-ink"}`}>
        <PlatformIcon platform={platform} className="size-10" />
      </div>
      <h3 className="pop flex items-center gap-2 text-2xl font-extrabold [--pop:30px]">
        {name}
        <StatusBadge platform={platform} />
      </h3>
      <p className="pop mt-1 text-sm text-ink-subtle [--pop:20px]">{detail}</p>
      {packages ? (
        <>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={`card-${platform}-packages`}
            onClick={() => setOpen(value => !value)}
            className={buttonClass}
          >
            <DownloadIcon />
            Baixar
            <span className="sr-only"> para {name}</span>
            <ChevronIcon open={open} className="size-4" />
          </button>
          <PackageDrawer id={`card-${platform}-packages`} open={open} packages={packages} compact />
        </>
      ) : (
        <a
          href={href}
          className={buttonClass}
        >
          <DownloadIcon />
          Baixar
          <span className="sr-only"> para {name}</span>
        </a>
      )}
    </TiltCard>
  );
}

/** One card per platform; the visitor's own system stands out. */
export function DownloadCards() {
  const visitor = useVisitor();
  return (
    // items-start: a card with a drawer grows when it opens, the others stay put.
    <div className="grid items-start gap-6 md:grid-cols-3 md:gap-8">
      {PLATFORM_ORDER.map(platform => (
        <PlatformCard key={platform} platform={platform} detected={platform === visitor} />
      ))}
    </div>
  );
}
