import { useEffect, useRef, useState } from "react";
import { MonitorUp, X } from "lucide-react";
import {
  SCREEN_FRAME_RATES, SCREEN_QUALITIES, type ScreenFrameRate, type ScreenOptions, type ScreenQuality,
} from "@/lib/voice";
import { useT } from "@/i18n";
import { common } from "@/locales/common";
import { voice } from "@/locales/voice";
import { RadioCards, Switch } from "@/shared/ui";
import styles from "./ScreenShareDialog.module.css";

const FRAME_RATE_HINTS = {
  30: "frameRate30Hint",
  60: "frameRate60Hint",
} as const satisfies Record<ScreenFrameRate, string>;

/**
 * Asked every time the screen is shared: quality, frame rate and whether the
 * computer's audio goes with it. Starts from the last choices; confirming
 * opens the system picker.
 */
export function ScreenShareDialog({ initial, onShare, onClose }: {
  initial: ScreenOptions;
  onShare: (options: ScreenOptions) => void;
  onClose: () => void;
}) {
  const t = useT(voice);
  const tc = useT(common);
  const ref = useRef<HTMLDialogElement>(null);
  const [quality, setQuality] = useState<ScreenQuality>(initial.quality);
  const [frameRate, setFrameRate] = useState<ScreenFrameRate>(initial.frameRate);
  const [audio, setAudio] = useState(initial.audio);

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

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
    <div className="dialog-actions">
      <button type="button" className="button secondary" onClick={onClose}>{tc("cancel")}</button>
      <button type="button" className="button primary" autoFocus onClick={() => onShare({ quality, frameRate, audio })}><MonitorUp size={16} />{t("chooseScreen")}</button>
    </div>
  </dialog>;
}
