import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Download, ExternalLink, Gamepad2, IdCard, Keyboard, KeyRound, Link2, LogOut, Mic, Palette, RefreshCw, Search, Sparkles, Trash2, Upload, UserRound, X, type LucideIcon } from "lucide-react";
import type { BannerColor, DiscordStatus, GifChoice, ProfileUpdate, User } from "@noxxie/shared";
import { DeviceSettings } from "@/features/settings/DeviceSettings";
import { RestoreAllShortcuts, Shortcuts } from "@/features/settings/Shortcuts";
import { GameOverlaySettings } from "@/features/settings/GameOverlaySettings";
import { useGameOverlaySupported, useGnomeOverlaySetup } from "@/hooks/useGameOverlay";
import { version as bundledVersion } from "../../../../package.json";
import { api, message } from "@/lib/api";
import { CHANGELOG, releaseDate } from "@/lib/changelog";
import { maskEmail } from "@/lib/display";
import { openExternal } from "@/lib/external";
import type { Realtime } from "@/lib/realtime";
import type { Voice, VoiceState } from "@/lib/voice";
import { requestDesktopPermission, useNotificationPrefs } from "@/lib/notifications";
import { useTraySupported, useWindowPrefs } from "@/lib/tray";
import { useShowCallOnDiscord } from "@/lib/discordPresence";
import { setAnimations, setGifsAlways, setMotionPreset, useMotionPrefs, type MotionPreset } from "@/lib/motion";
import { lookForUpdates, UPDATE_CHANNELS, useAppVersion, useUpdateChannel, useUpdaterSupported, useUpdateState } from "@/lib/updater";
import {
  addTheme, fetchTheme, MAX_THEME_BYTES, parseTheme, removeTheme, resolveTheme, THEME_EXAMPLE, THEME_TOKENS, ThemeError,
  themeById, themeTemplate, useAppearance, useThemes, type Appearance, type CustomTheme,
} from "@/lib/theme";
import { themes as themeMessages } from "@/locales/themes";
import { GifPicker } from "@/features/chat/GifPicker";
import { BANNER_COLORS, ProfileBanner, ProfileSummary } from "@/features/profile/ProfileCard";
import { getLanguagePreference, isLocale, LOCALE_NAMES, LOCALES, lower, setLanguagePreference, systemLocale, useT, type LanguagePreference, type MessageKey } from "@/i18n";
import { nativeErrorMessage } from "@/lib/nativeError";
import { common } from "@/locales/common";
import { settings } from "@/locales/settings";
import { updates } from "@/locales/updates";
import { Avatar, RadioCards, Switch } from "@/shared/ui";
import styles from "./Settings.module.css";

export type SettingsPage = "overview" | "voice" | "profile" | "connections" | "overlay" | "shortcuts" | "themes" | "whatsnew";

type SettingsMessage = MessageKey<typeof settings.messages["pt-BR"]>;

/** Pages with the keys of their name and search words (translated when shown). */
const pages: { id: SettingsPage; label: SettingsMessage; icon: LucideIcon; keywords: SettingsMessage }[] = [
  { id: "overview", label: "pageOverview", icon: UserRound, keywords: "pageOverviewKeywords" },
  { id: "profile", label: "pageProfile", icon: IdCard, keywords: "pageProfileKeywords" },
  { id: "connections", label: "pageConnections", icon: Link2, keywords: "pageConnectionsKeywords" },
  { id: "voice", label: "pageVoice", icon: Mic, keywords: "pageVoiceKeywords" },
  { id: "overlay", label: "pageOverlay", icon: Gamepad2, keywords: "pageOverlayKeywords" },
  { id: "shortcuts", label: "pageShortcuts", icon: Keyboard, keywords: "pageShortcutsKeywords" },
  { id: "themes", label: "pageThemes", icon: Palette, keywords: "pageThemesKeywords" },
  { id: "whatsnew", label: "pageWhatsNew", icon: Sparkles, keywords: "pageWhatsNewKeywords" },
];

const appearanceOptions: { value: Appearance; label: SettingsMessage }[] = [
  { value: "light", label: "appearanceLight" },
  { value: "dark", label: "appearanceDark" },
  { value: "system", label: "appearanceSystem" },
];

const normalize = (text: string) => lower(text.normalize("NFD").replace(/\p{M}/gu, ""));

