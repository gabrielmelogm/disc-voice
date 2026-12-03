import { useT } from "@/i18n";
import { apiHost } from "@/lib/api";
import { useAppVersion } from "@/lib/updater";
import { auth } from "@/locales/auth";
import { common } from "@/locales/common";
import styles from "./Preloader.module.css";

/** How the session check at startup is going. */
export type PreloaderState = "connecting" | "slow" | "offline";

/**
 * The startup screen while the saved session is checked: the noxxie "x" whose
 * two chevrons meet and send out a wave. Only CSS animations, so it costs
 * nothing with the window hidden (no requestAnimationFrame).
 */
export function Preloader({ state, detail, onRetry, onLeave }: {
  state: PreloaderState;
  /** Shown in place of the usual hint when the instance answered with an error of its own. */
  detail?: string;
  onRetry: () => void;
  onLeave: () => void;
}) {
  const t = useT(auth);
  const tc = useT(common);
  const version = useAppVersion();
  const host = apiHost();
  const offline = state === "offline";
  const title = state === "connecting" ? t("connecting") : state === "slow" ? t("stillConnecting") : t("cannotConnect");
  const hint = state === "slow" ? t("stillConnectingHint") : offline ? detail || t("cannotConnectHint", { host }) : "";

  return (
    <main className={`${styles.preloader} ${offline ? styles.offline : ""}`} data-state={state}>
      <div className={styles.logo} role="img" aria-label="noxxie">
        <svg viewBox="-32 -32 128 128" width="160" height="160" aria-hidden="true">
          {!offline && <>
            <circle className={styles.ring} cx="32" cy="32" r="4" />
            <circle className={`${styles.ring} ${styles.late}`} cx="32" cy="32" r="4" />
          </>}
          <path className={`${styles.chevron} ${styles.left}`} d="M12 16l16 16-16 16" />
          <path className={`${styles.chevron} ${styles.right}`} d="M52 16L36 32l16 16" />
        </svg>
      </div>

      <div className={styles.status} role="status" aria-live="polite">
        <p className={styles.title}>
          {title}
          {!offline && <span className={styles.dots} aria-hidden="true"><span>.</span><span>.</span><span>.</span></span>}
        </p>
        {!offline && <span className={styles.track} aria-hidden="true"><span className={styles.bar} /></span>}
        {hint && <p className={styles.hint}>{hint}</p>}
        {state !== "connecting" && (
          <div className={styles.actions}>
            <button className="button primary small" onClick={onRetry}>{tc("retry")}</button>
            <button className="button secondary small" onClick={onLeave}>{t("backToLogin")}</button>
          </div>
        )}
      </div>

      <p className={styles.footer}>{version ? `${host} · v${version}` : host}</p>
    </main>
  );
}
