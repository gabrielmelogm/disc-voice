import { useEffect, useState, type KeyboardEvent } from "react";
import { Keyboard, Radio } from "lucide-react";
import { RadioCards } from "@/shared/ui";
import type { Voice, VoiceState } from "@/lib/voice";
import {
  MAX_INPUT_VOLUME, MIN_THRESHOLD, acceleratorFrom, acceleratorLabel, decibels, inputSettings, sanitizeInput, saveInputSettings,
  type InputMode, type InputSettings,
} from "@/lib/voiceInput";
import styles from "./DeviceSettings.module.css";

/** Where `db` sits on the meter, from 0 to 100. */
const position = (db: number) => Math.min(100, Math.max(0, (db - MIN_THRESHOLD) / -MIN_THRESHOLD * 100));

/** Records the push-to-talk key: the next key pressed with its modifiers. */
function ShortcutRecorder({ value, onChange }: { value: string; onChange: (shortcut: string) => void }) {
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
  return <button type="button" id="ptt-shortcut" className={`button secondary ${styles.shortcut}`} aria-pressed={recording}
    onClick={() => setRecording(!recording)} onKeyDown={keys} onBlur={() => setRecording(false)}>
    <Keyboard size={16} aria-hidden />
    {recording ? "Pressione a tecla… (Esc cancela)" : <kbd>{acceleratorLabel(value)}</kbd>}
  </button>;
}

/** The microphone level against the threshold. */
function LevelMeter({ db, threshold, live }: { db: number | null; threshold: number; live: boolean }) {
  const level = db === null ? 0 : position(db);
  const open = db !== null && (threshold <= MIN_THRESHOLD || db >= threshold);
  return <div className={styles.levelMeter} role="meter" aria-label="Nível do microfone e sensibilidade" aria-valuemin={MIN_THRESHOLD} aria-valuemax={0}
    aria-valuenow={Math.round(db ?? MIN_THRESHOLD)} aria-valuetext={live && db !== null ? `${Math.round(db)} dBFS${open ? ", transmitindo" : ", em silêncio"}` : "Sem leitura"}>
    <span className={`${styles.levelFill} ${open ? styles.levelOpen : ""}`} style={{ width: `${live ? level : 0}%` }} />
    {threshold > MIN_THRESHOLD && <span className={styles.levelThreshold} style={{ left: `${position(threshold)}%` }} />}
  </div>;
}

/**
 * Input mode, sensitivity and call volumes. With a `voice` the changes reach
 * the ongoing call at once; the settings are saved either way. `testPeak`
 * is the microphone test's level, for the meter outside a call.
 */
export function InputModeSettings({ voice, state, testPeak }: { voice?: Voice; state?: VoiceState; testPeak: number | null }) {
  const [local, setLocal] = useState<InputSettings>(inputSettings);
  const settings = state?.input ?? local;
  const change = (next: Partial<InputSettings>) => {
    if (voice) { voice.setInputSettings(next); return; }
    const value = sanitizeInput({ ...local, ...next });
    setLocal(value);
    saveInputSettings(value);
  };

  const inCall = !!state?.channel && state.status !== "idle" && state.status !== "error";
  const [callLevel, setCallLevel] = useState<number | null>(null);
  useEffect(() => {
    if (!voice || !inCall) { setCallLevel(null); return; }
    return voice.onInputLevel(setCallLevel);
  }, [voice, inCall]);
  const db = inCall ? callLevel : testPeak === null ? null : decibels(testPeak * settings.inputVolume);
  const live = db !== null;

  const ptt = settings.mode === "ptt";
  const inputPercent = Math.round(settings.inputVolume * 100);
  const outputPercent = Math.round(settings.outputVolume * 100);
  const always = settings.threshold <= MIN_THRESHOLD;

  return <section aria-labelledby="input-mode-title">
    <h2 id="input-mode-title" className="settings-section-title">Modo de entrada</h2>
    <RadioCards<InputMode> name="input-mode" value={settings.mode} onChange={mode => change({ mode })}
      options={[{ value: "voice", label: "Detecção de voz" }, { value: "ptt", label: "Pressionar para falar" }]} />

    {ptt
      ? <div className="field">
        <label htmlFor="ptt-shortcut">Atalho</label>
        <div className={styles.shortcutRow}>
          <ShortcutRecorder value={settings.shortcut} onChange={shortcut => change({ shortcut })} />
          {state?.talking && <span className={styles.talking} role="status"><Radio size={14} aria-hidden />Transmitindo</span>}
        </div>
        {state?.pttTrigger && <small>No sistema, o atalho está em <kbd>{state.pttTrigger}</kbd>.</small>}
        {state?.pttError
          ? <p className="inline-error" role="alert">{state.pttError}</p>
          : <small>Segure o atalho para falar, mesmo com o noxxie em segundo plano. No Wayland, o sistema pode pedir para confirmar o atalho.</small>}
      </div>
      : <div className="field">
        <label htmlFor="sensitivity">Sensibilidade</label>
        <LevelMeter db={db} threshold={settings.threshold} live={live} />
        <input id="sensitivity" type="range" min={MIN_THRESHOLD} max={0} step={1} value={settings.threshold}
          aria-valuetext={always ? "Sempre transmitir" : `${settings.threshold} dB`}
          onChange={event => change({ threshold: Number(event.currentTarget.value) })} />
        <small className={styles.rangeCaption}>
          <span>{always ? "Sempre transmite, sem detecção de voz." : "Abaixo desse nível, o microfone fica em silêncio."}</span>
          <span className="mono">{always ? "sempre" : `${settings.threshold} dB`}</span>
        </small>
        {!live && <small>{inCall ? "Fale para ver o nível do microfone." : "Use “Testar microfone” acima para ver o nível ao vivo."}</small>}
      </div>}

    <div className="field-grid">
      <div className="field"><label htmlFor="input-volume">Volume do microfone</label>
        <input id="input-volume" type="range" min={0} max={MAX_INPUT_VOLUME * 100} step={1} value={inputPercent}
          aria-valuetext={`${inputPercent}%`} onChange={event => change({ inputVolume: Number(event.currentTarget.value) / 100 })} />
        <small className="mono">{inputPercent}%</small>
      </div>
      <div className="field"><label htmlFor="call-volume">Volume de saída da chamada</label>
        <input id="call-volume" type="range" min={0} max={100} step={1} value={outputPercent}
          aria-valuetext={`${outputPercent}%`} onChange={event => change({ outputVolume: Number(event.currentTarget.value) / 100 })} />
        <small className="mono">{outputPercent}%</small>
      </div>
    </div>
    <p className="field-help">Vale na hora, inclusive na chamada em andamento. O volume de cada pessoa fica no quadro dela na sala.</p>
  </section>;
}