/** User settings, in a floating dialog over the app. */
export function Settings({ user, page, onPage, onClose, onLogout, onDeleteAccount, leaving, error, inCall, callDevices, onUserChange, realtime, voice, voiceState }: {
  user: User;
  page: SettingsPage;
  onPage: (page: SettingsPage) => void;
  onClose: () => void;
  onLogout: () => void;
  /** Deletes the account; rejects with the reason when the API refuses. */
  onDeleteAccount: () => Promise<void>;
  leaving: boolean;
  error: string;
  inCall: boolean;
  callDevices: ReactNode;
  onUserChange: (user: User) => void;
  /** Live updates, e.g. when a Discord account finishes linking. */
  realtime?: Realtime;
  /** The call: input mode and volumes apply to it right away. */
  voice?: Voice;
  voiceState?: VoiceState;
}) {
  const t = useT(settings);
  const ref = useRef<HTMLDialogElement>(null);
  const main = useRef<HTMLElement>(null);
  const [filter, setFilter] = useState("");
  const title = t(pages.find(item => item.id === page)!.label);
  const terms = normalize(filter).split(/\s+/).filter(Boolean);
  // The overlay over games exists in the Windows app and in the Linux sessions
  // that allow it; in GNOME on Wayland the page also helps to install its extension.
  const overlaySupported = useGameOverlaySupported();
  const gnomeSetup = useGnomeOverlaySetup();
  const overlay = overlaySupported || gnomeSetup !== null;
  const visible = pages.filter(item => item.id !== "overlay" || overlay).filter(item => terms.every(term => normalize(`${t(item.label)} ${t(item.keywords)}`).includes(term)));

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  // Each page starts at the top.
  useEffect(() => { main.current?.scrollTo?.(0, 0); }, [page]);
  // On a phone the pages are tabs in a row that scrolls: the open one comes into view.
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    nav.current?.querySelector("[aria-current='page']")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [page]);

  return <dialog ref={ref} className={styles.settingsDialog} aria-labelledby="settings-title"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }}
    onClick={event => { if (event.target === ref.current) onClose(); }}>
    <header className={styles.settingsTitlebar}>
      <h2 id="settings-title">{t("title")}</h2>
      <button className="icon-button" aria-label={t("closeSettings")} title={t("closeHint")} onClick={onClose}><X size={20} /></button>
    </header>
    <div className={styles.settingsShell}>
      <nav ref={nav} className={styles.settingsNav} aria-label={t("title")}>
        <div className={`search-field ${styles.settingsSearch}`}>
          <Search size={16} />
          <input className="search-input" type="search" aria-label={t("searchLabel")} placeholder={t("searchPlaceholder")} value={filter}
            onChange={event => setFilter(event.target.value)}
            onKeyDown={event => { if (event.key === "Enter" && visible[0]) onPage(visible[0].id); }} />
        </div>
        {visible.map(item => <button key={item.id} className={`settings-link ${page === item.id ? "selected" : ""}`} aria-current={page === item.id ? "page" : undefined} onClick={() => onPage(item.id)}>
          <item.icon size={18} />{t(item.label)}
        </button>)}
        {!visible.length && <p className={styles.settingsEmpty}>{t("nothingFound")}</p>}
        <div className={styles.settingsNavFooter}>
          {error && <p className="inline-error" role="alert">{error}</p>}
          <button className="settings-link danger" disabled={leaving} onClick={onLogout}><LogOut size={18} />{leaving ? t("loggingOut") : t("logOut")}</button>
        </div>
      </nav>
      <main ref={main} className={styles.settingsMain}>
        <div className={styles.settingsContent}>
          <header className={styles.settingsHeader}>
            <div className={styles.sectionRow}>
              <h1>{title}</h1>
              {page === "shortcuts" && <RestoreAllShortcuts />}
            </div>
            {page === "shortcuts" && <p className="lede">{t("shortcutsLede")}</p>}
            {page === "themes" && <p className="lede">{t("themesLede")}</p>}
            {page === "connections" && <p className="lede">{t("connectionsLede")}</p>}
            {page === "overlay" && <p className="lede">{t("overlayLede")}</p>}
            {page === "whatsnew" && <p className="lede">{t("whatsNewLede")}</p>}
          </header>
          {page === "overview" && <Overview user={user} onUserChange={onUserChange} onEditProfile={() => onPage("profile")} onThemes={() => onPage("themes")}
            onDeleteAccount={onDeleteAccount} />}
          {page === "voice" && <DeviceSettings inCall={inCall} callDevices={callDevices} userName={user.name} voice={voice} voiceState={voiceState} />}
          {page === "profile" && <Profile key={user.id} user={user} onUserChange={onUserChange} />}
          {page === "connections" && <Connections realtime={realtime} />}
          {page === "overlay" && <GameOverlaySettings userName={user.name} onShortcuts={() => onPage("shortcuts")} />}
          {page === "shortcuts" && <Shortcuts />}
          {page === "themes" && <Themes />}
          {page === "whatsnew" && <WhatsNew />}
        </div>
      </main>
    </div>
  </dialog>;
}

