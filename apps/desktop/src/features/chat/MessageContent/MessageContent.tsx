import { Fragment, useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { Ban, Copy, Download, ExternalLink, FileText, FileX, Link2Off, X } from "lucide-react";
import type { Attachment, Invite, Server, User } from "@noxxie/shared";
import { formatNumber, useT } from "@/i18n";
import { ApiError, api, cachedInvite, inviteLinkCode, mediaUrl, message } from "@/lib/api";
import { openExternal } from "@/lib/external";
import { canCopyImage, copyImage, downloadFile, saveMedia } from "@/lib/files";
import { useContextMenu, type MenuItem } from "@/shared/ContextMenu";
import { Avatar } from "@/shared/ui";
import { GifImage } from "@/features/chat/GifPicker";
import { chat } from "@/locales/chat";
import { common } from "@/locales/common";
import styles from "./MessageContent.module.css";

/**
 * The right-click menu of an image, GIF or video: "Copiar imagem" (images we
 * host) and "Fazer download". Render `element` next to where `open` is called.
 */
export function useMediaMenu() {
  const t = useT(chat);
  const menu = useContextMenu();
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), notice.ok ? 2500 : 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  const open = useCallback((event: ReactMouseEvent, url: string, name: string, kind: Media["kind"] = "image") => {
    const copy: MenuItem[] = kind === "image" && canCopyImage(url) ? [{
      label: t("copyImageAction"), icon: Copy,
      onSelect: () => {
        setNotice(null);
        copyImage(url).then(
          () => setNotice({ text: t("imageCopied"), ok: true }),
          cause => { console.error("Copiar imagem", cause); setNotice({ text: t("copyImageFailed"), ok: false }); });
      },
    }] : [];
    menu.open(event, t("mediaActions", { name }), [...copy, {
      label: t("downloadAction"), icon: Download,
      onSelect: () => { setNotice(null); void saveMedia(url, name).catch(cause => setNotice({ text: message(cause), ok: false })); },
    }]);
  }, [menu.open, t]);
  const element = <>{menu.element}{notice && (notice.ok
    ? <div className="floating-notice success" role="status">{notice.text}</div>
    : <div className="floating-notice" role="alert">{notice.text}</div>)}</>;
  return { open, element };
}

/** Something shown in the media viewer. */
export interface Media {
  url: string;
  name: string;
  kind: "image" | "video";
}

export type Segment =
  | { kind: "text"; text: string }
  | { kind: "link"; url: string }
  | { kind: "code"; text: string }
  | { kind: "codeblock"; text: string }
  | { kind: "mention"; id: string }
  | { kind: "bold" | "italic" | "strike" | "quote" | "subtext"; children: Segment[] }
  | { kind: "heading"; level: 1 | 2 | 3; children: Segment[] }
  | { kind: "list"; ordered: boolean; start: number; items: Segment[][] }
  | { kind: "rule" };

const HEADING = /^(#{1,3}) +(\S.*)$/;
const SUBTEXT = /^-# +(\S.*)$/;
const BULLET = /^\s*[-*+] +(.*)$/;
const NUMBERED = /^\s*(\d{1,9})[.)] +(.*)$/;
const QUOTE = /^> ?(.*)$/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;

