import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { AtSign, CornerUpLeft, Pencil, SmilePlus, Trash2 } from "lucide-react";
import type { ChatMessage, Reaction, ReplyPreview, User } from "@noxxie/shared";
import { useT } from "@/i18n";
import { QUICK_REACTIONS } from "@/lib/emoji";
import { EVERYONE_NAME, mentionText } from "@/lib/mentions";
import { Avatar } from "@/shared/ui";
import { sparkFrom } from "@/shared/ClickSpark";
import { chat } from "@/locales/chat";
import { common } from "@/locales/common";
import styles from "./MessageActions.module.css";

/** Reactions after the user adds (or removes) theirs, before the API answers. */
export function applyReaction(reactions: Reaction[] = [], emoji: string, userId: string, add: boolean): Reaction[] {
  const existing = reactions.find(r => r.emoji === emoji);
  if (add) {
    if (existing?.users.includes(userId)) return reactions;
    return existing
      ? reactions.map(r => r === existing ? { ...r, count: r.count + 1, users: [...r.users, userId] } : r)
      : [...reactions, { emoji, count: 1, users: [userId] }];
  }
  if (!existing?.users.includes(userId)) return reactions;
  return reactions.flatMap(r => r !== existing ? [r]
    : r.count > 1 ? [{ ...r, count: r.count - 1, users: r.users.filter(id => id !== userId) }] : []);
}

/** How a message shows above a reply to it. */
export function previewOf(message: ChatMessage): ReplyPreview {
  return { id: message.id, author: message.author, content: message.content, mentions: message.mentions, attachments: !!message.attachments?.length };
}

/** One line of the answered message's text, mentions as names. */
export function replySnippet(reply: ReplyPreview) {
  const text = mentionText(reply.content || "", reply.mentions).replace(/\s+/g, " ").trim();
  return text || (reply.attachments ? chat.t("attachment") : chat.t("noText"));
}

/** The message a reply answers, above it: who wrote it and the start of the text. `onJump` scrolls to it. */
export function ReplyQuote({ reply, onJump }: { reply: ReplyPreview; onJump?: () => void }) {
  const t = useT(chat);
  if (reply.deleted || !reply.author) {
    return <div className="message-reply deleted"><CornerUpLeft size={14} aria-hidden="true" /><em>{t("replyDeleted")}</em></div>;
  }
  const text = replySnippet(reply);
  const content = <>
    <CornerUpLeft size={14} aria-hidden="true" />
    <Avatar name={reply.author.name} src={reply.author.avatar} still={reply.author.avatarStill} size="xs" />
    <strong>{reply.author.name}</strong><span className={styles.messageReplyText}>{text}</span>
  </>;
  return onJump
    ? <button type="button" className="message-reply" aria-label={t("replyToJump", { name: reply.author.name, text })} onClick={onJump}>{content}</button>
    : <div className="message-reply" aria-label={t("replyTo", { name: reply.author.name, text })}>{content}</div>;
}

/** "Ana, Bruno e mais 2 reagiram com 🔥". */
export function reactionLabel(reaction: Reaction, names: Record<string, string>, selfId?: string) {
  if (reaction.users.length === 1 && reaction.users[0] === selfId) return chat.t("reactedSelf", { emoji: reaction.emoji });
  const people = reaction.users.map(id => id === selfId ? chat.t("you") : names[id] || chat.t("someone"));
  const shown = people.slice(0, 3);
  const rest = people.length - shown.length;
  const list = rest > 0 ? chat.t("reactionMore", { names: shown.join(", "), count: rest })
    : shown.length > 1 ? chat.t("reactionAnd", { names: shown.slice(0, -1).join(", "), last: shown.at(-1)! }) : shown[0];
  return chat.t("reacted", { people: list, emoji: reaction.emoji, count: people.length });
}

/** The emoji on a message: a count each, highlighted where the user reacted. */
export function Reactions({ reactions, names, selfId, onToggle, onAdd }: {
  reactions: Reaction[];
  names: Record<string, string>;
  selfId?: string;
  onToggle: (emoji: string, add: boolean) => void;
  onAdd: () => void;
}) {
  const t = useT(chat);
  const chips = useRef(new Map<string, HTMLButtonElement>());
  // Sparks fly from a reaction the moment it becomes the user's (a chip, the
  // toolbar or the picker); not on the first render, nor when removing one.
  const mineBefore = useRef<Set<string> | null>(null);
  useLayoutEffect(() => {
    const mine = new Set(reactions.filter(r => !!selfId && r.users.includes(selfId)).map(r => r.emoji));
    if (mineBefore.current) {
      for (const emoji of mine) {
        const chip = chips.current.get(emoji);
        if (!mineBefore.current.has(emoji) && chip) sparkFrom(chip);
      }
    }
    mineBefore.current = mine;
  }, [reactions, selfId]);
  return <div className={styles.reactions} role="group" aria-label={t("reactions")}>
    {reactions.map(reaction => {
      const mine = !!selfId && reaction.users.includes(selfId);
      const label = reactionLabel(reaction, names, selfId);
      return <button key={reaction.emoji} ref={el => { if (el) chips.current.set(reaction.emoji, el); else chips.current.delete(reaction.emoji); }} type="button" className={`${styles.reaction} ${mine ? styles.mine : ""}`} aria-pressed={mine} disabled={!selfId}
        title={label} aria-label={`${label}. ${mine ? t("reactionRemove") : t("reactionAlso")}`} onClick={() => onToggle(reaction.emoji, !mine)}>
        <span className={styles.reactionEmoji} aria-hidden="true">{reaction.emoji}</span><span className="reaction-count">{reaction.count}</span>
      </button>;
    })}
    {selfId && <button type="button" className={`${styles.reaction} add-reaction`} aria-label={t("addReaction")} title={t("addReaction")} onClick={onAdd}><SmilePlus size={16} /></button>}
  </div>;
}

