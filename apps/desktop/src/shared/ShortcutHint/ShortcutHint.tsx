import { cloneElement, useId, type ReactElement } from "react";
import { ariaShortcuts, shortcutKeys, useBindings, type CommandId } from "@/lib/shortcuts";
import styles from "./ShortcutHint.module.css";

/** A shortcut as keys: Ctrl  Shift  S. */
export function Keys({ accelerator, className, hidden }: { accelerator: string; className?: string; hidden?: boolean }) {
  return <span className={`${styles.keys} ${className ?? ""}`} aria-hidden={hidden || undefined}>
    {shortcutKeys(accelerator).map((key, index) => <kbd key={index}>{key}</kbd>)}
  </span>;
}

/** The command's first shortcut at the end of a menu item; nothing when it has none. */
export function MenuShortcut({ command }: { command: CommandId }) {
  const first = useBindings()[command][0];
  // The item says it with `aria-keyshortcuts`; its name stays just the action.
  return first ? <Keys accelerator={first} className={styles.menuKeys} hidden /> : null;
}

/** `aria-keyshortcuts` of a command, for items that show the keys with `MenuShortcut`. */
export function useAriaShortcuts(command: CommandId) {
  return ariaShortcuts(useBindings()[command]);
}

type Hintable =ReactElement<{ "aria-describedby"?: string; "aria-keyshortcuts"?: string; title?: string }>;

/**
 * Shows what a button does and its shortcut (the first one, when there are
 * variants) on hover and keyboard focus, in place of the native `title`. The
 * button gets `aria-keyshortcuts` with every shortcut of the command.
 */
export function ShortcutHint({ command, label, anchorClassName, children }: {
  command: CommandId;
  label: string;
  /** Extra class for the wrapper, so layouts that style the button keep working. */
  anchorClassName?: string;
  children: Hintable;
}) {
  const id = useId();
  const list = useBindings()[command];
  return <span className={`${styles.anchor} ${anchorClassName ?? ""}`}>
    {cloneElement(children, { "aria-describedby": id, "aria-keyshortcuts": ariaShortcuts(list), title: undefined })}
    <span id={id} role="tooltip" className={styles.hint}>
      <span>{label}</span>
      {list[0] && <Keys accelerator={list[0]} />}
    </span>
  </span>;
}