function Overview({ user, onUserChange, onEditProfile, onThemes, onDeleteAccount }: {
  user: User; onUserChange: (user: User) => void; onEditProfile: () => void; onThemes: () => void; onDeleteAccount: () => Promise<void>;
}) {
  const t = useT(settings);
  const tc = useT(common);
  const [deleting, setDeleting] = useState(false);
  const [appearance, setAppearance] = useAppearance();
  const custom = themeById(appearance);
  const [showEmail, setShowEmail] = useState(false);
  const [notifications, setNotifications] = useNotificationPrefs();
  const [windowPrefs, setWindowPrefs] = useWindowPrefs();
  const motion = useMotionPrefs();
  const traySupported = useTraySupported();
  return <>
    <section className={styles.accountCard}>
      <ProfileBanner user={user} />
      <div className={styles.accountIdentity}>
        <Avatar name={user.name} src={user.avatar} still={user.avatarStill} size="xl" status="online" className="profile-avatar" />
        <div><strong>{user.name}</strong><span>{user.email}</span></div>
        <button className="button primary small" onClick={onEditProfile}>{t("editProfile")}</button>
      </div>
      <dl className={styles.accountFields}>
        <div><dt>{t("displayName")}</dt><dd>{user.name}</dd><button className="button secondary small" onClick={onEditProfile}>{tc("edit")}</button></div>
        <div><dt>{t("email")}</dt><dd>{showEmail ? user.email : maskEmail(user.email ?? "")}</dd><button className="link-button" onClick={() => setShowEmail(!showEmail)}>{showEmail ? t("hide") : t("show")}</button></div>
        <div className={styles.withIcon}><KeyRound size={20} /><dt>{t("login")}</dt><dd>Google</dd><span className="status-chip">{t("connected")}</span></div>
      </dl>
    </section>

    <section aria-labelledby="appearance-title">
      <h2 id="appearance-title" className="settings-section-title">{t("appearance")}</h2>
      <RadioCards name="appearance" value={appearance} options={appearanceOptions.map(option => ({ value: option.value, label: t(option.label) }))} onChange={setAppearance} />
      {custom && <p className="field-help">{t.rich("importedThemeInUse", { name: custom.name, link: <button className="link-button" onClick={onThemes}>{t("seeThemes")}</button> })}</p>}
      <LanguageField onUserChange={onUserChange} />
    </section>

    <section aria-labelledby="light-mode-title">
      <h2 id="light-mode-title" className="settings-section-title">{t("lightMode")}</h2>
      <RadioCards<MotionPreset | "custom"> name="motion-preset" value={motion.preset}
        options={[{ value: "full", label: t("presetFull") }, { value: "light", label: t("presetLight") }]}
        onChange={preset => { if (preset !== "custom") setMotionPreset(preset); }} />
      <p className="field-help">{t(motion.preset === "full" ? "presetFullHelp" : motion.preset === "light" ? "presetLightHelp" : "presetCustom")}</p>
      <div className="switch-list">
        <Switch id="gifs-always" checked={motion.gifs} onChange={setGifsAlways} label={t("gifsAlways")} description={t("gifsAlwaysHelp")} />
        <Switch id="reduce-animations" checked={!motion.animations} onChange={reduce => setAnimations(!reduce)} label={t("reduceAnimations")} description={t("reduceAnimationsHelp")} />
      </div>
    </section>

    <section aria-labelledby="notifications-title">
      <h2 id="notifications-title" className="settings-section-title">{t("notifications")}</h2>
      <div className="switch-list">
        <Switch id="desktop-notifications" checked={notifications.desktop} onChange={desktop => {
          setNotifications({ desktop });
          if (desktop) void requestDesktopPermission();
        }} label={t("desktopNotifications")} description={t("desktopNotificationsHelp")} />
        <Switch id="message-sounds" checked={notifications.messageSounds} onChange={messageSounds => setNotifications({ messageSounds })} label={t("messageSounds")} description={t("messageSoundsHelp")} />
        <Switch id="voice-join" checked={notifications.voiceJoin} onChange={voiceJoin => setNotifications({ voiceJoin })} label={t("voiceJoin")} description={t("voiceJoinHelp")} />
      </div>
    </section>

    {traySupported && <section aria-labelledby="window-title">
      <h2 id="window-title" className="settings-section-title">{t("window")}</h2>
      <div className="switch-list">
        <Switch id="close-to-tray" checked={windowPrefs.closeToTray} onChange={closeToTray => setWindowPrefs({ closeToTray })}
          label={t("closeToTray")} description={t("closeToTrayHelp")} />
      </div>
    </section>}

    <Updates />

    <YourData />

    <section className={styles.dangerZone}>
      <div><h2>{t("deleteAccount")}</h2><p>{t("deleteAccountHelp")}</p></div>
      <button className="button danger" aria-haspopup="dialog" onClick={() => setDeleting(true)}>{t("deleteAccount")}</button>
    </section>
    {deleting && <DeleteAccountDialog onConfirm={onDeleteAccount} onClose={() => setDeleting(false)} />}
  </>;
}

/** Saves the export as a JSON file: in Downloads in the app, or as a download in the browser. */
async function saveDataExport(data: unknown): Promise<string | null> {
  const contents = JSON.stringify(data, null, 2) + "\n";
  if (isTauri()) return invoke<string>("save_data_export", { contents });
  const url = URL.createObjectURL(new Blob([contents], { type: "application/json" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: "noxxie-meus-dados.json" });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return null;
}

/** "Baixar meus dados": a copy of everything the account keeps (LGPD). */
function YourData() {
  const t = useT(settings);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ saved?: string; error?: string }>({});
  async function download() {
    setBusy(true); setResult({});
    try {
      const saved = await saveDataExport(await api.exportData());
      if (saved) setResult({ saved });
    } catch (cause) { setResult({ error: typeof cause === "string" ? nativeErrorMessage(cause) : message(cause) }); }
    finally { setBusy(false); }
  }
  return <section aria-labelledby="your-data-title">
    <h2 id="your-data-title" className="settings-section-title">{t("yourData")}</h2>
    <p className="field-help">{t("yourDataHelp")}</p>
    <div className="button-row">
      <button className="button secondary small" disabled={busy} onClick={() => void download()}><Download size={16} />{busy ? t("preparingData") : t("downloadData")}</button>
    </div>
    {result.saved && <p className="notice" role="status">{t.rich("dataSaved", { path: <code>{result.saved}</code> })}</p>}
    {result.error && <p className="inline-error" role="alert">{result.error}</p>}
  </section>;
}