const INLINE = /(`[^`\n]+`)|(\*\*(?=\S)[^\n]+?\*\*)|(~~(?=\S)[^\n]+?~~)|(\*(?=[^\s*])[^*\n]+?\*)|(https?:\/\/[^\s<>]+)|(<@(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|everyone)>)/g;
const IMAGE_PATH = /\.(png|jpe?g|gif|webp|avif)$/i;

/** Drops punctuation that ends a sentence rather than the link. */
function trimUrl(url: string) {
  let end = url;
  const unbalanced = () => end.endsWith(")") && (end.match(/\(/g)?.length || 0) < (end.match(/\)/g)?.length || 0);
  while (/[.,!?;:'"]$/.test(end) || unbalanced()) end = end.slice(0, -1);
  return end;
}

function parseInline(text: string): Segment[] {
  const out: Segment[] = [];
  const push = (value: string) => {
    if (!value) return;
    const last = out.at(-1);
    if (last?.kind === "text") last.text += value; else out.push({ kind: "text", text: value });
  };
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const [token, code, bold, strike, italic, url, mention] = match;
    push(text.slice(last, match.index));
    if (code) out.push({ kind: "code", text: code.slice(1, -1) });
    else if (bold) out.push({ kind: "bold", children: parseInline(bold.slice(2, -2)) });
    else if (strike) out.push({ kind: "strike", children: parseInline(strike.slice(2, -2)) });
    else if (italic) out.push({ kind: "italic", children: parseInline(italic.slice(1, -1)) });
    else if (mention) out.push({ kind: "mention", id: mention.slice(2, -1).toLowerCase() });
    else if (url) {
      const clean = trimUrl(url);
      out.push({ kind: "link", url: clean });
      push(url.slice(clean.length));
    }
    last = match.index! + token.length;
  }
  push(text.slice(last));
  return out;
}

/**
 * Line-level markdown: headings, lists, quotes, subtext and rules. Plain lines stay text; blank lines
 * right next to a block are dropped, since the block's own margins space it out.
 */
function parseBlocks(text: string): Segment[] {
  const out: Segment[] = [];
  const lines = text.split("\n");
  let buffer: string[] = [];
  let afterBlock = false;
  const flush = (beforeBlock: boolean) => {
    if (afterBlock) while (buffer.length && !buffer[0].trim()) buffer.shift();
    if (beforeBlock) while (buffer.length && !buffer.at(-1)!.trim()) buffer.pop();
    if (buffer.length) out.push(...parseInline(buffer.join("\n")));
    buffer = [];
    afterBlock = false;
  };
  const block = (segment: Segment) => { flush(true); out.push(segment); afterBlock = true; };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    let match: RegExpMatchArray | null;
    if ((match = line.match(HEADING))) {
      block({ kind: "heading", level: match[1].length as 1 | 2 | 3, children: parseInline(match[2]) });
    } else if ((match = line.match(SUBTEXT))) {
      block({ kind: "subtext", children: parseInline(match[1]) });
    } else if (RULE.test(line)) {
      block({ kind: "rule" });
    } else if (line.startsWith(">>> ")) {
      // Everything after `>>>` is quoted, as on Discord.
      block({ kind: "quote", children: parseBlocks([line.slice(4), ...lines.slice(index + 1)].join("\n")) });
      index = lines.length;
    } else if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && (match = lines[index].match(QUOTE))) { quoted.push(match[1]); index++; }
      index--;
      block({ kind: "quote", children: parseBlocks(quoted.join("\n")) });
    } else if (BULLET.test(line) || NUMBERED.test(line)) {
      const ordered = !BULLET.test(line);
      const pattern = ordered ? NUMBERED : BULLET;
      const start = ordered ? Number(line.match(NUMBERED)![1]) : 1;
      const items: Segment[][] = [];
      while (index < lines.length && (match = lines[index].match(pattern))) {
        items.push(parseInline(ordered ? match[2] : match[1]));
        index++;
      }
      index--;
      block({ kind: "list", ordered, start, items });
    } else {
      buffer.push(line);
      continue;
    }
  }
  flush(false);
  return out;
}

/** Message text as segments: links, code and the basic Discord markdown. */
export function parseMessage(text: string): Segment[] {
  const out: Segment[] = [];
  let last = 0;
  for (const match of text.matchAll(/```(?:[\w+-]*\n)?([\s\S]*?)```/g)) {
    out.push(...parseBlocks(text.slice(last, match.index)));
    out.push({ kind: "codeblock", text: match[1].replace(/\n$/, "") });
    last = match.index! + match[0].length;
  }
  out.push(...parseBlocks(text.slice(last)));
  return out;
}

/** Links in the text that point straight to an image. */
export function imageLinks(text: string) {
  const links = new Set<string>();
  const walk = (segments: Segment[]) => segments.forEach(segment => {
    if (segment.kind === "link") {
      try { if (IMAGE_PATH.test(new URL(segment.url).pathname)) links.add(segment.url); } catch { /* not a URL */ }
    } else if ("children" in segment) walk(segment.children);
    else if (segment.kind === "list") segment.items.forEach(walk);
  });
  walk(parseMessage(text));
  return [...links].slice(0, 4);
}

/** Only link segments from this app, not code, external sites or repeated invites. */
export function inviteLinks(text: string) {
  const links = new Map<string, string>();
  const walk = (segments: Segment[]) => segments.forEach(segment => {
    if (segment.kind === "link") {
      const code = inviteLinkCode(segment.url);
      if (code && !links.has(code.toLowerCase())) links.set(code.toLowerCase(), code);
    } else if ("children" in segment) walk(segment.children);
    else if (segment.kind === "list") segment.items.forEach(walk);
  });
  walk(parseMessage(text));
  return [...links.values()].slice(0, 3);
}

/** Who the message mentions, to show their names; `selfId` stands out. */
interface MentionContext { mentions?: User[]; selfId?: string }

/** Not a hook: the component that renders the message subscribes to the language. */
function render(segments: Segment[], context: MentionContext & { onInviteOpen?: (code: string) => void }): ReactNode {
  return segments.map((segment, index) => {
    switch (segment.kind) {
      case "mention": {
        // `@everyone` reaches the reader too, so it stands out like their own name.
        if (segment.id === "everyone") return <span key={index} className={`mention ${styles.self}`}>@everyone</span>;
        const person = context.mentions?.find(user => user.id === segment.id);
        return <span key={index} className={`mention ${segment.id === context.selfId ? styles.self : ""}`}>@{person?.name || chat.t("someoneMention")}</span>;
      }
      case "text": return <Fragment key={index}>{segment.text}</Fragment>;
      case "code": return <code key={index} className={styles.inlineCode}>{segment.text}</code>;
      case "codeblock": return <pre key={index} className={styles.messageCode}><code>{segment.text}</code></pre>;
      case "bold": return <strong key={index}>{render(segment.children, context)}</strong>;
      case "italic": return <em key={index}>{render(segment.children, context)}</em>;
      case "strike": return <s key={index}>{render(segment.children, context)}</s>;
      case "heading": {
        const Tag = (["h1", "h2", "h3"] as const)[segment.level - 1];
        return <Tag key={index} className={styles.heading}>{render(segment.children, context)}</Tag>;
      }
      case "subtext": return <small key={index} className={styles.subtext}>{render(segment.children, context)}</small>;
      case "quote": return <blockquote key={index} className={styles.quote}>{render(segment.children, context)}</blockquote>;
      case "rule": return <hr key={index} className={styles.rule} />;
      case "list": {
        const items = segment.items.map((item, at) => <li key={at}>{render(item, context)}</li>);
        return segment.ordered
          ? <ol key={index} className={styles.list} start={segment.start}>{items}</ol>
          : <ul key={index} className={styles.list}>{items}</ul>;
      }
      case "link": return <a key={index} href={segment.url} className={styles.messageLink} title={segment.url} target="_blank" rel="noopener noreferrer"
        onClick={event => {
          event.preventDefault();
          const code = inviteLinkCode(segment.url);
          if (code && context.onInviteOpen) context.onInviteOpen(code);
          else void openExternal(segment.url);
        }}>{segment.url}</a>;
    }
  });
}

/** `suffix` follows the last line, like the "(editado)" marker. */
export function MessageText({ text, mentions, selfId, suffix, onInviteOpen }: { text: string; suffix?: ReactNode; onInviteOpen?: (code: string) => void } & MentionContext) {
  useT(chat);
  return <div className={styles.messageText}>{render(parseMessage(text), { mentions, selfId, onInviteOpen })}{suffix}</div>;
}

/** The preview is loaded only when a message enters the viewport. */
export function InviteCard({ code, servers, onJoined }: { code: string; servers: Server[]; onJoined: (server: Server) => void }) {
  const t = useT(chat);
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [invite, setInvite] = useState<Invite | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [joinError, setJoinError] = useState("");
  const [joining, setJoining] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    if (!("IntersectionObserver" in window)) { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: "200px" });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    let active = true;
    void cachedInvite(code).then(result => { if (active) setInvite(result); })
      .catch(cause => {
        if (!active) return;
        if (cause instanceof ApiError && [404, 410].includes(cause.status)) setInvalid(true);
        else setPreviewError(message(cause));
      });
    return () => { active = false; };
  }, [code, visible, retry]);

  async function join() {
    if (!invite || joining) return;
    setJoining(true);
    setJoinError("");
    try { onJoined(await api.join(code)); }
    catch (cause) { setJoinError(message(cause)); }
    finally { setJoining(false); }
  }

  const member = invite && servers.some(server => server.id === invite.server.id);
  const icon = invite?.server.icon;
  const safeIcon = icon && (icon.startsWith("/api/files/") || /^https?:\/\//i.test(icon)) ? icon : undefined;
  return <div ref={ref} className={styles.inviteCard} aria-label={t("inviteCard")}>
    <small className={styles.inviteLabel}>{t("inviteReceived")}</small>
    {!invite && !invalid && !previewError && <div className={styles.inviteSkeleton} role="status" aria-label={t("inviteLoading")}>
      <span /><div><span /><span /></div><span /></div>}
    {invite && <><div className={styles.inviteDetails}>
      <Avatar name={invite.server.name} src={safeIcon} size="md" square />
      <strong>{invite.server.name}</strong>
      <button type="button" className={`button ${member ? "secondary" : "primary"} small`} disabled={joining}
        onClick={() => member ? onJoined(servers.find(server => server.id === invite.server.id)!) : void join()}>
        {joining ? t("inviteJoining") : member ? t("inviteOpen") : t("inviteJoin")}</button>
    </div>
      {member && <small className={styles.inviteMember}>{t("inviteMember")}</small>}
      {joinError && <p className={styles.inviteError} role="alert"><Ban size={14} />{joinError}</p>}
    </>}
    {invalid && <div className={styles.inviteInvalid}><Link2Off size={24} /><span><strong>{t("inviteInvalid")}</strong><small>{t("inviteInvalidText")}</small></span></div>}
    {previewError && <p className={styles.inviteError} role="alert">{previewError} <button type="button" className="link-button" onClick={() => { setPreviewError(""); setRetry(n => n + 1); }}>{common.t("retry")}</button></p>}
  </div>;
}

export function mediaKind(file: Attachment): "image" | "video" | "audio" | "file" {
  if (file.unavailable) return "file";
  const type = file.contentType?.toLowerCase() || "";
  const extension = file.filename.split(".").pop()?.toLowerCase() || "";
  if (/^image\/(png|jpeg|gif|webp|avif)$/.test(type) || (!type && ["png", "jpg", "jpeg", "gif", "webp", "avif"].includes(extension))) return "image";
  if (/^video\/(mp4|webm|ogg)$/.test(type) || (!type && ["mp4", "webm"].includes(extension))) return "video";
  if (/^audio\/(mpeg|ogg|wav|webm|mp4)$/.test(type) || (!type && ["mp3", "ogg", "wav"].includes(extension))) return "audio";
  return "file";
}

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${formatNumber(value, { maximumFractionDigits: 1 })} ${units[unit]}`;
}

