import { cloneElement, useId, type ReactElement } from "react";
import { ariaShortcuts, shortcutKeys, useBindings, type CommandId } from "@/lib/shortcuts";
import { WarmTooltip } from "@/shared/WarmTooltip";
import styles from "./ShortcutHint.module.css";

/** A shortcut as keys: Ctrl  Shift  S. */
export function Keys({ accelerator, className }: { accelerator: string; className?: string }) {
  return <span className={`${styles.keys} ${className ?? ""}`}>
    {shortcutKeys(accelerator).map((key, index) => <kbd key={index}>{key}</kbd>)}
  </span>;
}

/** `aria-keyshortcuts` of a command, for items that don't show the keys (menu items). */
export function useAriaShortcuts(command: CommandId) {
  return ariaShortcuts(useBindings()[command]);
}

type Hintable = ReactElement<{ "aria-describedby"?: string; "aria-keyshortcuts"?: string; title?: string }>;

/**
 * Shows what a button does and its shortcut (the first one, when there are
 * variants) on hover and keyboard focus, in place of the native `title`, in a
 * WarmTooltip (shared by the buttons of a WarmTooltipGroup). The button gets
 * `aria-keyshortcuts` with every shortcut of the command, and the text as its
 * description.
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
  const text = <><span>{label}</span>{list[0] && <Keys accelerator={list[0]} />}</>;
  return <WarmTooltip content={text} className={anchorClassName}>
    {cloneElement(children, { "aria-describedby": id, "aria-keyshortcuts": ariaShortcuts(list), title: undefined })}
    {/* What screen readers read; the label on screen is the group's. */}
    <span id={id} role="tooltip" hidden>{text}</span>
  </WarmTooltip>;
}