/**
 * Confirms deleting the account. Servers where the person is alone go with
 * it; owning one with other people makes the API refuse, and the reason shows here.
 */
function DeleteAccountDialog({ onConfirm, onClose }: { onConfirm: () => Promise<void>; onClose: () => void }) {
  const t = useT(settings);
  const tc = useT(common);
  const ref = useRef<HTMLDialogElement>(null);
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  async function confirm() {
    setBusy(true); setError("");
    try { await onConfirm(); }
    catch (cause) { setError(message(cause)); setBusy(false); }
  }
  // Escape closes this dialog only, not the settings behind it.
  return <dialog ref={ref} className="action-dialog" aria-labelledby="delete-account-title"
    onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); event.preventDefault(); if (!busy) onClose(); } }}
    onClick={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="dialog-heading"><h2 id="delete-account-title">{t("deleteAccountTitle")}</h2></div>
    <p className="lede">{t("deleteAccountText")}</p>
    <p className="field-help">{t("deleteAccountServers")}</p>
    <p className="field-help">{t("deleteAccountExport")}</p>
    <label className="checkbox-label">
      <input type="checkbox" checked={understood} disabled={busy} onChange={event => setUnderstood(event.target.checked)} />
      {t("deleteAccountUnderstand")}
    </label>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <div className="dialog-actions">
      <button type="button" className="button secondary" autoFocus disabled={busy} onClick={onClose}>{tc("cancel")}</button>
      <button type="button" className="button danger" disabled={busy || !understood} onClick={() => void confirm()}><Trash2 size={16} />{busy ? t("deletingAccount") : t("deleteAccount")}</button>
    </div>
  </dialog>;
}

/**
 * The interface language. It changes at once and is saved to the account, so
 * other devices use it too; "system" follows the operating system.
 */
function LanguageField({ onUserChange }: { onUserChange: (user: User) => void }) {
  // Shows the choice again when the language changes elsewhere (another device).
  const t = useT(settings);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const value = getLanguagePreference() ?? "system";

  async function choose(choice: string) {
    const language: LanguagePreference = isLocale(choice) ? choice : null;
    const previous = getLanguagePreference();
    setLanguagePreference(language);
    setSaving(true);
    setError("");
    try {
      onUserChange(await api.updateProfile({ language }));
    } catch (cause) {
      setLanguagePreference(previous);
      setError(message(cause));
    } finally {
      setSaving(false);
    }
  }

  return <div className="field narrow">
    <label htmlFor="language">{t("language")}</label>
    <select id="language" value={value} disabled={saving} onChange={event => void choose(event.target.value)}>
      <option value="system">{t("languageSystem", { language: LOCALE_NAMES[systemLocale()] })}</option>
      {LOCALES.map(code => <option key={code} value={code} lang={code}>{LOCALE_NAMES[code]}</option>)}
    </select>
    {error && <p className="inline-error" role="alert">{error}</p>}
  </div>;
}

/** Installed version, update channel and a "look now" button. Only in the app. */
function Updates() {
  const t = useT(updates);
  const version = useAppVersion();
  const supported = useUpdaterSupported();
  const [channel, setChannel] = useUpdateChannel();
  const update = useUpdateState();
  const [looking, setLooking] = useState(false);
  if (!version) return null;
  const busy = looking || update.status === "downloading" || update.status === "installing";
  const result = looking ? t("looking")
    : update.version ? t(update.status === "downloading" || update.status === "installing" ? "versionInstalling" : "versionAvailable", { version: update.version })
    : update.checkedAt ? t("upToDate") : "";
  return <section aria-labelledby="updates-title">
    <h2 id="updates-title" className="settings-section-title">{t("title")}</h2>
    <p className="field-help">{t("installedVersion", { version })}</p>
    {supported ? <>
      <RadioCards name="update-channel" value={channel} onChange={setChannel}
        options={UPDATE_CHANNELS.map(option => ({ value: option.value, label: <span className="choice-text"><strong>{t(option.label)}</strong><small>{t(option.hint)}</small></span> }))} />
      <div className="button-row">
        <button className="button secondary small" disabled={busy} onClick={() => { setLooking(true); void lookForUpdates().finally(() => setLooking(false)); }}><RefreshCw size={16} />{t("lookForUpdates")}</button>
        {result && <span className="field-help" role="status">{result}</span>}
      </div>
    </> : <p className="field-help">{t("noSelfUpdate")}</p>}
  </section>;
}

const changeGroups: { key: "added" | "improved" | "fixed"; title: SettingsMessage }[] = [
  { key: "added", title: "changesAdded" },
  { key: "improved", title: "changesImproved" },
  { key: "fixed", title: "changesFixed" },
];

