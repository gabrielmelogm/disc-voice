/** The noxxie "x": two code chevrons that meet in the middle. Ink and brand text follow the color scheme. */
export function NoxxieMark({ className = "size-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 100 100" fill="none" strokeWidth="16" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <polyline points="22,22 50,50 22,78" className="mark-left" />
      <polyline points="78,22 50,50 78,78" className="mark-right" />
    </svg>
  );
}

/** "noxxie" with the second x in the brand color. */
export function Wordmark({ className = "" }: { className?: string }) {
  return (
    <span className={`font-bold tracking-tight ${className}`} aria-label="noxxie">
      <span aria-hidden="true">nox<span className="text-brand-text">x</span>ie</span>
    </span>
  );
}

/** The app icon: the mark on a dark rounded square, the same in both color schemes. */
export function AppIcon({ className = "size-12" }: { className?: string }) {
  return (
    <span className={`grid place-items-center rounded-[28%] bg-[#1b1b1b] ring-1 ring-white/10 ${className}`} aria-hidden="true">
      <svg viewBox="0 0 100 100" fill="none" strokeWidth="16" strokeLinecap="round" strokeLinejoin="round" className="size-[58%]">
        <polyline points="22,22 50,50 22,78" stroke="#ffffff" />
        <polyline points="78,22 50,50 78,78" stroke="#d4f542" />
      </svg>
    </span>
  );
}
