import { useEffect, useRef, useState } from "react";
import { Cloud, Download, FileText, RefreshCw, Trash2, X } from "lucide-react";
import type { CloudFile, FileGallery } from "@noxxie/shared";
import { formatDate, useT } from "@/i18n";
import { api, mediaUrl, message } from "@/lib/api";
import { downloadFile, isImage } from "@/lib/files";
import { fileSize, MediaViewer, type Media } from "@/features/chat/MessageContent";
import { chat } from "@/locales/chat";
import { common } from "@/locales/common";
import styles from "./FilesDrawer.module.css";

type Filter = "all" | "images" | "other";
const FILTERS = [
  { value: "all", label: "filesAll" },
  { value: "images", label: "filesImages" },
  { value: "other", label: "filesOther" },
] as const satisfies readonly { value: Filter; label: string }[];

function sentAt(value: string) {
  return formatDate(value, { day: "2-digit", month: "short", year: "numeric" });
}

/** The user's files in the cloud, in a drawer: see the space used, download and delete. */
export function FilesDrawer({ onClose }: { onClose: () => void }) {
  const t = useT(chat);
  const ref = useRef<HTMLDialogElement>(null);
  const [gallery, setGallery] = useState<FileGallery | null>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [filter, setFilter] = useState<Filter>("all");
  const [confirming, setConfirming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [viewing, setViewing] = useState<Media | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal?.();
    return () => dialog?.close?.();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    api.files(controller.signal)
      .then(setGallery)
      .catch(cause => { if (!controller.signal.aborted) setError(message(cause)); });
    return () => controller.abort();
  }, [reload]);

  async function remove(file: CloudFile) {
    setDeleting(file.id);
    setError("");
    try {
      await api.deleteFile(file.id);
      setGallery(current => current && { ...current, used: Math.max(0, current.used - file.size), files: current.files.filter(f => f.id !== file.id) });
      setConfirming(null);
    } catch (cause) { setError(message(cause)); }
    finally { setDeleting(null); }
  }

  const files = (gallery?.files || []).filter(file => filter === "all" || (filter === "images") === isImage(file.contentType));
  const used = gallery?.used || 0;
  const quota = gallery?.quota || 1;
  const percent = Math.min(100, (used / quota) * 100);
  return <dialog ref={ref} className={styles.filesDrawer} aria-labelledby="files-title"
    onCancel={event => { event.preventDefault(); if (!viewing) onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <header className={styles.filesDrawerHeader}>
      <span className={styles.filesDrawerIcon}><Cloud size={20} /></span>
      <div><h2 id="files-title">{t("filesTitle")}</h2><p>{t("filesIntro")}</p></div>
      <button type="button" className="icon-button" aria-label={common.t("close")} title={t("closeEsc")} onClick={onClose}><X size={20} /></button>
    </header>

    <section className={styles.filesUsage} aria-label={t("filesSpace")}>
      <div><strong>{fileSize(used)}</strong><span>{t("filesUsedOf", { quota: fileSize(gallery?.quota || 1024 ** 3) })}</span></div>
      <div className={`${styles.usageBar} ${percent >= 90 ? "full" : ""}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)} aria-label={t("filesUsed")}>
        <span style={{ width: `${percent}%` }} />
      </div>
      <small>{t("filesMaxSize", { size: fileSize(gallery?.maxFileSize || 15 * 1024 ** 2) })}</small>
    </section>

    <div className={styles.filesFilters} role="radiogroup" aria-label={t("filesShow")}>
      {FILTERS.map(option => <button key={option.value} type="button" role="radio" aria-checked={filter === option.value}
        className={filter === option.value ? "selected" : ""} onClick={() => setFilter(option.value)}>{t(option.label)}</button>)}
    </div>

    {error && <p className={`chat-error ${styles.filesError}`} role="alert">{error} <button className="link-button" onClick={() => setReload(n => n + 1)}>{common.t("retry")}</button></p>}
    {!gallery && !error && <p className={styles.filesStatus} role="status"><RefreshCw size={16} className="spin" />{t("filesLoading")}</p>}
    {gallery && !files.length && <div className={styles.filesEmpty}>
      <Cloud size={30} aria-hidden="true" />
      <p>{gallery.files.length ? t("filesNoneInFilter") : t("filesNone")}</p>
    </div>}

    {files.length > 0 && <ul className={styles.filesList} aria-label={t("filesList")}>
      {files.map(file => {
        const url = mediaUrl(file.url);
        const image = isImage(file.contentType);
        return <li key={file.id} className={styles.cloudFile}>
          {image
            ? <button type="button" className={styles.cloudThumb} aria-label={t("viewImage", { name: file.name })} onClick={() => setViewing({ url, name: file.name, kind: "image" })}>
              <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" />
            </button>
            : <span className={styles.cloudThumb}><FileText size={22} aria-hidden="true" /></span>}
          <span className={styles.cloudFileText}><strong title={file.name}>{file.name}</strong><small>{fileSize(file.size)} · {sentAt(file.createdAt)}</small></span>
          {confirming === file.id
            ? <span className={styles.cloudConfirm}>
              <span>{t("fileDeleteConfirm")}</span>
              <button type="button" className="button danger small" disabled={deleting === file.id} onClick={() => void remove(file)}>{deleting === file.id ? t("fileDeleting") : t("fileDelete")}</button>
              <button type="button" className="button secondary small" disabled={deleting === file.id} onClick={() => setConfirming(null)}>{common.t("cancel")}</button>
            </span>
            : <span className={styles.cloudActions}>
              <button type="button" className="icon-button" aria-label={t("downloadName", { name: file.name })} title={t("download")} onClick={() => downloadFile(url)}><Download size={16} /></button>
              <button type="button" className={`icon-button ${styles.dangerIcon}`} aria-label={t("fileDeleteName", { name: file.name })} title={t("fileDeleteTitle")} onClick={() => setConfirming(file.id)}><Trash2 size={16} /></button>
            </span>}
        </li>;
      })}
    </ul>}
    <p className={styles.filesFootnote}>{t("filesFootnote")}</p>
    {viewing && <MediaViewer media={viewing} onClose={() => setViewing(null)} />}
  </dialog>;
}
