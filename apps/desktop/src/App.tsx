import { useEffect, useState } from "react";
import type { AuthSession, Server, User } from "@noxxie/shared";
import { AuthScreen } from "./features/auth/AuthScreen";
import { InvitePage } from "./features/auth/InvitePage";
import { Preloader } from "./features/auth/Preloader";
import { ServerWorkspace } from "./features/workspace/ServerWorkspace";
import { api, ApiError, clearPendingInvite, message, pendingInvite, sessionToken } from "./lib/api";
import { completeDiscordRedirect, isDiscordCallback } from "./lib/discordLogin";
import { completeGoogleRedirect, isGoogleCallback } from "./lib/google";
import { useAppearance } from "./lib/theme";
import { setLanguagePreference, useT } from "./i18n";
import { auth } from "./locales/auth";
import "./App.css";

/** Past this, the startup screen says the session check is taking longer than usual. */
const SLOW_AFTER_MS = 8_000;
/** The session check got no answer from the instance (as opposed to an error it sent). */
const UNREACHABLE = "\u0000unreachable";

export function App() {
  useAppearance();
  const t = useT(auth);
  const [user, setUserState] = useState<User | null>(null);
  const [loading, setLoading] = useState(!!sessionToken.get());
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [inviteCode, setInviteCode] = useState(pendingInvite);
  const [joined, setJoined] = useState<Server | null>(null);
  const [retry, setRetry] = useState(0);
  // The session check passed SLOW_AFTER_MS without an answer.
  const [slow, setSlow] = useState(false);
  // Back from Google or Discord in the browser build: finish signing in first.
  const [completing, setCompleting] = useState<"google" | "discord" | null>(() =>
    isGoogleCallback() ? "google" : isDiscordCallback() ? "discord" : null);

  useEffect(() => {
    if (!completing) return;
    let active = true;
    (completing === "discord" ? completeDiscordRedirect() : completeGoogleRedirect())
      .then(session => { if (active) authenticated(session); })
      .catch(cause => { if (active) setNotice(message(cause)); })
      .finally(() => { if (active) setCompleting(null); });
    return () => { active = false; };
  }, [completing]);

  useEffect(() => {
    const expired = () => {
      setUser(null); setLoading(false);
      setNotice(auth.t("sessionExpired"));
    };
    window.addEventListener("noxxie:session-expired", expired);
    return () => window.removeEventListener("noxxie:session-expired", expired);
  }, []);

  useEffect(() => {
    setSlow(false);
    if (!sessionToken.get()) { setLoading(false); return; }
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const late = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    void api.me(controller.signal).then(result => {
      if (!controller.signal.aborted) setUser(result);
    }).catch(cause => {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && cause.status === 401) return;
      // Unreachable or down (no answer, or the proxy's 5xx): the screen names the instance instead.
      setError(cause instanceof ApiError && cause.status < 500 ? message(cause) : UNREACHABLE);
    }).finally(() => {
      clearTimeout(late);
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => { clearTimeout(late); controller.abort(); };
  }, [retry]);

  /** The account's language applies as soon as it is known, on any device. */
  function setUser(next: User | null) {
    if (next && next.language !== undefined) setLanguagePreference(next.language);
    setUserState(next);
  }

  function authenticated(session: AuthSession) {
    sessionToken.set(session.token);
    setUser(session.user);
    setNotice("");
    setError("");
  }

  function closeInvite(server: Server | null) {
    clearPendingInvite();
    setInviteCode("");
    setJoined(server);
  }

  function accountDeleted() {
    sessionToken.clear();
    setUser(null);
    setJoined(null);
    setNotice(auth.t("accountDeleted"));
  }

  async function logout() {
    await api.logout();
    sessionToken.clear();
    setUser(null);
    setJoined(null);
  }

  if (completing) return <main className="session-status" role="status">{completing === "discord" ? t("signingInWithDiscord") : t("signingInWithGoogle")}</main>;
  if (loading || (error && !user)) {
    return <Preloader state={loading ? (slow ? "slow" : "connecting") : "offline"} detail={error === UNREACHABLE ? "" : error}
      onRetry={() => setRetry(n => n + 1)}
      // Leaving drops the saved session; running the check again then just stops it.
      onLeave={() => { sessionToken.clear(); setError(""); setRetry(n => n + 1); }} />;
  }
  if (!user) return <AuthScreen onAuthenticated={authenticated} hasInvite={!!inviteCode} notice={notice} />;
  if (inviteCode) return <InvitePage code={inviteCode} user={user} onJoined={closeInvite} onDismiss={() => closeInvite(null)} onSwitchAccount={() => {
    // Keep the pending invite so it is offered again to the next account.
    void logout().catch(() => { sessionToken.clear(); setUser(null); });
  }} />;
  return <ServerWorkspace key={user.id} user={user} joinedServer={joined} onLogout={logout} onAccountDeleted={accountDeleted} onUserChange={setUser} />;
}
