import { useEffect, useState } from "react";
import { Puzzle, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { useT } from "@/i18n";
import { gameOverlayMessages } from "@/locales/gameOverlay";
import { gameOverlay, type GnomeMode, type GnomeSetup, type OverlayPerson, type RunningApp } from "@/lib/gameOverlay";
import { useGnomeOverlayMode, useGnomeOverlaySetup } from "@/hooks/useGameOverlay";
import {
  MIN_OPACITY, OVERLAY_LAYOUTS, addGame, chooseLayout, resetOverlayPosition, useGameOverlayPrefs, type GameOverlayLayout,
  type GameOverlayPrefs,
} from "@/lib/gameOverlayPrefs";
import { VoiceWidget } from "@/features/voice/GameOverlay";
import previewStyles from "@/features/voice/GameOverlay/GameOverlay.module.css";
import { Keys } from "@/shared/ShortcutHint";
import { RadioCards, Switch } from "@/shared/ui";
import styles from "./GameOverlaySettings.module.css";

const LAYOUT_LABELS = { list: "layoutList", avatars: "layoutAvatarsShort", pill: "layoutPill" } as const;
const LAYOUT_HINTS = { list: "layoutListHint", avatars: "layoutAvatarsHint", pill: "layoutPillHint" } as const;
const LETTERS: Record<GameOverlayLayout, string> = { list: "A", avatars: "B", pill: "C" };

/** People for the preview, like the references: two speaking, one live, one muted. */
function samplePeople(you: string): OverlayPerson[] {
  const person = (peerId: string, name: string, extra: Partial<OverlayPerson> = {}): OverlayPerson => ({
    peerId, userId: peerId, name, avatar: null, avatarStill: null, speaking: false, muted: false, deafened: false,
    live: false, me: false, silenced: false, ...extra,
  });
  return [
    person("sample-ana", "Ana Souza", { speaking: true }),
    person("sample-diego", "Diego Rocha", { speaking: true, live: true }),
    person("sample-you", you, { me: true }),
    person("sample-carla", "Carla Mendes", { muted: true }),
    person("sample-bruno", "Bruno Lima"),
  ];
}

/** The preview of the widget over a game-like backdrop, as the overlay places it. */
function Preview({ prefs, you }: { prefs: GameOverlayPrefs; you: string }) {
  const t = useT(gameOverlayMessages);
  const widget = <div style={{ opacity: prefs.opacity / 100 }}>
    <VoiceWidget people={samplePeople(you)} room={t("previewRoom")} layout={prefs.layout} showUsers={prefs.showUsers} avatarSize={prefs.avatarSize} />
  </div>;
  return <figure className={styles.previewFigure}>
    <figcaption className="settings-section-title">{t("preview")}</figcaption>
    <div className={previewStyles.preview} aria-hidden="true">
      {prefs.layout === "pill"
        ? <div className={previewStyles.previewTop}>{widget}</div>
        : prefs.layout === "avatars" ? <div className={previewStyles.previewSide}>{widget}</div> : widget}
    </div>
  </figure>;
}

type AppsState = { status: "loading" } | { status: "failed" } | { status: "ready"; apps: RunningApp[] };

/** "Adicione-o!": picks a game among the apps open now. */
export function AddGame({ known, onDone }: { known: Record<string, unknown>; onDone: () => void }) {
  const t = useT(gameOverlayMessages);
  const [state, setState] = useState<AppsState>({ status: "loading" });
  const [picked, setPicked] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setState({ status: "loading" });
    gameOverlay.apps()
      .then(apps => { if (live) setState({ status: "ready", apps }); })
      .catch(() => { if (live) setState({ status: "failed" }); });
    return () => { live = false; };
  }, [attempt]);

  const apps = state.status === "ready" ? state.apps.filter(app => !(app.exe in known)) : [];
  const selected = apps.find(app => app.exe === picked) ?? apps[0];

  return <div className={styles.addGame} role="group" aria-labelledby="add-game-label">
    <label id="add-game-label" htmlFor="add-game-app" className="field-label">{t("addGameLabel")}</label>
    {state.status === "loading" && <p className={styles.muted} role="status">{t("addGameLoading")}</p>}
    {state.status === "failed" && <p className="inline-error" role="alert">{t("addGameFailed")}</p>}
    {state.status === "ready" && (apps.length
      ? <select id="add-game-app" value={selected?.exe ?? ""} onChange={event => setPicked(event.target.value)}>
        {apps.map(app => <option key={app.exe} value={app.exe}>{app.title} — {app.exe}</option>)}
      </select>
      : <p className={styles.muted}>{t("addGameNone")}</p>)}
    <small className={styles.muted}>{t("addGameHelp")}</small>
    <div className={styles.row}>
      <button type="button" className="button primary small" disabled={!selected}
        onClick={() => { if (selected) { addGame(selected.exe, selected.title); onDone(); } }}>{t("addGameAdd")}</button>
      <button type="button" className="button secondary small" onClick={() => setAttempt(value => value + 1)}>
        <RefreshCw size={14} aria-hidden />{t("addGameRefresh")}
      </button>
      <button type="button" className="button secondary small" onClick={onDone}>{t("addGameCancel")}</button>
    </div>
  </div>;
}

