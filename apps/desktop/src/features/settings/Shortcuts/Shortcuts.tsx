import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  HeadphoneOff, Info, LayoutGrid, Mic, Monitor, Plus, RotateCcw, Search, Settings2, TriangleAlert, Users, Video, X, type LucideIcon,
} from "lucide-react";
import { useT } from "@/i18n";
import { shortcuts as messages } from "@/locales/shortcuts";
import {
  COMMANDS, MAX_BINDINGS, checkShortcut, conflictOf, isDefault, isMac, pauseShortcuts, removeShortcut, resetAllShortcuts, resetShortcut,
  setShortcut, shortcutText, useBindings, type Command, type CommandGroup, type CommandId,
} from "@/lib/shortcuts";
import { acceleratorFrom } from "@/lib/voiceInput";
import { Keys } from "@/shared/ShortcutHint";
import styles from "./Shortcuts.module.css";

const icons: Record<CommandId, LucideIcon> = {
  mute: Mic, camera: Video, deafen: HeadphoneOff, screen: Monitor, search: Search, settings: Settings2, servers: LayoutGrid, friends: Users,
};
const groups: { id: CommandGroup; title: "groupCall" | "groupGeneral"; hint: "groupCallHint" | "groupGeneralHint" }[] = [
  { id: "call", title: "groupCall", hint: "groupCallHint" },
  { id: "general", title: "groupGeneral", hint: "groupGeneralHint" },
];

/** Which shortcut is being recorded: a slot of a command (past the end for a new variant). */
type Recording = { id: CommandId; slot: number };
/** What came out of the last recording, shown under the command's row. */
type Outcome =
  | { kind: "invalid"; id: CommandId; text: string }
  | { kind: "conflict"; id: CommandId; slot: number; accelerator: string; other: CommandId };

/** "Restaurar todos", in the page header. */
export function RestoreAllShortcuts() {
  const t = useT(messages);
  const bindings = useBindings();
  const changed = COMMANDS.some(command => !isDefault(command.id, bindings));
  return <button type="button" className="button secondary small" disabled={!changed} onClick={resetAllShortcuts}>
    <RotateCcw size={16} aria-hidden />{t("restoreAll")}
  </button>;
}

/** Settings → Shortcuts: every command with its shortcuts, to change, add or restore. */
export function Shortcuts() {
  const t = useT(messages);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  function recorded(id: CommandId, slot: number, accelerator: string) {
    setRecording(null);
    const problem = checkShortcut(accelerator);
    if (problem !== "ok") {
      setOutcome({ kind: "invalid", id, text: t(problem, { keys: shortcutText(accelerator) }) });
      return;
    }
    const other = conflictOf(accelerator, id);
    if (other) { setOutcome({ kind: "conflict", id, slot, accelerator, other }); return; }
    setOutcome(null);
    setShortcut(id, slot, accelerator);
  }

  return <>
    {groups.map(group => <section key={group.id} aria-labelledby={`shortcuts-${group.id}`}>
      <div className={styles.groupHeader}>
        <h2 id={`shortcuts-${group.id}`} className="settings-section-title">{t(group.title)}</h2>
        <span>{t(group.hint)}</span>
      </div>
      <ul className={styles.list}>
        {COMMANDS.filter(command => command.group === group.id).map(command => <CommandRow key={command.id} command={command}
          recording={recording?.id === command.id ? recording.slot : null}
          outcome={outcome?.id === command.id ? outcome : null}
          onRecord={slot => { setOutcome(null); setRecording({ id: command.id, slot }); }}
          onCancel={() => setRecording(null)}
          onRecorded={(slot, accelerator) => recorded(command.id, slot, accelerator)}
          onDismiss={() => setOutcome(null)} />)}
      </ul>
    </section>)}
    <p className={styles.footer}><Info size={18} aria-hidden />{t("footer")}</p>
  </>;
}