/** The changelog in plain language, newest first, marking the installed version. */
function WhatsNew() {
  const t = useT(settings);
  // The app reports its own version; the web build uses the one it was built with.
  const installed = useAppVersion() ?? bundledVersion;
  return <>{CHANGELOG.map(entry => {
    const current = entry.version === installed;
    const id = `release-${entry.version.replace(/\W/g, "-")}`;
    return <section key={entry.version} className={`${styles.releaseCard} ${current ? "current" : ""}`} aria-labelledby={id}>
      <div className={styles.sectionRow}>
        <h2 id={id} className="settings-section-title">{t("releaseVersion", { version: entry.version })}</h2>
        {current && <span className="status-chip brand">{t("yourVersion")}</span>}
      </div>
      <p className="field-help"><time dateTime={entry.date}>{releaseDate(entry.date)}</time></p>
      {changeGroups.filter(group => entry[group.key]?.length).map(group => <div key={group.key} className={styles.releaseGroup}>
        <h3>{t(group.title)}</h3>
        <ul>{entry[group.key]!.map(change => <li key={change["pt-BR"]}>{change[t.locale]}</li>)}</ul>
      </div>)}
    </section>;
  })}</>;
}

function collapse(value: string) {
  return value.split(/\s+/).filter(Boolean).join(" ");
}

/** The saved value stays in Portuguese, as the API keeps it; only the label is translated. */
const PRONOUN_OPTIONS: { value: string; label: SettingsMessage }[] = [
  { value: "", label: "pronounsNone" },
  { value: "ela/dela", label: "pronounsShe" },
  { value: "ele/dele", label: "pronounsHe" },
  { value: "elu/delu", label: "pronounsThey" },
  { value: "ela/dela e ele/dele", label: "pronounsSheHe" },
  { value: "qualquer pronome", label: "pronounsAny" },
];

/** Same rules as the API, so most mistakes are caught before saving. */
export function profileErrors(name: string, pronouns: string, bio: string) {
  const errors: Partial<Record<"name" | "pronouns" | "bio", string>> = {};
  const display = collapse(name);
  if (!display || [...display].length > 32) errors.name = settings.t("nameLength");
  if ([...collapse(pronouns)].length > 40) errors.pronouns = settings.t("pronounsLength");
  if ([...bio.trim()].length > 190) errors.bio = settings.t("bioLength");
  return errors;
}