/** Keeps the thumbnail's box while the image loads. */
function thumbStyle(width?: number | null, height?: number | null) {
  if (!width || !height) return undefined;
  const scale = Math.min(1, 400 / width, 300 / height);
  return { width: Math.round(width * scale), aspectRatio: `${width} / ${height}` };
}

/** Files kept by the API can be saved to the computer. */
function stored(file: Attachment) {
  return file.url.startsWith("/api/files/") && !file.unavailable;
}

function DownloadButton({ file, className = "" }: { file: Attachment; className?: string }) {
  const t = useT(chat);
  return <button type="button" className={`icon-button ${styles.downloadButton} ${className}`} aria-label={t("downloadName", { name: file.filename })} title={t("download")}
    onClick={() => downloadFile(mediaUrl(file.url))}><Download size={16} /></button>;
}

function FileCard({ file }: { file: Attachment }) {
  const t = useT(chat);
  const url = mediaUrl(file.url);
  return <div className={styles.fileCard}>
    <FileText size={22} aria-hidden="true" />
    <span><a href={url} target="_blank" rel="noopener noreferrer" onClick={event => { event.preventDefault(); stored(file) ? downloadFile(url) : void openExternal(url); }}
      title={file.unavailable ? t("fileUnavailableTitle") : t("downloadName", { name: file.filename })}><strong>{file.filename}</strong></a>
      <small>{fileSize(file.size)}{file.unavailable ? t("fileMayHaveExpired") : ""}</small></span>
    {stored(file) && <DownloadButton file={file} />}
  </div>;
}

