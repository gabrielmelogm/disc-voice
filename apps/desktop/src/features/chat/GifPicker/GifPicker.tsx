import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Pause, Play, Search, X } from "lucide-react";
import type { Gif, GifChoice, GifPage } from "@noxxie/shared";
import { useT } from "@/i18n";
import { api, ApiError, message } from "@/lib/api";
import { motionSrc, useStillGifs } from "@/lib/motion";
import { chat } from "@/locales/chat";
import { common } from "@/locales/common";
import styles from "./GifPicker.module.css";

/** Waits for a pause in typing before searching. */
const SEARCH_DELAY = 350;
/** Pages loaded at most for one search: past that, a narrower search finds it sooner. */
const MAX_PAGES = 5;

export function gifChoice(gif: Gif): GifChoice {
  return { slug: gif.slug, title: gif.title, url: gif.url, still: gif.still, width: gif.width, height: gif.height };
}

/** Errors from the API in the picker's words. */
function gifError(error: unknown) {
  if (error instanceof ApiError && error.status === 429) return chat.t("gifTooMany");
  if (error instanceof ApiError && error.status === 503) return chat.t("gifUnavailable");
  return message(error);
}

/**
 * An animated image that respects "Sempre reproduzir os GIFs" (and the system's reduced
 * motion): off, it shows its still frame, plays under the pointer and has a play button.
 */
export function GifImage({ url, still, alt, className = "", onError, onOpen, openLabel }: {
  url: string; still?: string | null; alt: string; className?: string; onError?: () => void;
  /** Makes the image a button (e.g. to enlarge it); the play toggle stays separate. */
  onOpen?: () => void; openLabel?: string;
}) {
  const t = useT(chat);
  const reduced = useStillGifs();
  const [playing, setPlaying] = useState(false);
  const [hovered, setHovered] = useState(false);
  const paused = reduced && !!still && !playing && !hovered;
  const image = <img src={motionSrc(url, still, paused)} alt={onOpen ? "" : alt} loading="lazy" referrerPolicy="no-referrer" draggable={false} onError={onError} />;
  return <span className={`${styles.gifImage} ${className}`} onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}>
    {onOpen ? <button type="button" className={styles.gifOpen} aria-label={openLabel || alt} onClick={onOpen}>{image}</button> : image}
    {reduced && still && <button type="button" className={styles.gifPlay} aria-pressed={playing} aria-label={playing ? t("pauseName", { name: alt }) : t("playName", { name: alt })}
      title={playing ? t("pause") : t("play")} onClick={event => { event.stopPropagation(); setPlaying(!playing); }}>
      {playing ? <Pause size={14} /> : <Play size={14} />}
    </button>}
  </span>;
}

/** Klipy's attribution, shown wherever its GIFs are picked. */
export function KlipyAttribution() {
  const t = useT(chat);
  return <span className={styles.klipyAttribution}>{t.rich("klipyAttribution", { klipy: <strong>KLIPY</strong> })}</span>;
}

/**
 * Search and trending GIFs from Klipy, with a preview before using one.
 * `confirmLabel` names the action ("Enviar", "Usar como avatar"...).
 */
/** Trending GIFs change slowly and each request to Klipy costs: reopening the picker reuses them. */
const TRENDING_FOR_MS = 5 * 60_000;
let trending: { at: number; page: GifPage } | null = null;

/** Only in tests. */
export function forgetTrendingGifs() {
  trending = null;
}