function CommandRow({ command, recording, outcome, onRecord, onCancel, onRecorded, onDismiss }: {
  command: Command;
  recording: number | null;
  outcome: Outcome | null;
  onRecord: (slot: number) => void;
  onCancel: () => void;
  onRecorded: (slot: number, accelerator: string) => void;
  onDismiss: () => void;
}) {
  const t = useT(messages);
  const bindings = useBindings();
  const list = bindings[command.id];
  const name = t(command.id);
  const Icon = icons[command.id];
  const defaults = command.defaults();
  const changed = !isDefault(command.id, bindings);
  const adding = recording !== null && recording >= list.length;
  const mod = isMac() ? "⌘" : "Ctrl";

  return <li className={styles.row}>
    <span className={styles.icon} aria-hidden><Icon size={18} /></span>
    <div className={styles.text}>
      <strong>{name}</strong>
      <small>
        {defaults.length ? t("defaultIs", { keys: defaults.map(shortcutText).join(", ") }) : t("noDefault")}
        {changed && <> · <button type="button" className="link-button" aria-label={t("restoreLabel", { command: name })}
          onClick={() => { onDismiss(); resetShortcut(command.id); }}>{t("restore")}</button></>}
      </small>
    </div>
    <div className={styles.keys}>
      {list.map((accelerator, slot) => recording === slot
        ? <Recorder key={accelerator} label={name} onCancel={onCancel} onKeys={keys => onRecorded(slot, keys)} />
        : <span key={accelerator} className={styles.binding}>
          <button type="button" className={styles.chip} aria-label={t("changeShortcut", { keys: shortcutText(accelerator), command: name })}
            onClick={() => onRecord(slot)}><Keys accelerator={accelerator} /></button>
          {slot > 0 && <button type="button" className={styles.remove} aria-label={t("removeShortcut", { keys: shortcutText(accelerator), command: name })}
            onClick={() => { onDismiss(); removeShortcut(command.id, slot); }}><X size={16} /></button>}
        </span>)}
      {adding && <Recorder label={name} onCancel={onCancel} onKeys={keys => onRecorded(list.length, keys)} />}
      {!adding && !list.length && <button type="button" className={styles.chip} aria-label={t("recordShortcut", { command: name })}
        onClick={() => onRecord(0)}>{t("noShortcut")}</button>}
      {!adding && list.length > 0 && list.length < MAX_BINDINGS && <button type="button" className={styles.variant} aria-label={t("addVariant", { command: name })}
        onClick={() => onRecord(list.length)}><Plus size={16} aria-hidden />{t("variant")}</button>}
    </div>
    {recording !== null && <p className={styles.recordHint}>
      {t.rich("recordHint", { ctrl: <kbd>{mod}</kbd>, alt: <kbd>{isMac() ? "⌥" : "Alt"}</kbd>, shift: <kbd>Shift</kbd>, f1: <kbd>F1</kbd>, f12: <kbd>F12</kbd>, esc: <kbd>Esc</kbd> })}
    </p>}
    {outcome?.kind === "invalid" && <p className={`inline-error ${styles.below}`} role="alert">{outcome.text}</p>}
    {outcome?.kind === "conflict" && <div className={styles.conflict} role="alert">
      <TriangleAlert size={20} aria-hidden />
      <p>{t.rich("conflict", { keys: <Keys accelerator={outcome.accelerator} />, command: <strong>{t(outcome.other)}</strong> })}</p>
      <div className="button-row">
        <button type="button" className="button secondary small" onClick={onDismiss}>{t("cancel")}</button>
        <button type="button" className="button primary small" onClick={() => { onDismiss(); setShortcut(outcome.id, outcome.slot, outcome.accelerator); }}>{t("swap")}</button>
      </div>
    </div>}
  </li>;
}

/** Waits for the next key press with its modifiers; Esc (or leaving it) cancels. */
function Recorder({ label, onKeys, onCancel }: { label: string; onKeys: (accelerator: string) => void; onCancel: () => void }) {
  const t = useT(messages);
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.focus();
    // The shortcuts would run instead of being recorded.
    return pauseShortcuts();
  }, []);
  const keys = (event: KeyboardEvent<HTMLButtonElement>) => {
    const plain = !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey;
    // Tab still moves the focus (and cancels by leaving).
    if (event.key === "Tab" && plain) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape" && plain) { onCancel(); return; }
    const accelerator = acceleratorFrom(event);
    if (accelerator) onKeys(accelerator);
  };
  return <button ref={ref} type="button" className={styles.recording} aria-label={t("recordShortcut", { command: label })} aria-pressed
    onKeyDown={keys} onBlur={onCancel} onClick={onCancel}>{t("pressKeys")}</button>;
}
