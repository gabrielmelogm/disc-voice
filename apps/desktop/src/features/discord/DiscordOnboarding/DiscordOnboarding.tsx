import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { DiscordAccount, Server, User } from "@noxxie/shared";
import { useT } from "@/i18n";
import { api, message } from "@/lib/api";
import type { Realtime } from "@/lib/realtime";
import { common } from "@/locales/common";
import { discord } from "@/locales/discord";
import { DiscordGuildPicker } from "@/features/discord/DiscordGuildPicker";
import { Avatar, DiscordMark, Switch } from "@/shared/ui";
import "./DiscordOnboarding.css";

/**
 * Right after signing in with Discord: asks what the integration may use
 * (photo, activity), then offers to import the user's Discord servers.
 */
export function DiscordOnboarding({ account, user, realtime, onServer, onOpen, onUserChange, onDone }: {
  account: DiscordAccount;
  user: User;
  realtime?: Realtime;
  onServer: (server: Server) => void;
  onOpen: (serverId: string) => void;
  onUserChange: (user: User) => void;
  onDone: () => void;
}) {
  const t = useT(discord);
  const tc = useT(common);
  const ref = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<"profile" | "servers">("profile");
  const [useAvatar, setUseAvatar] = useState(true);
  const [shareActivity, setShareActivity] = useState(true);
  // Discord doesn't share the "About me" with apps: the user pastes it here.
  const [bio, setBio] = useState(user.bio || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const name = account.displayName || account.username;
  const bioChanged = bio.trim() !== (user.bio || "").trim();

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  async function answer(choices: { useAvatar: boolean; shareActivity: boolean }, next: "servers" | "close") {
    setBusy(true);
    setError("");
    try {
      // The bio first: if it is refused, the user can fix it and try again.
      if (next === "servers" && bioChanged) onUserChange(await api.updateProfile({ bio }));
      await api.discordConsent(choices);
      if (next === "close") onDone();
      else setStep("servers");
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }

  // Closing before answering counts as "no" to both, so it isn't asked again.
  const dismiss = () => {
    if (busy) return;
    if (step === "profile") void answer({ useAvatar: false, shareActivity: false }, "close");
    else onDone();
  };

  return <dialog ref={ref} className="action-dialog discord-dialog" aria-labelledby="onboarding-title" onCancel={event => { event.preventDefault(); dismiss(); }}>
    <div className="dialog-heading">
      <h2 id="onboarding-title">{step === "profile" ? t("profileTitle") : t("serversTitle")}</h2>
      <button type="button" className="icon-button" aria-label={tc("close")} disabled={busy} onClick={dismiss}><X size={20} /></button>
    </div>

    {step === "profile" ? <div className="stack-form">
      <div className="connection-identity">
        <Avatar name={name} src={account.avatar} size="lg" />
        <div><strong>{name}</strong><span>@{account.username}</span></div>
        <DiscordMark size={22} />
      </div>
      <p className="lede">{t("profileIntro")}</p>
      <div className="switch-list">
        <Switch id="onboarding-avatar" checked={useAvatar} disabled={busy} onChange={setUseAvatar}
          label={t("useAvatar")} description={t("useAvatarHelp")} />
        <Switch id="onboarding-activity" checked={shareActivity} disabled={busy} onChange={setShareActivity}
          label={t("shareActivity")} description={t("shareActivityHelp")} />
      </div>
      <div className="field"><label htmlFor="onboarding-bio">{t("aboutMe")}</label>
        <textarea id="onboarding-bio" rows={3} maxLength={190} disabled={busy} value={bio} aria-describedby="onboarding-bio-help"
          placeholder={t("bioPlaceholder")} onChange={e => setBio(e.target.value)} />
        <small id="onboarding-bio-help">{t("bioHelp")} {[...bio].length}/190</small>
      </div>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <button className="button primary full large" disabled={busy} onClick={() => void answer({ useAvatar, shareActivity }, "servers")}>{busy ? tc("saving") : tc("continue")}</button>
    </div> : <div className="stack-form">
      <p className="lede">{t("serversIntro")}</p>
      <DiscordGuildPicker realtime={realtime} onServer={onServer} onOpen={id => { onOpen(id); onDone(); }} />
      <button className="button secondary full" onClick={onDone}>{t("notNow")}</button>
    </div>}
  </dialog>;
}
