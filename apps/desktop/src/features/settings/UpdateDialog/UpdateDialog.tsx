import { useEffect, useRef, useState } from "react";
import { ArrowDownToLine, LoaderCircle, RefreshCw, X } from "lucide-react";
import { useT } from "@/i18n";
import { installUpdate, useUpdateState, type UpdateState } from "@/lib/updater";
import { common } from "@/locales/common";
import { updates } from "@/locales/updates";
import styles from "./UpdateDialog.module.css";

function progress(state: UpdateState) {
  if (!state.total) return null;
  return Math.min(100, Math.round((state.downloaded / state.total) * 100));
}

/**
 * Discreet button in the app bar when a newer version exists. It never
 * forces anything: the update starts only when the user asks for it.
 */
export function UpdateButton({ inCall, onLeaveCall }: { inCall: boolean; onLeaveCall: () => void }) {
  const state = useUpdateState();
  const t = useT(updates);
  const [open, setOpen] = useState(false);
  if (state.status === "idle" || !state.version) return null;

  const percent = progress(state);
  const busy = state.status === "downloading" || state.status === "installing";
  const version = state.version;
  const label = state.status === "downloading" ? (percent === null ? t("downloadingVersion", { version }) : t("downloadingVersionPercent", { version, percent }))
    : state.status === "installing" ? t("installingVersion", { version })
    : t("newVersionAvailable", { version });
  return <>
    <button className={`bar-button ${styles.updateButton}`} aria-haspopup="dialog" aria-label={label} title={label} onClick={() => setOpen(true)}>
      {busy ? <LoaderCircle size={20} className="spin" /> : <ArrowDownToLine size={20} />}
      {!busy && <span className={styles.updateDot} aria-hidden="true" />}
    </button>
    {open && <UpdateDialog state={state} inCall={inCall} onLeaveCall={onLeaveCall} onClose={() => setOpen(false)} />}
  </>;
}

/** Release notes and "Atualizar agora"; the download only starts here. */
export function UpdateDialog({ state, inCall, onLeaveCall, onClose }: {
  state: UpdateState; inCall: boolean; onLeaveCall: () => void; onClose: () => void;
}) {
  const t = useT(updates);
  const tc = useT(common);
  const ref = useRef<HTMLDialogElement>(null);
  const percent = progress(state);
  const busy = state.status === "downloading" || state.status === "installing";

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal?.();
    return () => dialog?.close?.();
  }, []);

  // Leaving the call happens only after the download, right before restarting.
  // The Flatpak only opens the download: the call goes on.
  const update = () => void installUpdate(() => { if (inCall) onLeaveCall(); });
  const leavesCall = inCall && !state.manual;

  return <dialog ref={ref} className={`action-dialog ${styles.updateDialog}`} aria-labelledby="update-title"
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="dialog-heading"><h2 id="update-title">{t("dialogTitle", { version: state.version ?? "" })}</h2>
      <button type="button" className="icon-button" aria-label={tc("close")} onClick={onClose}><X size={20} /></button></div>
    {state.notes ? <div className={styles.updateNotes} aria-label={t("notes")}>{state.notes}</div> : <p className="lede">{t("defaultNotes")}</p>}

    {busy && <div className={styles.updateProgress}>
      <progress max={100} value={state.status === "installing" ? 100 : percent ?? undefined} aria-label={t("progress")} />
      <span>{state.status === "installing" ? t("installing") : percent === null ? t("downloading") : t("downloadingPercent", { percent })}</span>
    </div>}
    {state.status === "error" && <p className="inline-error" role="alert">{state.error || t("updateFailed")}</p>}
    {leavesCall && !busy && <p className="field-help" role="status">{t("callContinues")}</p>}
    {!busy && <p className="field-help">{state.manual
      ? t("manualHelp")
      : t("automaticHelp")}</p>}

    <div className="dialog-actions">
      <button type="button" className="button secondary" onClick={onClose}>{busy ? tc("close") : t("later")}</button>
      <button type="button" className="button primary" autoFocus disabled={busy} onClick={update}>
        {busy ? <LoaderCircle size={16} className="spin" /> : state.manual ? <ArrowDownToLine size={16} /> : <RefreshCw size={16} />}
        {state.status === "error" ? t("tryAgain") : state.manual ? t("downloadNewVersion") : leavesCall ? t("updateAndLeaveCall") : t("updateNow")}
      </button>
    </div>
  </dialog>;
}