/**
 * Shown over a message on hover or focus: quick reactions, editing one's own,
 * and deleting it (or someone else's, for who manages messages).
 */
export function MessageToolbar({ own, canDelete = own, onReact, onPicker, onEdit, onDelete }: {
  own: boolean;
  canDelete?: boolean;
  onReact: (emoji: string) => void;
  onPicker: () => void;
  onEdit: () => void;
  onDelete: (immediately: boolean) => void;
}) {
  const t = useT(chat);
  return <div className="message-toolbar" role="toolbar" aria-label={t("messageActions")}>
    {QUICK_REACTIONS.map(emoji => <button key={emoji} type="button" className="icon-button" aria-label={t("reactWith", { emoji })} title={t("reactWith", { emoji })}
      onClick={() => onReact(emoji)}>{emoji}</button>)}
    <button type="button" className="icon-button" aria-label={t("addReaction")} title={t("addReaction")} onClick={onPicker}><SmilePlus size={17} /></button>
    {own && <button type="button" className="icon-button" aria-label={t("editMessage")} title={common.t("edit")} onClick={onEdit}><Pencil size={16} /></button>}
    {canDelete && <button type="button" className="icon-button danger" aria-label={t("deleteMessage")} title={t("deleteTitle")}
      onClick={event => onDelete(event.shiftKey)}><Trash2 size={16} /></button>}
  </div>;
}

/** Asks before deleting a message for everyone. */
export function DeleteMessageDialog({ message, busy, error, onConfirm, onClose, selfId }: {
  message: ChatMessage;
  busy: boolean;
  error: string;
  onConfirm: () => void;
  onClose: () => void;
  /** Deleting someone else's message says whose it is. */
  selfId?: string;
}) {
  const t = useT(chat);
  const others = !!selfId && message.author.id !== selfId;
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  const text = mentionText(message.content, message.mentions).replace(/\s+/g, " ").trim();
  return <dialog ref={ref} className="action-dialog" aria-labelledby="delete-message-title"
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="dialog-heading"><h2 id="delete-message-title">{t("deleteMessage")}</h2></div>
    <p className="lede">{others ? t("deleteLedeOthers", { name: message.author.name }) : t("deleteLede")}</p>
    <blockquote className="delete-preview">
      <Avatar name={message.author.name} src={message.author.avatar} still={message.author.avatarStill} size="sm" />
      <span>{text || (message.attachments?.length ? t("attachment") : t("noText"))}</span>
    </blockquote>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <div className="dialog-actions">
      <button type="button" className="button secondary" onClick={onClose}>{common.t("cancel")}</button>
      <button type="button" className="button danger" autoFocus disabled={busy} onClick={onConfirm}><Trash2 size={16} />{busy ? t("deleting") : common.t("delete")}</button>
    </div>
  </dialog>;
}

/** People matching the `@` being typed; the composer handles the keys. */
export function MentionSuggestions({ people, everyone = false, active, empty, onPick, onHover }: {
  people: User[];
  /** Offers `@everyone` first. */
  everyone?: boolean;
  /** Index among the options, `@everyone` included. */
  active: number;
  /** Shown when nobody matches. */
  empty?: string;
  onPick: (name: string) => void;
  onHover: (index: number) => void;
}) {
  const t = useT(chat);
  const shift = everyone ? 1 : 0;
  const option = (id: string, index: number, name: string, content: ReactNode, label = name) =>
    <div key={id} id={`mention-${id}`} role="option" aria-selected={index === active} aria-label={label}
      className={`${styles.mentionOption} ${index === active ? "active" : ""}`}
      // Keeps the focus in the composer.
      onPointerDown={event => event.preventDefault()}
      onPointerEnter={() => onHover(index)} onClick={() => onPick(name)}>
      {content}
    </div>;
  return <div className="mention-suggestions" role="listbox" id="mention-suggestions" aria-label={t("mentionSomeone")}>
    <p className="gif-heading">{t("mention")}</p>
    {everyone && option(EVERYONE_NAME, 0, EVERYONE_NAME, <>
      <span className={styles.mentionEveryoneIcon} aria-hidden="true"><AtSign size={14} /></span>
      <strong>@{EVERYONE_NAME}</strong><span className={styles.mentionHint}>{t("everyoneHint")}</span>
    </>, t("everyoneLabel", { name: EVERYONE_NAME }))}
    {people.map((person, index) => option(person.id, index + shift, person.name, <>
      <Avatar name={person.name} src={person.avatar} still={person.avatarStill} size="xs" />
      <strong>{person.name}</strong>
    </>))}
    {!everyone && !people.length && empty && <p className={styles.mentionEmpty}>{empty}</p>}
  </div>;
}