const GNOME_HINTS = {
  missing: "gnomeMissing",
  relogin: "gnomeRelogin",
  disabled: "gnomeDisabled",
  error: "gnomeError",
} as const;

/**
 * GNOME on Wayland: the overlay needs the app's GNOME Shell extension. Installs
 * it, says to log in again so GNOME loads it, then turns it on.
 */
export function GnomeSetupCard({ setup }: { setup: Exclude<GnomeSetup, "ready"> }) {
  const t = useT(gameOverlayMessages);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const run = (task: () => Promise<void>) => {
    setBusy(true);
    setFailed(false);
    void task()
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  };
  const check = <button type="button" className="button secondary small" disabled={busy} onClick={() => run(gameOverlay.refreshSupport)}>
    <RefreshCw size={14} aria-hidden />{t("gnomeCheck")}
  </button>;
  return <section aria-labelledby="overlay-gnome-title" className={styles.setupCard}>
    <h2 id="overlay-gnome-title" className={styles.setupTitle}><Puzzle size={18} aria-hidden />{t("gnomeTitle")}</h2>
    <p className={styles.muted}>{t(GNOME_HINTS[setup])}</p>
    <div className={styles.row}>
      {(setup === "missing" || setup === "error") && <button type="button" className="button primary small" disabled={busy} onClick={() => run(() => gameOverlay.setupGnome("install"))}>
        {t(setup === "error" ? "gnomeReinstall" : "gnomeInstall")}
      </button>}
      {setup === "disabled" && <button type="button" className="button primary small" disabled={busy} onClick={() => run(() => gameOverlay.setupGnome("enable"))}>
        {t("gnomeEnable")}
      </button>}
      {check}
    </div>
    {failed && <p className="field-error" role="alert">{t("gnomeFailed")}</p>}
  </section>;
}

/** GNOME on Wayland: XWayland by default, or the GNOME Shell extension. */
export function GnomeModePicker({ mode }: { mode: GnomeMode }) {
  const t = useT(gameOverlayMessages);
  const [failed, setFailed] = useState(false);
  const pick = (next: GnomeMode) => {
    setFailed(false);
    void gameOverlay.setGnomeMode(next).catch(() => setFailed(true));
  };
  return <section aria-labelledby="overlay-gnome-mode-title">
    <h2 id="overlay-gnome-mode-title" className="settings-section-title">{t("gnomeMode")}</h2>
    <div className={styles.layoutCards}>
      <RadioCards<GnomeMode> name="overlay-gnome-mode" value={mode} onChange={pick}
        options={(["xwayland", "extension"] as const).map(value => ({
          value,
          label: <span className={`choice-text ${styles.layoutOption}`}>
            <strong>{t(value === "xwayland" ? "gnomeModeXwayland" : "gnomeModeExtension")}</strong>
            <small>{t(value === "xwayland" ? "gnomeModeXwaylandHint" : "gnomeModeExtensionHint")}</small>
          </span>,
        }))} />
    </div>
    {failed && <p className="field-error" role="alert">{t("gnomeModeFailed")}</p>}
  </section>;
}

