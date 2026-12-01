import { useEffect, useRef, useState } from "react";
import { MonitorUp, X } from "lucide-react";
import type { DrawMode, VoiceParticipant } from "@noxxie/shared";
import {
  SCREEN_FRAME_RATES, SCREEN_QUALITIES, type ScreenFrameRate, type ScreenOptions, type ScreenQuality,
} from "@/lib/voice";
import { useT } from "@/i18n";
import { common } from "@/locales/common";
import { voice } from "@/locales/voice";
import { Avatar, RadioCards, Switch } from "@/shared/ui";
import styles from "./ScreenShareDialog.module.css";

const FRAME_RATE_HINTS = {
  30: "frameRate30Hint",
  60: "frameRate60Hint",
} as const satisfies Record<ScreenFrameRate, string>;

/** The modes offered once others may draw ("only me" is the switch off). */
type OpenMode = Exclude<DrawMode, "onlyMe">;
const OPEN_MODES = {
  everyone: ["modeEveryone", "modeEveryoneShort"],
  chosen: ["modeChosen", "modeChosenShort"],
} as const satisfies Record<OpenMode, readonly [string, string]>;
const MODE_HINTS = {
  everyone: "modeEveryoneHint", chosen: "modeChosenHint", onlyMe: "modeOnlyMeHint",
} as const satisfies Record<DrawMode, string>;

/**
 * Asked every time the screen is shared: quality, frame rate, whether the
 * computer's audio goes with it, who may draw on it and whether the drawings
 * show over our own monitor. Starts from the last choices; confirming opens
 * the system picker.
 */
export function ScreenShareDialog({ initial, people, overlaySupported, onShare, onClose }: {
  initial: ScreenOptions;
  /** Everyone else in the call, one entry per account, to pick who draws. */
  people: VoiceParticipant[];
  /** The app can show the drawings over the shared monitor. */
  overlaySupported: boolean;
  onShare: (options: ScreenOptions) => void;
  onClose: () => void;
}) {
  const t = useT(voice);
  const tc = useT(common);
  const ref = useRef<HTMLDialogElement>(null);
  const [quality, setQuality] = useState<ScreenQuality>(initial.quality);
  const [frameRate, setFrameRate] = useState<ScreenFrameRate>(initial.frameRate);
  const [audio, setAudio] = useState(initial.audio);
  const [othersDraw, setOthersDraw] = useState(initial.draw.mode !== "onlyMe");
  const [openMode, setOpenMode] = useState<OpenMode>(initial.draw.mode === "chosen" ? "chosen" : "everyone");
  const [allowed, setAllowed] = useState<string[]>(initial.draw.allowed);
  const [overlay, setOverlay] = useState(initial.overlay);

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const mode: DrawMode = othersDraw ? openMode : "onlyMe";
  const pickMode = (next: OpenMode) => {
    // Picking people for the first time starts from whoever is here, so nobody loses the pen unasked.
    if (next === "chosen" && openMode === "everyone" && !allowed.length) setAllowed(people.map(p => p.user.id));
    setOpenMode(next);
  };
  const toggle = (userId: string, on: boolean) =>
    setAllowed(current => on ? [...current, userId] : current.filter(id => id !== userId));
  const share = () => {
    // Only who is in the call now: the server takes a short list.
    const present = new Set(people.map(p => p.user.id));
    onShare({
      quality, frameRate, audio, overlay,
      draw: { mode, allowed: mode === "chosen" ? allowed.filter(id => present.has(id)) : [] },
    });
  };

  return <dialog ref={ref} className={`action-dialog ${styles.screenShareDialog}`} aria-labelledby="screen-share-title"
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="dialog-heading"><h2 id="screen-share-title">{t("shareScreen")}</h2>
      <button type="button" className="icon-button" aria-label={tc("close")} onClick={onClose}><X size={20} /></button></div>
    <p className="lede">{t("pickerHint")}</p>
    <fieldset className="dialog-fieldset">
      <legend>{t("quality")}</legend>
      <RadioCards name="screen-quality" value={quality} onChange={setQuality}
        options={(Object.keys(SCREEN_QUALITIES) as ScreenQuality[]).map(value => ({
          value,
          label: <span className="choice-text"><strong>{value}</strong><small>{SCREEN_QUALITIES[value].label}</small></span>,
        }))} />
    </fieldset>
    <fieldset className="dialog-fieldset">
      <legend>{t("frameRate")}</legend>
      <RadioCards name="screen-frame-rate" value={String(frameRate)} onChange={value => setFrameRate(Number(value) as ScreenFrameRate)}
        options={SCREEN_FRAME_RATES.map(rate => ({
          value: String(rate),
          label: <span className="choice-text"><strong>{rate} fps</strong><small>{t(FRAME_RATE_HINTS[rate])}</small></span>,
        }))} />
      <p className="field-help">{t("biggerUsesMore")}</p>
    </fieldset>
    <Switch id="screen-share-audio" checked={audio} onChange={setAudio} label={t("shareComputerAudio")}
      description={t("shareComputerAudioHint")} />
    <fieldset className={`dialog-fieldset ${styles.draw}`}>
      <legend>{t("drawOnScreen")}</legend>
      <Switch id="screen-share-draw" checked={othersDraw} onChange={setOthersDraw} label={t("allowOthersToDraw")}
        description={t("allowOthersToDrawHint")} />
      {othersDraw && <RadioCards name="screen-draw-mode" value={openMode} onChange={pickMode}
        options={(Object.keys(OPEN_MODES) as OpenMode[]).map(value => ({
          value,
          label: <span className="choice-text"><strong>{t(OPEN_MODES[value][0])}</strong><small>{t(OPEN_MODES[value][1])}</small></span>,
        }))} />}
      <p className="field-help">{t(MODE_HINTS[mode])}</p>
      {mode === "chosen" && (people.length
        ? <ul className={styles.people} aria-label={t("whoCanDraw")}>
          {people.map(p => <li key={p.user.id}>
            <Avatar name={p.user.name} src={p.user.avatar} still={p.user.avatarStill} size="sm" />
            <span className={styles.name}>{p.user.name}</span>
            <input type="checkbox" role="switch" className="switch" checked={allowed.includes(p.user.id)}
              aria-label={t("allowToDraw", { name: p.user.name })} onChange={event => toggle(p.user.id, event.target.checked)} />
          </li>)}
        </ul>
        : <p className="field-help">{t("nobodyElseYet")}</p>)}
      {overlaySupported && <Switch id="screen-share-overlay" checked={overlay} onChange={setOverlay} label={t("showOverlay")}
        description={t("showOverlayHint")} />}
    </fieldset>
    <div className="dialog-actions">
      <button type="button" className="button secondary" onClick={onClose}>{tc("cancel")}</button>
      <button type="button" className="button primary" autoFocus onClick={share}><MonitorUp size={16} />{t("chooseScreen")}</button>
    </div>
  </dialog>;
}
