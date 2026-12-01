import { useEffect, useState } from "react";
import { LinkIcon, LoaderCircle } from "lucide-react";
import type { Invite, Server, User } from "@noxxie/shared";
import { useT } from "@/i18n";
import { api, message, parseInvite } from "@/lib/api";
import { auth } from "@/locales/auth";
import { Avatar, BrandMark } from "@/shared/ui";
import styles from "./InvitePage.module.css";

/** Full-page invitation shown after login when the app was opened from an invite link. */
export function InvitePage({ code, user, onJoined, onDismiss, onSwitchAccount }: {
  code: string;
  user: User;
  onJoined: (server: Server) => void;
  onDismiss: () => void;
  onSwitchAccount: () => void;
}) {
  const t = useT(auth);
  const [invite, setInvite] = useState<Invite | null>(null);
  const [loading, setLoading] = useState(true);
  const [joining, setJoining] = useState(false);
  const [invalid, setInvalid] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let disposed = false;
    void Promise.resolve().then(() => api.previewInvite(parseInvite(code)))
      .then(result => { if (!disposed) setInvite(result); })
      .catch(cause => { if (!disposed) setInvalid(message(cause)); })
      .finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; };
  }, [code]);

  async function accept() {
    if (!invite || joining) return;
    setJoining(true);
    setError("");
    try { onJoined(await api.join(invite.code)); }
    catch (cause) { setError(message(cause)); setJoining(false); }
  }

  return <main className={styles.invitePage}>
    <BrandMark />
    <section className={styles.inviteCard} aria-labelledby="invite-title">
      {loading ? <p role="status" className={styles.inviteLoading}><LoaderCircle size={20} className="spin" />{t("fetchingInvite")}</p> : invite ? <>
        <p className={styles.inviteFrom}>{t("invitedTo")}</p>
        <Avatar name={invite.server.name} src={invite.server.icon} size="xl" square />
        <h1 id="invite-title">{invite.server.name}</h1>
        <button className="button primary full large" disabled={joining} onClick={() => void accept()}>{joining && <LoaderCircle size={17} className="spin" />}{joining ? t("joining") : t("acceptInvite")}</button>
        {error && <p className="inline-error" role="alert">{error}</p>}
        <p className={styles.inviteAccount}><Avatar name={user.name} src={user.avatar} still={user.avatarStill} size="xs" />{t("signedInAs", { name: user.name })} <button className="link-button" disabled={joining} onClick={onSwitchAccount}>{t("switchAccount")}</button></p>
        <button className="link-button subtle" disabled={joining} onClick={onDismiss}>{t("notNow")}</button>
      </> : <>
        <span className={styles.inviteBroken}><LinkIcon size={28} /></span>
        <h1 id="invite-title">{t("inviteInvalidTitle")}</h1>
        <p className="lede">{invalid || t("inviteInvalid")} {t("askForNewInvite")}</p>
        <button className="button primary full large" onClick={onDismiss}>{t("goToApp")}</button>
      </>}
    </section>
  </main>;
}