function DeletedFile({ file }: { file: Attachment }) {
  const t = useT(chat);
  return <div className={`${styles.fileCard} deleted`} title={t("fileDeletedTitle")}>
    <FileX size={22} aria-hidden="true" />
    <span><strong>{file.filename}</strong><small>{t("fileDeleted")}</small></span>
  </div>;
}

export function ImageThumb({ url, name, width, height, onView }: { url: string; name: string; width?: number | null; height?: number | null; onView: (media: Media) => void }) {
  const t = useT(chat);
  const [failed, setFailed] = useState(false);
  const menu = useMediaMenu();
  if (failed) return null;
  return <>
    <button type="button" className={styles.mediaThumb} style={thumbStyle(width, height)} aria-label={t("viewImage", { name })} onClick={() => onView({ url, name, kind: "image" })}
      onContextMenu={event => menu.open(event, url, name)}>
      <img src={url} alt={name} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
    </button>
    {menu.element}
  </>;
}

/** A GIF sent from the Klipy picker: plays inline (paused under reduced motion). */
export function GifAttachment({ file, onView }: { file: Attachment; onView: (media: Media) => void }) {
  const t = useT(chat);
  const [failed, setFailed] = useState(false);
  const menu = useMediaMenu();
  const name = file.filename.replace(/\.(gif|webp)$/i, "") || "GIF";
  if (failed) return <p className="muted"><em>{t("gifFailed")}</em></p>;
  return <figure className="message-gif" style={thumbStyle(file.width, file.height)} onContextMenu={event => menu.open(event, file.url, file.filename)}>
    {menu.element}
    <GifImage url={file.url} still={file.still} alt={name} onError={() => setFailed(true)}
      onOpen={() => onView({ url: file.url, name, kind: "image" })} openLabel={t("viewGif", { name })} />
    <figcaption className="sr-only">{t("gifVia")}</figcaption>
  </figure>;
}

