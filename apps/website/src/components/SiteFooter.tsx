import Link from "next/link";
import { NoxxieMark, Wordmark } from "@/components/Brand";

const LINKS = [
  { href: "/privacy", label: "Privacidade" },
  { href: "/terms", label: "Termos" },
];

export function SiteFooter() {
  return (
    <footer className="border-t border-line/60">
      <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-4 py-8 text-sm text-ink-subtle sm:flex-row sm:px-6">
        <Link href="/" className="flex items-center gap-2 text-ink-muted">
          <NoxxieMark className="size-4" />
          <Wordmark />
        </Link>
        <nav aria-label="Links do rodapé" className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 font-semibold">
          {LINKS.map(link => (
            <Link key={link.href} href={link.href} className="transition-colors hover:text-ink">
              {link.label}
            </Link>
          ))}
          <a href="https://github.com/gabrielmelogm/noxxie" target="_blank" rel="noopener noreferrer" className="transition-colors hover:text-ink">
            GitHub
          </a>
        </nav>
      </div>
    </footer>
  );
}