function Profile({ user, onUserChange }: { user: User; onUserChange: (user: User) => void }) {
  const t = useT(settings);
  const tc = useT(common);
  const saved = { name: user.name, pronouns: user.pronouns || "", bio: user.bio || "", banner: user.banner || "brand" };
  const [name, setName] = useState(saved.name);
  const [pronouns, setPronouns] = useState(saved.pronouns);
  const [bio, setBio] = useState(saved.bio);
  const [banner, setBanner] = useState<BannerColor>(saved.banner);
  // A GIF chosen for the avatar or banner; null removes it, undefined keeps it.
  const [avatarGif, setAvatarGif] = useState<GifChoice | null | undefined>(undefined);
  const [bannerGif, setBannerGif] = useState<GifChoice | null | undefined>(undefined);
  const [picking, setPicking] = useState<"avatar" | "banner" | null>(null);
  const closePicker = useCallback(() => setPicking(null), []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [touched, setTouched] = useState(false);
  const errors = profileErrors(name, pronouns, bio);
  const invalid = Object.keys(errors).length > 0;
  const changed = collapse(name) !== saved.name || collapse(pronouns) !== saved.pronouns || bio.trim() !== saved.bio || banner !== saved.banner
    || avatarGif !== undefined || bannerGif !== undefined;
  const discard = () => {
    setName(saved.name); setPronouns(saved.pronouns); setBio(saved.bio); setBanner(saved.banner);
    setAvatarGif(undefined); setBannerGif(undefined); setPicking(null);
    setError(""); setTouched(false);
  };
  const gifAvatar = avatarGif !== undefined ? !!avatarGif : user.avatarSource === "gif";
  const gifBanner = bannerGif !== undefined ? !!bannerGif : !!user.bannerGif;
  // Clicking the button of the open picker closes it instead of reopening it.
  const keepOpen = (which: "avatar" | "banner") => (event: { stopPropagation: () => void }) => { if (picking === which) event.stopPropagation(); };

  async function save(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (invalid || !changed || saving) return;
    setSaving(true); setError(""); setDone(false);
    try {
      const changes: ProfileUpdate = { name: collapse(name), pronouns: collapse(pronouns), bio: bio.trim(), banner };
      if (avatarGif !== undefined) changes.avatarGif = avatarGif;
      if (bannerGif !== undefined) changes.bannerGif = bannerGif;
      const next = await api.updateProfile(changes);
      onUserChange(next);
      setName(next.name); setPronouns(next.pronouns || ""); setBio(next.bio || ""); setBanner(next.banner || "brand");
      setAvatarGif(undefined); setBannerGif(undefined);
      setTouched(false); setDone(true);
    } catch (cause) { setError(message(cause)); }
    finally { setSaving(false); }
  }

  const show = (field: keyof typeof errors) => (touched || field !== "name") && errors[field];
  const preview: User = { ...user, name: collapse(name) || user.name, pronouns: collapse(pronouns), bio: bio.trim(), banner };
  if (avatarGif) Object.assign(preview, { avatar: avatarGif.url, avatarStill: avatarGif.still, avatarSource: "gif" });
  else if (avatarGif === null && user.avatarSource === "gif") Object.assign(preview, { avatar: null, avatarStill: null, avatarSource: null });
  if (bannerGif !== undefined) Object.assign(preview, { bannerGif: bannerGif?.url ?? null, bannerStill: bannerGif?.still ?? null });
  return <div className={styles.profileLayout}>
    <form className="stack-form" noValidate onSubmit={save} onChange={() => setDone(false)}>
      <div className="field"><label htmlFor="profile-name">{t("displayName")}</label>
        <input id="profile-name" maxLength={64} value={name} aria-invalid={!!show("name")} aria-describedby="profile-name-help" onChange={e => setName(e.target.value)} onBlur={() => setTouched(true)} />
        {show("name") ? <small id="profile-name-help" className="field-error">{errors.name}</small> : <small id="profile-name-help">{t("nameHelp")}</small>}
      </div>
      <div className="field"><label htmlFor="profile-pronouns">{t("pronouns")}</label>
        <select id="profile-pronouns" value={pronouns} aria-invalid={!!show("pronouns")} onChange={e => setPronouns(e.target.value)}>
          {PRONOUN_OPTIONS.map(option => <option key={option.value} value={option.value}>{t(option.label)}</option>)}
          {/* Keep previously saved free-text values until the person chooses a preset. */}
          {saved.pronouns && !PRONOUN_OPTIONS.some(option => option.value === saved.pronouns)
            && <option value={saved.pronouns}>{saved.pronouns}</option>}
        </select>
        {show("pronouns") && <small className="field-error">{errors.pronouns}</small>}
      </div>
      {/* Uploading a photo and the unique username: issue #7. */}
      <div className={`field ${styles.gifField}`}><span className="field-label">{t("avatar")}</span>
        <div className="button-row">
          <button type="button" className="button primary small" aria-haspopup="dialog" aria-expanded={picking === "avatar"} onPointerDown={keepOpen("avatar")}
            onClick={() => setPicking(picking === "avatar" ? null : "avatar")}>{gifAvatar ? t("changeGif") : t("chooseGif")}</button>
          {gifAvatar && <button type="button" className="link-button" onClick={() => { setAvatarGif(null); setDone(false); }}>{t("removeGif")}</button>}
        </div>
        {picking === "avatar" && <GifPicker label={t("avatarGif")} confirmLabel={t("useAsAvatar")} onClose={closePicker}
          onPick={gif => { setAvatarGif(gif); setPicking(null); setDone(false); }} />}
        <small>{t("avatarHelp")}</small>
      </div>
      <fieldset className={`field ${styles.colorField}`}><legend className="field-label">{t("bannerColor")}</legend>
        <div className={styles.colorSwatches}>{BANNER_COLORS.map(color => <label key={color.id} title={color.name} style={{ background: color.value }} className={banner === color.id ? "checked" : ""}>
          <input type="radio" name="banner" className="sr-only" checked={banner === color.id} onChange={() => setBanner(color.id)} /><span className="sr-only">{color.name}</span>
        </label>)}</div>
      </fieldset>
      <div className={`field ${styles.gifField}`}><span className="field-label">{t("bannerGif")}</span>
        <div className="button-row">
          <button type="button" className="button secondary small" aria-haspopup="dialog" aria-expanded={picking === "banner"} onPointerDown={keepOpen("banner")}
            onClick={() => setPicking(picking === "banner" ? null : "banner")}>{gifBanner ? t("changeGif") : t("chooseGif")}</button>
          {gifBanner && <button type="button" className="link-button" onClick={() => { setBannerGif(null); setDone(false); }}>{t("removeGif")}</button>}
        </div>
        {picking === "banner" && <GifPicker label={t("bannerGif")} confirmLabel={t("useOnBanner")} onClose={closePicker}
          onPick={gif => { setBannerGif(gif); setPicking(null); setDone(false); }} />}
        <small>{t("bannerGifHelp")}</small>
      </div>
      <div className="field"><label htmlFor="profile-bio">{t("aboutMe")}</label>
        <textarea id="profile-bio" rows={4} maxLength={190} value={bio} aria-invalid={!!show("bio")} onChange={e => setBio(e.target.value)} />
        {show("bio") ? <small className="field-error">{errors.bio}</small> : <small className={styles.counter}>{[...bio].length}/190</small>}
      </div>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {done && !changed && <p className="field-success" role="status">{t("profileSaved")}</p>}
      <div className="button-row">
        <button className="button primary" type="submit" disabled={!changed || saving || (touched && invalid)}>{saving ? tc("saving") : t("saveChanges")}</button>
        <button type="button" className="button secondary" disabled={!changed || saving} onClick={discard}>{t("discard")}</button>
      </div>
    </form>
    <aside aria-label={t("profilePreview")}>
      <span className="field-label">{t("preview")}</span>
      <div className="profile-preview">
        <ProfileSummary user={preview} subtitle={[user.email, preview.pronouns].filter(Boolean).join(" · ")} />
      </div>
    </aside>
  </div>;
}

/** Why the Discord activity is (or isn't) showing up. */
export function presenceHelp(status: DiscordStatus) {
  const account = status.account;
  if (!account?.shareActivity) return settings.t("presenceHidden");
  if (!status.presence) return settings.t("presenceNoBot");
  if (!account.presenceSeen) return settings.t("presenceNotSeen");
  return settings.t("presenceSyncing");
}

function Connections({ realtime }: { realtime?: Realtime }) {
  const t = useT(settings);
  const tc = useT(common);
  const [status, setStatus] = useState<DiscordStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [showCall, setShowCall] = useShowCallOnDiscord();

  const load = useCallback(() => api.discord()
    .then(result => { setStatus(result); setError(""); if (result.account) setWaiting(false); })
    .catch(cause => setError(message(cause))), []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => realtime?.onEvent(event => {
    if (event.type === "discord.updated" && !event.serverId) void load();
  }), [realtime, load]);
  // Back from the browser after authorizing.
  useEffect(() => {
    if (!waiting) return;
    const refresh = () => void load();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [waiting, load]);

  async function act(action: () => Promise<unknown>) {
    setBusy(true); setError("");
    try { await action(); await load(); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }

  const account = status?.account;
  return <section className={styles.connectionCard} aria-labelledby="discord-connection-title">
    <div className={styles.sectionRow}>
      <h2 id="discord-connection-title" className="settings-section-title">Discord</h2>
      {account && <span className="status-chip">{t("connected")}</span>}
    </div>
    {!status && !error && <p className="muted" role="status">{tc("loading")}</p>}
    {status && !status.enabled && <p className="muted">{t("discordNotConfigured")}</p>}
    {status?.enabled && !account && <>
      <p className="field-help">{t("discordIntro")}</p>
      {waiting && <p className="notice" role="status">{t("discordWaiting")}</p>}
      <div className="button-row"><button className="button primary" disabled={busy} onClick={() => void act(async () => { await openExternal((await api.linkDiscord()).url); setWaiting(true); })}><ExternalLink size={16} />{t("connectDiscord")}</button></div>
    </>}
    {account && status && <>
      <div className="connection-identity">
        <Avatar name={account.displayName || account.username} src={account.avatar} size="lg" />
        <div><strong>{account.displayName || account.username}</strong><span>@{account.username}</span></div>
        <button className="button secondary small" disabled={busy} onClick={() => void act(() => api.unlinkDiscord())}>{t("disconnect")}</button>
      </div>
      <div className="switch-list">
        <Switch id="discord-activity" checked={account.shareActivity} disabled={busy} onChange={share => void act(() => api.updateDiscord({ shareActivity: share }))}
          label={t("shareActivity")} description={t("shareActivityHelp")} />
        <Switch id="discord-avatar" checked={!!account.useAvatar} disabled={busy} onChange={useAvatar => void act(() => api.updateDiscord({ useAvatar }))}
          label={t("useDiscordAvatar")} description={t("useDiscordAvatarHelp")} />
      </div>
      <p className="field-help" role="status">{presenceHelp(status)}</p>
    </>}
    {status?.enabled && status.clientId && <div className="switch-list">
      <Switch id="discord-call-presence" checked={showCall} onChange={setShowCall}
        label={t("callPresence")}
        description={t("callPresenceHelp")} />
    </div>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </section>;
}

/** The app's own themes; `by` is the key of a text, or null for just "noxxie". */
const builtInThemes: { id: Appearance; name: SettingsMessage; by: SettingsMessage | null }[] = [
  { id: "system", name: "appearanceSystem", by: "themeByDefault" },
  { id: "light", name: "appearanceLight", by: null },
  { id: "dark", name: "appearanceDark", by: null },
];

const exampleJson = JSON.stringify(THEME_EXAMPLE, null, 2);

/**
 * Saves a template with every color, based on the light or dark theme in use.
 * Returns where the file went in the desktop app, or null in the browser.
 */
async function downloadTemplate(): Promise<string | null> {
  const base = document.documentElement.dataset.theme === "light" ? "light" : "dark";
  const contents = JSON.stringify(themeTemplate(base), null, 2) + "\n";
  // The desktop webview ignores <a download>, so the app writes the file.
  if (isTauri()) return invoke<string>("save_theme_template", { contents });
  const url = URL.createObjectURL(new Blob([contents], { type: "application/json" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: "tema-noxxie.json" });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return null;
}

function readText(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new ThemeError(settings.t("readFileFailed")));
    reader.readAsText(file);
  });
}

function ThemePreview({ theme }: { theme: CustomTheme }) {
  const colors = resolveTheme(theme.base, theme.colors).colors;
  return <div className={styles.themePreview} aria-hidden="true" style={{ background: colors.surface, borderColor: colors.line }}>
    <span style={{ background: colors["surface-sunken"] }} /><span style={{ background: colors.ink }} /><span style={{ background: colors["ink-muted"] }} /><span style={{ background: colors.brand }} />
  </div>;
}

function Themes() {
  const t = useT(settings);
  const tc = useT(common);
  const [appearance, setAppearance] = useAppearance();
  const { themes } = useThemes();
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [imported, setImported] = useState<CustomTheme | null>(null);
  const [template, setTemplate] = useState<{ saved?: string; error?: string }>({});
  const picker = useRef<HTMLInputElement>(null);

  async function saveTemplate() {
    setTemplate({});
    try {
      const saved = await downloadTemplate();
      if (saved) setTemplate({ saved });
    } catch (cause) { setTemplate({ error: typeof cause === "string" ? nativeErrorMessage(cause) : message(cause) }); }
  }

  async function load(read: () => Promise<CustomTheme>) {
    setBusy(true); setError(""); setImported(null);
    try { setImported(addTheme(await read())); return true; }
    catch (cause) { setError(cause instanceof ThemeError ? cause.message : message(cause)); return false; }
    finally { setBusy(false); }
  }

  function importFile(file: File | undefined) {
    if (!file) return;
    void load(async () => {
      if (file.size > MAX_THEME_BYTES) throw new ThemeError(themeMessages.t("tooBig"));
      if (!/\.json$/i.test(file.name) && file.type !== "application/json") throw new ThemeError(t("chooseJson"));
      return parseTheme(await readText(file));
    });
  }

  return <>
    <section className={styles.importCard} aria-labelledby="import-title">
      <h2 id="import-title">{t("importTheme")}</h2>
      <div className={`${styles.dropzone} ${dragging ? styles.dragging : ""}`} aria-busy={busy}
        onDragOver={event => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={event => { event.preventDefault(); setDragging(false); importFile(event.dataTransfer.files[0]); }}>
        <span className={styles.dropzoneIcon}><Upload size={20} /></span>
        <strong>{t("dropTheme")}</strong>
        <small>{t("dropThemeHint")}</small>
        <input ref={picker} type="file" accept=".json,application/json" className="sr-only" tabIndex={-1} aria-label={t("themeFile")}
          onChange={event => { importFile(event.target.files?.[0]); event.target.value = ""; }} />
        <button type="button" className="button secondary small" disabled={busy} onClick={() => picker.current?.click()}>{t("chooseFile")}</button>
      </div>
      <div className="divider"><span>{t("orPasteLink")}</span></div>
      <form className="inline-form" onSubmit={event => { event.preventDefault(); if (link.trim()) void load(() => fetchTheme(link)).then(ok => { if (ok) setLink(""); }); }}>
        <label className="sr-only" htmlFor="theme-url">{t("themeLink")}</label>
        <input id="theme-url" type="url" placeholder="https://" value={link} onChange={event => setLink(event.target.value)} />
        <button className="button secondary" disabled={busy || !link.trim()}>{busy ? t("importing") : t("import")}</button>
      </form>
      {error && <p className="inline-error" role="alert">{t("importFailed", { error })}</p>}
      {imported && <div className="notice" role="status"><p>
        <strong>{t("themeImported", { name: imported.name })}</strong>
        {imported.adjusted.length
          ? t.rich("colorsAdjusted", {
            count: imported.adjusted.length,
            colors: imported.adjusted.map(token => <code key={token}>{token}</code>).reduce<ReactNode[]>((all, item, i) => i ? [...all, ", ", item] : [item], []),
          })
          : t("allColorsReadable")}
      </p></div>}
    </section>

    <section aria-labelledby="your-themes-title">
      <h2 id="your-themes-title" className="settings-section-title">{t("yourThemes")}</h2>
      <div className={styles.themeGrid}>
        {builtInThemes.map(theme => <article key={theme.id} className={`${styles.themeCard} ${appearance === theme.id ? "selected" : ""}`}>
          <div className={`${styles.themePreview} preview-${theme.id}`} aria-hidden="true"><span /><span /><span /><span /></div>
          <strong>{t(theme.name)}</strong><small>{theme.by ? t(theme.by) : "noxxie"}</small>
          {appearance === theme.id ? <span className="status-chip brand">{t("inUse")}</span> : <button className="button secondary small" aria-label={t("useTheme", { name: t(theme.name) })} onClick={() => setAppearance(theme.id)}>{t("use")}</button>}
        </article>)}
        {themes.map(theme => {
          const id = `theme:${theme.id}` as const;
          return <article key={theme.id} className={`${styles.themeCard} ${appearance === id ? "selected" : ""}`}>
            <ThemePreview theme={theme} />
            <strong>{theme.name}</strong><small>{[theme.author && t("byAuthor", { author: theme.author }), theme.base === "dark" ? t("baseDark") : t("baseLight")].filter(Boolean).join(" · ")}</small>
            <div className="button-row">
              {appearance === id ? <span className="status-chip brand">{t("inUse")}</span> : <button className="button secondary small" aria-label={t("useTheme", { name: theme.name })} onClick={() => setAppearance(id)}>{t("use")}</button>}
              <button className="link-button subtle" aria-label={t("removeTheme", { name: theme.name })} onClick={() => { removeTheme(theme.id); if (imported?.id === theme.id) setImported(null); }}>{tc("remove")}</button>
            </div>
          </article>;
        })}
      </div>
    </section>

    <section aria-labelledby="theme-howto-title">
      <div className={styles.sectionRow}>
        <h2 id="theme-howto-title" className="settings-section-title">{t("howToTheme")}</h2>
        <button type="button" className="link-button" onClick={() => void saveTemplate()}><Download size={16} />{t("downloadTemplate")}</button>
      </div>
      {template.saved && <p className="notice" role="status">{t.rich("templateSaved", { path: <code>{template.saved}</code> })}</p>}
      {template.error && <p className="inline-error" role="alert">{template.error}</p>}
      <p className="field-help">
        {t.rich("howToThemeHelp", { hex: <code>#rrggbb</code>, light: <code>light</code>, dark: <code>dark</code> })}
      </p>
      <pre className={styles.codeBlock}><code>{exampleJson}</code></pre>
      <details className="token-list"><summary>{t("colorNames")}</summary><p>{THEME_TOKENS.map(token => <code key={token}>{token}</code>)}</p></details>
    </section>
  </>;
}