export function Attachments({ files, onView }: { files: Attachment[]; onView: (media: Media) => void }) {
  const t = useT(chat);
  const menu = useMediaMenu();
  return <div className={styles.attachmentList} aria-label={t("attachments")}>
    {menu.element}
    {files.map(file => {
      if (file.provider === "klipy") return <GifAttachment key={file.id} file={file} onView={onView} />;
      if (file.deleted) return <DeletedFile key={file.id} file={file} />;
      const url = mediaUrl(file.url);
      const kind = mediaKind(file);
      const download = stored(file) && <DownloadButton file={file} className={styles.overlay} />;
      if (kind === "image") return <div key={file.id} className={styles.mediaItem}>
        <ImageThumb url={url} name={file.filename} width={file.width} height={file.height} onView={onView} />{download}
      </div>;
      if (kind === "video") return <div key={file.id} className={styles.mediaVideo}>
        <video src={url} controls preload="none" style={thumbStyle(file.width, file.height)} aria-label={file.filename}
          onContextMenu={event => menu.open(event, url, file.filename, "video")} />
        <span className={styles.mediaActions}>
          <button type="button" className="link-button subtle" onClick={() => onView({ url, name: file.filename, kind: "video" })}>{t("enlarge")}</button>
          {stored(file) && <button type="button" className="link-button subtle" onClick={() => downloadFile(url)}><Download size={14} />{t("download")}</button>}
        </span>
      </div>;
      if (kind === "audio") return <div key={file.id} className={styles.mediaAudio}><small>{file.filename}</small><audio src={url} controls preload="none" aria-label={file.filename} />
        {stored(file) && <button type="button" className="link-button subtle" onClick={() => downloadFile(url)}><Download size={14} />{t("download")}</button>}</div>;
      return <FileCard key={file.id} file={file} />;
    })}
  </div>;
}

/** Shows an image or video in the app, over everything else. */
export function MediaViewer({ media, onClose }: { media: Media; onClose: () => void }) {
  const t = useT(chat);
  const ref = useRef<HTMLDialogElement>(null);
  const menu = useMediaMenu();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog ref={ref} className={styles.mediaViewer} aria-label={media.name}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <header>
      <span title={media.name}>{media.name}</span>
      {media.url.includes("/api/files/") && <button type="button" className="icon-button" aria-label={t("downloadName", { name: media.name })} title={t("download")} onClick={() => downloadFile(media.url)}><Download size={18} /></button>}
      <button type="button" className="icon-button" aria-label={t("openInBrowser")} title={t("openInBrowser")} onClick={() => void openExternal(media.url)}><ExternalLink size={18} /></button>
      <button type="button" className="icon-button" aria-label={common.t("close")} title={t("closeEsc")} onClick={onClose}><X size={20} /></button>
    </header>
    {media.kind === "image"
      ? <img src={media.url} alt={media.name} referrerPolicy="no-referrer" onContextMenu={event => menu.open(event, media.url, media.name)} />
      : <video src={media.url} controls autoPlay aria-label={media.name} onContextMenu={event => menu.open(event, media.url, media.name, "video")} />}
    {menu.element}
  </dialog>;
}