/** Settings of the overlay over games (Windows, and the Linux sessions that allow it). */
export function GameOverlaySettings({ userName, onShortcuts }: { userName: string; onShortcuts?: () => void }) {
  const t = useT(gameOverlayMessages);
  const gnomeMode = useGnomeOverlayMode();
  const gnomeSetup = useGnomeOverlaySetup();
  const [prefs, setPrefs] = useGameOverlayPrefs();
  const [adding, setAdding] = useState(false);
  const games = Object.entries(prefs.games).reverse();
  const addPrompt = <p className={styles.addPrompt}>
    {t.rich("addGamePrompt", { link: <button type="button" className="link-button" onClick={() => setAdding(true)}>{t("addGameLink")}</button> })}
  </p>;

  return <>
    {gnomeMode && <GnomeModePicker mode={gnomeMode} />}
    {gnomeMode === "extension" && gnomeSetup && gnomeSetup !== "ready" && <GnomeSetupCard setup={gnomeSetup} />}

    <section aria-labelledby="overlay-enable-title">
      <h2 id="overlay-enable-title" className="sr-only">{t("enable")}</h2>
      <Switch id="overlay-enabled" checked={prefs.enabled} onChange={enabled => setPrefs({ enabled })} label={t("enable")} description={t("enableHint")} />
    </section>

    <section aria-labelledby="overlay-layout-title">
      <h2 id="overlay-layout-title" className="settings-section-title">{t("layout")}</h2>
      <div className={styles.layoutCards}>
        <RadioCards<GameOverlayLayout> name="overlay-layout" value={prefs.layout} onChange={chooseLayout} disabled={!prefs.enabled}
          options={OVERLAY_LAYOUTS.map(layout => ({
            value: layout,
            label: <span className={`choice-text ${styles.layoutOption}`}>
              <strong>{LETTERS[layout]} · {t(LAYOUT_LABELS[layout])}</strong>
              <small>{t(LAYOUT_HINTS[layout])}</small>
            </span>,
          }))} />
      </div>
      <Preview prefs={prefs} you={userName} />
    </section>

    <section aria-labelledby="overlay-display-title" className="field-grid">
      <h2 id="overlay-display-title" className="sr-only">{t("showUsers")}</h2>
      <div className="field">
        <span className="field-label">{t("showUsers")}</span>
        <RadioCards<GameOverlayPrefs["showUsers"]> name="overlay-users" value={prefs.showUsers} onChange={showUsers => setPrefs({ showUsers })} disabled={!prefs.enabled}
          options={[{ value: "always", label: t("showUsersAlways") }, { value: "speaking", label: t("showUsersSpeaking") }]} />
      </div>
      <div className="field">
        <span className="field-label">{t("avatarSize")}</span>
        <RadioCards<GameOverlayPrefs["avatarSize"]> name="overlay-avatar" value={prefs.avatarSize} onChange={avatarSize => setPrefs({ avatarSize })} disabled={!prefs.enabled}
          options={[{ value: "small", label: t("avatarSmall") }, { value: "large", label: t("avatarLarge") }]} />
      </div>
      <div className="field">
        <label htmlFor="overlay-opacity">{t("opacity")}</label>
        <input id="overlay-opacity" type="range" min={MIN_OPACITY} max={100} step={5} value={prefs.opacity} disabled={!prefs.enabled}
          aria-valuetext={`${prefs.opacity}%`} onChange={event => setPrefs({ opacity: Number(event.currentTarget.value) })} />
        <small className="mono">{prefs.opacity}%</small>
      </div>
    </section>

    <section aria-labelledby="overlay-shortcuts-title">
      <h2 id="overlay-shortcuts-title" className="settings-section-title">{t("shortcuts")}</h2>
      <dl className={styles.shortcuts}>
        <div><dt>{t("shortcutInteractive")}</dt><dd><Keys accelerator={prefs.shortcut} /></dd></div>
        <div><dt>{t("shortcutToggle")}</dt><dd><Keys accelerator={prefs.toggleShortcut} /></dd></div>
      </dl>
      <p className="field-help">{t("shortcutsHelp")}</p>
      <div className={styles.row}>
        {onShortcuts && <button type="button" className="button secondary small" onClick={onShortcuts}>{t("changeInShortcuts")}</button>}
        <button type="button" className="button secondary small" disabled={!prefs.enabled} onClick={resetOverlayPosition}>
          <RotateCcw size={14} aria-hidden />{t("resetPosition")}
        </button>
      </div>
    </section>

    <section aria-labelledby="overlay-games-title">
      <h2 id="overlay-games-title" className="settings-section-title">{t("games")}</h2>
      <p className="field-help">{t("gamesHelp")}</p>
      {games.length === 0
        ? <div className={styles.emptyCard}><strong>{t("noGame")}</strong>{!adding && addPrompt}</div>
        : <>
          <ul className={styles.games}>
            {games.map(([exe, game]) => <li key={exe}>
              <div className={styles.game}>
                <Switch id={`overlay-game-${exe}`} checked={game.enabled} disabled={!prefs.enabled} label={game.name} description={exe}
                  onChange={enabled => setPrefs(current => ({ games: { ...current.games, [exe]: { ...game, enabled } } }))} />
              </div>
              <button type="button" className="icon-button" aria-label={t("gameRemove", { name: game.name })} title={t("gameRemove", { name: game.name })}
                onClick={() => setPrefs(current => ({ games: Object.fromEntries(Object.entries(current.games).filter(([key]) => key !== exe)) }))}>
                <Trash2 size={16} />
              </button>
            </li>)}
          </ul>
          {!adding && addPrompt}
        </>}
      {adding && <AddGame known={prefs.games} onDone={() => setAdding(false)} />}
    </section>
  </>;
}
