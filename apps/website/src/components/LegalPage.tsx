import Link from "next/link";
import type { ReactNode } from "react";
import { NoxxieMark, Wordmark } from "@/components/Brand";
import { SiteFooter } from "@/components/SiteFooter";

/** Contact for privacy requests and questions about the terms. */
export const LEGAL_CONTACT = "dev.gabrielmelo@gmail.com";

export type LegalSection = { id: string; title: string; body: ReactNode };

/** Static layout shared by the privacy policy and the terms of service. */
export function LegalPage({
  title,
  intro,
  updated,
  sections,
}: {
  title: string;
  intro: ReactNode;
  updated: string;
  sections: LegalSection[];
}) {
  return (
    <>
      <header className="sticky top-0 z-50 border-b border-line/70 bg-page/75 backdrop-blur-xl">
        <nav className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link href="/" className="flex items-center gap-2.5 text-xl">
            <NoxxieMark className="size-6" />
            <Wordmark />
            <span className="rounded-md bg-brand-soft px-1.5 py-0.5 text-[0.6rem] font-bold uppercase tracking-wider text-brand-text">Beta</span>
          </Link>
          <Link href="/#download" className="rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-on-brand transition-colors hover:bg-brand-hover">
            Baixar
          </Link>
        </nav>
      </header>

      <main className="mx-auto max-w-3xl px-4 pb-24 pt-14 sm:px-6">
        <p className="text-sm font-bold uppercase tracking-[0.2em] text-brand-text">Legal</p>
        <h1 className="mt-3 text-4xl font-extrabold tracking-tight sm:text-5xl">{title}</h1>
        <p className="mt-3 text-sm text-ink-subtle">Última atualização: {updated}</p>
        <div className="mt-6 text-lg leading-relaxed text-ink-muted">{intro}</div>

        <nav aria-label="Nesta página" className="mt-10 rounded-3xl border border-line bg-surface/80 p-6">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-ink-subtle">Nesta página</p>
          <ol className="mt-4 grid gap-x-6 gap-y-2 text-sm font-semibold sm:grid-cols-2">
            {sections.map((section, i) => (
              <li key={section.id}>
                <a href={`#${section.id}`} className="text-ink-muted transition-colors hover:text-brand-text">
                  {i + 1}. {section.title}
                </a>
              </li>
            ))}
          </ol>
        </nav>

        <div className="mt-14 flex flex-col gap-12">
          {sections.map((section, i) => (
            <section key={section.id} id={section.id} className="scroll-mt-24">
              <h2 className="text-2xl font-extrabold tracking-tight">
                <span className="text-brand-text">{i + 1}.</span> {section.title}
              </h2>
              <div className="legal-prose mt-4">{section.body}</div>
            </section>
          ))}
        </div>
      </main>

      <SiteFooter />
    </>
  );
}

/** Mail link to the legal contact. */
export function ContactLink() {
  return <a href={`mailto:${LEGAL_CONTACT}`}>{LEGAL_CONTACT}</a>;
}
