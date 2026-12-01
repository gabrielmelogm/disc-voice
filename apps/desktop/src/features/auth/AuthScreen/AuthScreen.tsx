import { useEffect, useRef, useState } from "react";
import { LoaderCircle, MicOff } from "lucide-react";
import type { AuthSession } from "@noxxie/shared";
import { useT } from "@/i18n";
import { api, message } from "@/lib/api";
import { auth } from "@/locales/auth";
import { common } from "@/locales/common";
import { signInWithDiscord } from "@/lib/discordLogin";
import { signInWithGoogle } from "@/lib/google";
import { Avatar, BrandMark, DiscordMark, GoogleMark } from "@/shared/ui";
import styles from "./AuthScreen.module.css";

type Provider = "discord" | "google";

export function AuthScreen({ onAuthenticated, hasInvite, notice }: {
  onAuthenticated: (session: AuthSession) => void;
  hasInvite: boolean;
  notice: string;
}) {
  const t = useT(auth);
  const tc = useT(common);
  const [busy, setBusy] = useState<Provider | null>(null);
  const [error, setError] = useState("");
  // Offered unless the server says the integration is not configured.
  const [discord, setDiscord] = useState(true);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    let active = true;
    api.discordAuthConfig().then(config => { if (active) setDiscord(config.enabled); }).catch(() => {});
    return () => { active = false; };
  }, []);

  async function signIn(provider: Provider) {
    if (busy) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(provider);
    setError("");
    try {
      const start = provider === "discord" ? signInWithDiscord : signInWithGoogle;
      onAuthenticated(await start(controller.signal));
    } catch (cause) {
      if (!controller.signal.aborted) setError(message(cause));
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(null);
      }
    }
  }

  function cancel() {
    pending.current?.abort();
    pending.current = null;
    setBusy(null);
  }

  const waiting = <><LoaderCircle size={17} className="spin" />{t("continueInBrowser")}</>;

  return <main className={styles.authPage}>
    <section className={styles.authPanel}>
      <BrandMark />
      <div className={styles.authForm}>
        <h1>{t("welcome")}</h1>
        <p className="lede">{discord ? t("introDiscord") : t("introGoogle")}</p>
        {hasInvite && <div className="notice">{t("hasInvite")}</div>}
        {notice && <p className="notice" role="status">{notice}</p>}

        {discord && <button type="button" className="button primary full large discord-button" disabled={!!busy} onClick={() => void signIn("discord")}>
          {busy === "discord" ? waiting : <><DiscordMark />{t("continueWithDiscord")}</>}
        </button>}
        <button type="button" className={`button ${discord ? "secondary" : "primary"} full large ${styles.googleButton}`} disabled={!!busy} onClick={() => void signIn("google")}>
          {busy === "google" ? waiting : <><GoogleMark />{t("continueWithGoogle")}</>}
        </button>
        {busy && <button type="button" className="link-button" onClick={cancel}>{tc("cancel")}</button>}
        {error && <p className="inline-error" role="alert">{error}</p>}
        <p className={styles.authSwitch}>{t("firstTime")}</p>
      </div>
    </section>

    <section className={styles.authShowcase} aria-hidden="true">
      <div className={styles.showcase}>
        <div className={styles.showcaseCall}>
          <div className={`${styles.showcaseTile} is-speaking`}><Avatar name="Ana Souza" size="xl" /><span className="tile-name">Ana Souza</span></div>
          <div className={styles.showcaseTile}><Avatar name="Diego Rocha" size="xl" /><span className="tile-name"><MicOff size={13} />Diego Rocha</span></div>
        </div>
        <div className={styles.showcaseMessage}>
          <Avatar name="Carla Mendes" />
          <div><p><strong>Carla Mendes</strong><time>{t("showcaseTime")}</time></p><p>{t("showcaseMessage")}</p></div>
        </div>
        <h2>{t("showcaseTitle")}</h2>
        <p>{t("showcaseText")}</p>
      </div>
    </section>
  </main>;
}
