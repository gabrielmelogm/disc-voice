import type { CSSProperties } from "react";
import { AppIcon, NoxxieMark, Wordmark } from "./Brand";

const z = (depth: number) => ({ "--z": depth }) as CSSProperties;

const PEOPLE = [
  { name: "Levi", speaking: true },
  { name: "Rafa", speaking: false },
  { name: "Judah", speaking: true },
  { name: "Davi", speaking: false },
];

function Avatar({ name, size = "size-7", accent = false }: { name: string; size?: string; accent?: boolean }) {
  return (
    <span className={`grid ${size} shrink-0 place-items-center rounded-full text-[0.65rem] font-bold ${accent ? "bg-brand text-on-brand" : "bg-fill text-ink"}`}>
      {name[0]}
    </span>
  );
}

function Equalizer({ bars = 5, className = "" }: { bars?: number; className?: string }) {
  return (
    <span className={`flex h-4 items-center gap-[3px] ${className}`} aria-hidden="true">
      {Array.from({ length: bars }, (_, i) => (
        <span key={i} className="animate-eq h-full w-[3px] origin-center rounded-full bg-current" style={{ animationDelay: `${i * -0.17}s` }} />
      ))}
    </span>
  );
}

/** A stylized noxxie window floating in 3D, with UI pieces at different depths. */
export function AppMockup() {
  return (
    <div className="scene relative mx-auto w-full max-w-[640px] select-none" aria-hidden="true">
      <div className="stage relative">
        {/* Glow behind the window */}
        <div className="layer absolute -inset-10 rounded-[3rem] bg-glow/10 blur-3xl" style={z(-120)} />

        {/* App window */}
        <div className="layer relative flex aspect-[16/11] overflow-hidden rounded-2xl border border-line bg-surface shadow-[0_40px_120px_-30px_rgb(0_0_0/0.6)]" style={z(0)}>
          {/* Channels */}
          <div className="flex w-32 flex-col gap-1 border-r border-line bg-surface p-3 text-[0.7rem] sm:w-40">
            <p className="mb-2 flex items-center gap-1.5 text-[0.8rem]"><NoxxieMark className="size-3" /><Wordmark /></p>
            <p className="mb-1 font-extrabold text-ink">Os Amigos</p>
            <p className="text-ink-subtle"># geral</p>
            <p className="text-ink-subtle"># memes</p>
            <p className="mt-2 rounded-md bg-fill px-1.5 py-1 font-semibold text-ink">🔊 Sala de voz</p>
            <div className="ml-2 flex flex-col gap-1.5 pt-1">
              {PEOPLE.map(person => (
                <span key={person.name} className="flex items-center gap-1.5 text-ink-muted">
                  <Avatar name={person.name} size="size-4" />
                  {person.name}
                  {person.speaking && <Equalizer bars={3} className="ml-auto h-2.5 text-brand-text" />}
                </span>
              ))}
            </div>
            <p className="mt-2 text-ink-subtle">🔊 Jogatina</p>
          </div>

          {/* Call: dark in both color schemes, like video in the app */}
          <div className="flex flex-1 flex-col bg-video-bg p-2.5 sm:p-3">
            <div className="grid flex-1 grid-cols-3 grid-rows-2 gap-2">
              <div className="relative col-span-2 row-span-2 overflow-hidden rounded-lg bg-video-surface p-3">
                <div className="flex gap-1.5">
                  <span className="size-1.5 rounded-full bg-danger" />
                  <span className="size-1.5 rounded-full bg-idle" />
                  <span className="size-1.5 rounded-full bg-online" />
                </div>
                <div className="mt-3 flex flex-col gap-1.5">
                  {[70, 45, 85, 30, 60, 50, 75].map((width, i) => (
                    <span key={i} className={`h-1.5 rounded-full ${i % 3 === 0 ? "bg-brand/80" : "bg-white/15"}`} style={{ width: `${width}%`, marginLeft: `${(i % 3) * 8}%` }} />
                  ))}
                </div>
                <span className="absolute bottom-2 left-2 rounded bg-black/50 px-1.5 py-0.5 text-[0.6rem] font-semibold text-white">Gabriel · tela</span>
              </div>
              {PEOPLE.slice(0, 2).map(person => (
                <div key={person.name} className={`relative grid place-items-center rounded-lg bg-[#262626] ${person.speaking ? "ring-2 ring-brand" : ""}`}>
                  <span className="grid size-8 place-items-center rounded-full bg-[#333333] text-xs font-bold text-white sm:size-10">{person.name[0]}</span>
                  <span className="absolute bottom-1.5 left-1.5 text-[0.55rem] font-semibold text-white/80">{person.name}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Floating notification */}
        <div className="layer absolute -right-3 -top-6 sm:-right-10" style={z(140)}>
          <div className="animate-float flex items-center gap-3 rounded-2xl border border-line bg-surface-raised/95 px-4 py-3 shadow-2xl backdrop-blur">
            <Avatar name="Gabriel" size="size-9" accent />
            <div className="text-xs">
              <p className="font-bold text-ink">Gabriel entrou na sala</p>
              <p className="text-ink-subtle">Sala de voz · agora</p>
            </div>
          </div>
        </div>

        {/* Floating screen share pill */}
        <div className="layer absolute -left-4 top-1/3 sm:-left-12" style={z(180)}>
          <div className="animate-float flex items-center gap-2 rounded-full bg-brand px-4 py-2 text-xs font-bold text-on-brand shadow-[0_18px_40px_-12px_color-mix(in_srgb,var(--color-glow)_60%,transparent)] [animation-delay:-2.5s]">
            <span className="size-2 rounded-full bg-on-brand" />
            Compartilhando tela
          </div>
        </div>

        {/* Floating call controls */}
        <div className="layer absolute -bottom-7 left-1/2 -translate-x-1/2" style={z(100)}>
          <div className="animate-float flex items-center gap-2 rounded-2xl border border-line bg-surface-raised/95 p-2 shadow-2xl backdrop-blur [animation-delay:-4s]">
            <span className="grid size-9 place-items-center rounded-xl bg-brand-soft text-brand-text"><Equalizer bars={4} /></span>
            <span className="grid size-9 place-items-center rounded-xl bg-fill text-ink">
              <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="5" width="18" height="12" rx="2" /><path d="M8 21h8M12 17v4" /></svg>
            </span>
            <span className="grid size-9 place-items-center rounded-xl bg-danger text-white">
              <svg viewBox="0 0 24 24" className="size-4" fill="currentColor"><path d="M12 9c-3.5 0-6.6 1.2-8.7 3.1-.4.4-.4 1 0 1.4l1.6 1.6c.4.4 1 .4 1.4.1l2-1.5c.3-.2.4-.5.4-.8V11c1-.3 2.1-.5 3.3-.5s2.3.2 3.3.5v1.9c0 .3.1.6.4.8l2 1.5c.4.3 1 .3 1.4-.1l1.6-1.6c.4-.4.4-1 0-1.4C18.6 10.2 15.5 9 12 9z" /></svg>
            </span>
          </div>
        </div>

        {/* App icon beside the window */}
        <div className="layer absolute -bottom-10 -right-6 hidden sm:block" style={z(60)}>
          <AppIcon className="size-14 shadow-2xl" />
        </div>
      </div>
    </div>
  );
}