export function GifPicker({ onPick, onClose, confirmLabel, className = "", label }: {
  onPick: (gif: GifChoice) => void;
  onClose: () => void;
  confirmLabel?: string;
  className?: string;
  label?: string;
}) {
  const t = useT(chat);
  const reduced = useStillGifs();
  const [query, setQuery] = useState("");
  // Together, so a new search always starts at the first page.
  const [{ search, page }, setRequest] = useState({ search: "", page: 1 });
  const [results, setResults] = useState<Gif[]>([]);
  const [hasNext, setHasNext] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState<Gif | null>(null);
  // Only the GIF under the pointer (or focused) moves: each moving one keeps its frames decoded.
  const [moving, setMoving] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const next = query.trim().split(/\s+/).filter(Boolean).join(" ");
    const timer = window.setTimeout(() => setRequest(current => current.search === next ? current : { search: next, page: 1 }), next ? SEARCH_DELAY : 0);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const first = !search && page === 1;
    if (first && trending && Date.now() - trending.at < TRENDING_FOR_MS) {
      setResults(trending.page.results);
      setHasNext(trending.page.hasNext);
      setError("");
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError("");
    api.gifs(search, page, controller.signal)
      .then(result => {
        if (first) trending = { at: Date.now(), page: result };
        setResults(current => page === 1 ? result.results : [...current, ...result.results.filter(gif => !current.some(c => c.id === gif.id))]);
        setHasNext(result.hasNext);
      })
      .catch(cause => { if (!controller.signal.aborted) setError(gifError(cause)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [search, page, retry]);

  useEffect(() => {
    input.current?.focus();
    const away = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) onClose(); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [onClose]);

  useEffect(() => { if (selected) confirm.current?.focus(); else input.current?.focus(); }, [selected]);

  const empty = !loading && !error && !results.length;
  return <div ref={root} className={`gif-picker ${className}`} role="dialog" aria-label={label ?? t("gifPick")}
    onKeyDown={event => {
      if (event.key !== "Escape") return;
      // Only the picker closes, not a dialog around it.
      event.preventDefault();
      event.stopPropagation();
      if (selected) setSelected(null); else onClose();
    }}>
    {selected ? <div className={styles.gifPreview}>
      <header>
        <button type="button" className="icon-button" aria-label={t("gifBack")} title={common.t("back")} onClick={() => setSelected(null)}><ArrowLeft size={18} /></button>
        <strong title={selected.title}>{selected.title || "GIF"}</strong>
        <button type="button" className="icon-button" aria-label={common.t("close")} title={common.t("close")} onClick={onClose}><X size={18} /></button>
      </header>
      <GifImage url={selected.url} still={selected.still} alt={selected.title || t("gifSelected")} className={styles.gifPreviewImage} />
      <div className="button-row">
        <button ref={confirm} type="button" className="button primary small" onClick={() => onPick(gifChoice(selected))}>{confirmLabel ?? common.t("send")}</button>
        <button type="button" className="button secondary small" onClick={() => setSelected(null)}>{t("gifOther")}</button>
      </div>
    </div> : <>
      <header>
        <label className="gif-search">
          <Search size={16} aria-hidden="true" />
          <span className="sr-only">{t("gifSearch")}</span>
          <input ref={input} type="search" placeholder={t("gifSearch")} maxLength={100} value={query} onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              // The picker sits inside forms (composer, profile): Enter searches now instead of submitting them.
              if (event.key !== "Enter") return;
              event.preventDefault();
              const next = query.trim().split(/\s+/).filter(Boolean).join(" ");
              setRequest(current => current.search === next ? current : { search: next, page: 1 });
            }} />
        </label>
        <button type="button" className="icon-button" aria-label={common.t("close")} title={t("closeEsc")} onClick={onClose}><X size={18} /></button>
      </header>
      <p className="gif-heading">{search ? t("gifResults", { query: search }) : t("gifTrending")}</p>
      <div className={styles.gifResults} aria-busy={loading}>
        {error && <div className="gif-status" role="alert"><p>{error}</p><button type="button" className="link-button" onClick={() => setRetry(n => n + 1)}>{common.t("retry")}</button></div>}
        {empty && <p className="gif-status" role="status">{t("gifNone")}</p>}
        {!!results.length && <ul className={styles.gifGrid}>
          {results.map(gif => <li key={gif.id}>
            <button type="button" className={styles.gifTile} title={gif.title || undefined}
              onPointerEnter={() => setMoving(gif.id)} onPointerLeave={() => setMoving(current => current === gif.id ? null : current)}
              onFocus={() => setMoving(gif.id)} onBlur={() => setMoving(current => current === gif.id ? null : current)} aria-label={gif.title ? t("gifTitled", { title: gif.title }) : t("gifUntitled")} onClick={() => setSelected(gif)}>
              <img src={motionSrc(gif.thumbnail, gif.still, reduced || moving !== gif.id)} alt="" loading="lazy" referrerPolicy="no-referrer" draggable={false} />
            </button>
          </li>)}
        </ul>}
        {loading && <p className="gif-status" role="status">{t("gifLoading")}</p>}
        {hasNext && page < MAX_PAGES && !loading && !error && <button type="button" className={`button secondary small ${styles.gifMore}`} onClick={() => setRequest(current => ({ ...current, page: current.page + 1 }))}>{t("loadMore")}</button>}
      </div>
    </>}
    <footer><KlipyAttribution /></footer>
  </div>;
}
