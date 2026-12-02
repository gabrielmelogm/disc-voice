import { useState, type KeyboardEvent } from "react";
import { Keyboard, RotateCcw, Trash2 } from "lucide-react";
import { useT } from "@/i18n";
import { gameOverlayMessages } from "@/locales/gameOverlay";
import { acceleratorFrom, acceleratorLabel } from "@/lib/voiceInput";
import type { OverlayPerson } from "@/lib/gameOverlay";
import {
  DEFAULT_POSITIONS, MIN_OPACITY, OVERLAY_LAYOUTS, useGameOverlayPrefs, type GameOverlayLayout, type GameOverlayPrefs,
} from "@/lib/gameOverlayPrefs";
import { useOverlayShortcutProblem } from "@/hooks/useGameOverlay";
import { VoiceWidget } from "@/features/voice/GameOverlay";
import previewStyles from "@/features/voice/GameOverlay/GameOverlay.module.css";
import { RadioCards, Switch } from "@/shared/ui";
import styles from "./GameOverlaySettings.module.css";

const LAYOUT_LABELS = { list: "layoutList", avatars: "layoutAvatars", pill: "layoutPill" } as const;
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

/** Records the shortcut: the next key pressed with its modifiers. */
function ShortcutRecorder({ value, onChange }: { value: string; onChange: (shortcut: string) => void }) {
  const t = useT(gameOverlayMessages);
  const [recording, setRecording] = useState(false);
  const keys = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!recording) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") { setRecording(false); return; }
    const shortcut = acceleratorFrom(event);
    if (!shortcut) return;
    setRecording(false);
    onChange(shortcut);
  };
  return <button type="button" id="overlay-shortcut" className="button secondary" aria-pressed={recording}
    onClick={() => setRecording(!recording)} onKeyDown={keys} onBlur={() => setRecording(false)}>
    <Keyboard size={16} aria-hidden />
    {recording ? t("shortcutRecord") : <kbd>{acceleratorLabel(value)}</kbd>}
  </button>;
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

/** Settings of the overlay over games (Windows). */
export function GameOverlaySettings({ userName }: { userName: string }) {
  const t = useT(gameOverlayMessages);
  const [prefs, setPrefs] = useGameOverlayPrefs();
  const problem = useOverlayShortcutProblem();
  const games = Object.entries(prefs.games).reverse();

  return <>
    <section aria-labelledby="overlay-enable-title">
      <h2 id="overlay-enable-title" className="sr-only">{t("enable")}</h2>
      <Switch id="overlay-enabled" checked={prefs.enabled} onChange={enabled => setPrefs({ enabled })} label={t("enable")} description={t("enableHint")} />
    </section>

    <section aria-labelledby="overlay-layout-title">
      <h2 id="overlay-layout-title" className="settings-section-title">{t("layout")}</h2>
      <RadioCards<GameOverlayLayout> name="overlay-layout" value={prefs.layout} onChange={layout => setPrefs({ layout })} disabled={!prefs.enabled}
        options={OVERLAY_LAYOUTS.map(layout => ({
          value: layout,
          label: <span className={styles.layoutOption}><strong>{LETTERS[layout]} · {t(LAYOUT_LABELS[layout])}</strong><small>{t(LAYOUT_HINTS[layout])}</small></span>,
        }))} />
      <Preview prefs={prefs} you={userName} />
    </section>

    <section aria-labelledby="overlay-display-title" className="field-grid">
      <h2 id="overlay-display-title" className="sr-only">{t("showUsers")}</h2>
      <div className="field">
        <span className="field-label" id="overlay-users-label">{t("showUsers")}</span>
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

    <section aria-labelledby="overlay-shortcut-title">
      <h2 id="overlay-shortcut-title" className="settings-section-title">{t("shortcut")}</h2>
      <div className={styles.row}>
        <ShortcutRecorder value={prefs.shortcut} onChange={shortcut => setPrefs({ shortcut })} />
        <button type="button" className="button secondary" disabled={!prefs.enabled}
          onClick={() => setPrefs({ positions: DEFAULT_POSITIONS, hidden: false })}>
          <RotateCcw size={16} aria-hidden />{t("resetPosition")}
        </button>
      </div>
      {problem
        ? <p className="inline-error" role="alert">{t(problem === "conflict" ? "shortcutConflict" : "shortcutFailed")}</p>
        : <p className="field-help">{t("shortcutHelp")}</p>}
    </section>

    <section aria-labelledby="overlay-games-title">
      <h2 id="overlay-games-title" className="settings-section-title">{t("games")}</h2>
      <p className="field-help">{t("gamesHelp")}</p>
      {games.length === 0
        ? <p className={styles.empty}>{t("gamesEmpty")}</p>
        : <ul className={styles.games}>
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
        </ul>}
    </section>
  </>;
}
