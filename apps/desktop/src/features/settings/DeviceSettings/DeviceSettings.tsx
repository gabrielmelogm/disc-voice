import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Activity, Camera, Headphones, Mic, Monitor, Play, RefreshCw, ShieldCheck, Square, Volume2,
} from "lucide-react";
import { MAX_RECORDING_SECONDS, type AudioDevice } from "@noxxie/shared";
import { useAudio } from "@/hooks/useAudio";
import { useCamera } from "@/hooks/useCamera";
import { useScreenShare } from "@/hooks/useScreenShare";
import { NativeCameraPreview } from "@/features/voice/NativeCameraPreview";
import { ScreenShareTest } from "@/features/voice/ScreenShareTest";
import { Avatar, RadioCards, SoonTag, Switch } from "@/shared/ui";
import { usePipEnabled } from "@/lib/pip";
import { audioProcessing, saveAudioProcessing, type AudioProcessing } from "@/lib/voice";
import { formatNumber, useT } from "@/i18n";
import { devices as messages } from "@/locales/devices";
import styles from "./DeviceSettings.module.css";

const SEGMENTS = 30;

function DeviceSelect({ id, label, devices, value, onChange, disabled }: {
  id: string;
  label: string;
  devices: AudioDevice[];
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  const t = useT(messages);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} disabled={disabled || !devices.length} onChange={(e) => onChange(e.target.value)}>
        {!devices.length && <option value="">{t("noDevices")}</option>}
        {devices.map((device) => (
          <option key={device.id} value={device.id}>
            {device.name}{device.isDefault ? ` · ${t("windowsDefault")}` : ""}
          </option>
        ))}
      </select>
    </div>
  );
}

function CameraPreview({ stream, onError, mirrored }: {
  stream: MediaStream | null;
  onError: (message?: string) => void;
  mirrored: boolean;
}) {
  const t = useT(messages);
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    let disposed = false;
    video.srcObject = stream;
    if (stream) void video.play().catch(() => { if (!disposed) onError(); });
    return () => {
      disposed = true;
      video.pause();
      video.srcObject = null;
    };
  }, [stream, onError]);
  return <video ref={ref} className={mirrored ? "mirrored" : ""} muted autoPlay playsInline aria-label={t("webcamPreview")} />;
}

export function DeviceSettings({ inCall = false, callDevices, userName: name }: { inCall?: boolean; callDevices?: ReactNode; userName?: string } = {}) {
  const t = useT(messages);
  const userName = name ?? t("you");
  const audio = useAudio();
  const camera = useCamera();
  const screen = useScreenShare();
  const [volume, setVolume] = useState(35);
  const [mirrored, setMirrored] = useState(true);
  const [processing, setProcessing] = useState(audioProcessing);
  const [pipOn, setPipOn] = usePipEnabled();
  const inputActive = audio.status.inputActive;
  const outputActive = audio.status.outputActive;
  const screenActive = screen.status === "live" || screen.status === "picking";
  const active = inputActive || outputActive || camera.live || camera.busy || screenActive;
  const audioLocked = audio.busy || audio.refreshing || inCall;
  const level = Math.min(100, Math.max(0, Math.round(audio.status.peak * 100)));
  const db = audio.status.peak > 0 ? Math.max(-60, Math.round(20 * Math.log10(audio.status.peak))) : -60;
  const lit = inputActive ? Math.round(level / 100 * SEGMENTS) : 0;

  const stopAll = () => {
    camera.stop();
    if (screenActive) screen.stop();
    void audio.act({ type: "stopAll" });
  };
  const toggle = (key: keyof AudioProcessing) => (checked: boolean) => {
    const next = { ...processing, [key]: checked };
    setProcessing(next);
    saveAudioProcessing(next);
  };

  return <div className={styles.deviceSettings}>
    {callDevices}
    {inCall && <div className="notice"><Headphones size={19} /><p>{t("inCallNotice")}</p></div>}

    <section aria-labelledby="audio-test-title">
      <h2 id="audio-test-title" className="settings-section-title">{t("audioTest")}</h2>
      {!audio.available && <div className="notice"><Monitor size={19} /><div><strong>{t("openOnWindows")}</strong><p>{t("previewOnly")}</p></div></div>}
      {audio.error && <div className="error-banner" role="alert"><Activity size={18} /><div><strong>{t("audioTestFailed")}</strong><p>{audio.error}</p><small>{t("audioTestFailedHint")}</small></div></div>}
      <div className="field-grid">
        <DeviceSelect id="microphone" label={t("inputDevice")} devices={audio.devices.inputs} value={audio.inputId} onChange={audio.setInputId} disabled={audioLocked || inputActive} />
        <DeviceSelect id="output" label={t("outputDevice")} devices={audio.devices.outputs} value={audio.outputId} onChange={audio.setOutputId} disabled={audioLocked || outputActive} />
      </div>

      <div className={`${styles.testBox} ${inputActive ? styles.isActive : ""}`}>
        <div className={styles.testRow}>
          <button className={`button ${inputActive ? "danger" : "secondary"}`} disabled={!audio.available || !audio.inputId || audioLocked || outputActive} onClick={() => void audio.act(inputActive ? { type: "stopMicrophone" } : { type: "startMicrophone", deviceId: audio.inputId })}>
            {inputActive ? <Square size={15} /> : <Mic size={16} />}{inputActive ? t("stopRecording") : t("testMic")}
          </button>
          <div className={styles.segmentMeter} role="meter" aria-label={t("micLevel")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={level}>
            {Array.from({ length: SEGMENTS }, (_, index) => <span key={index} className={index < lit ? (index >= SEGMENTS * 0.85 ? styles.hot : "on") : ""} />)}
          </div>
        </div>
        <p className={styles.testCaption}><span>{inputActive ? t("listening") : audio.status.recordingReady ? t("recordingReady") : t("recordHint")}</span><span className="mono">{inputActive ? `${db} dBFS · ` : ""}{formatNumber(audio.status.recordedSeconds, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} / {MAX_RECORDING_SECONDS}s</span></p>
      </div>

      <div className={`${styles.testBox} ${outputActive ? styles.isActive : ""}`}>
        <div className={styles.testRow}>
          <button className={`button ${outputActive ? "danger" : "secondary"}`} disabled={!audio.available || !audio.outputId || audioLocked || inputActive} onClick={() => void audio.act(outputActive ? { type: "stopOutput" } : { type: "playTone", deviceId: audio.outputId, volume: volume / 100 })}>
            {outputActive ? <Square size={15} /> : <Volume2 size={16} />}{outputActive ? t("stopAudio") : t("playTone")}
          </button>
          <button className="button secondary" disabled={!audio.available || !audio.outputId || !audio.status.recordingReady || inputActive || outputActive || audioLocked} onClick={() => void audio.act({ type: "playRecording", deviceId: audio.outputId, volume: volume / 100 })}><Play size={15} />{t("playRecording")}</button>
          <label className={styles.inlineRange} htmlFor="volume"><span>{t("testVolume")}</span><input id="volume" type="range" min="0" max="100" step="1" value={volume} disabled={outputActive} onChange={(e) => setVolume(Number(e.target.value))} /><span className="mono">{volume}%</span></label>
        </div>
        <p className={styles.testCaption}><span>{t("toneHint")}</span></p>
      </div>
    </section>

    {/* Push-to-talk, sensitivity and call volumes are designed but not implemented yet. */}
    <section aria-labelledby="input-mode-title">
      <h2 id="input-mode-title" className="settings-section-title">{t("inputMode")} <SoonTag /></h2>
      <RadioCards name="input-mode" value="voice" disabled options={[{ value: "voice", label: t("voiceActivity") }, { value: "ptt", label: t("pushToTalk") }]} />
      <div className="field-grid">
        <div className="field"><label htmlFor="sensitivity">{t("sensitivity")}</label><input id="sensitivity" type="range" disabled defaultValue={40} /><small>{t("sensitivityHint")}</small></div>
        <div className="field"><label htmlFor="call-volume">{t("callVolume")}</label><input id="call-volume" type="range" disabled defaultValue={80} /></div>
      </div>
    </section>

    <section aria-labelledby="video-title">
      <h2 id="video-title" className="settings-section-title">{t("video")}</h2>
      <div className="video-settings">
        <div className={`video-stage ${camera.live ? "is-live" : ""}`}>
          {camera.native
            ? <NativeCameraPreview active={camera.live} onError={camera.previewFailed} mirrored={mirrored} />
            : <CameraPreview stream={camera.stream} onError={camera.previewFailed} mirrored={mirrored} />}
          {!camera.live && <div className="camera-placeholder"><Avatar name={userName} size="xl" /><p>{camera.busy ? t("acceptCamera") : t("cameraHere")}</p>{camera.busy && <span role="status">{t("waitingCamera")}</span>}</div>}
          <span className="tile-name">{userName}</span>
          {camera.live && <span className={styles.videoResolution}>{camera.settings.width} × {camera.settings.height}{camera.settings.frameRate ? ` · ${Math.round(camera.settings.frameRate)} fps` : ""}</span>}
        </div>
        <div className="video-controls">
          <div className="field"><label htmlFor="camera">{t("camera")}</label><select id="camera" value={camera.deviceId} disabled={camera.busy || camera.live} onChange={(e) => camera.setDeviceId(e.target.value)}>
            {(!camera.devices.length || !camera.devices.some((d) => d.deviceId === camera.deviceId)) && <option value="">{t("defaultCamera")}</option>}
            {camera.devices.map((device, index) => <option key={device.deviceId || index} value={device.deviceId}>{device.label || t("webcamNeedsPermission", { n: index + 1 })}</option>)}
          </select></div>
          <button className={`button full ${camera.live || camera.busy ? "danger" : "secondary"}`} onClick={() => camera.live || camera.busy ? camera.stop() : void camera.start()}>
            {camera.live || camera.busy ? <Square size={15} /> : <Camera size={17} />}{camera.busy ? t("cancelTest") : camera.live ? t("turnOffCamera") : t("testCamera")}
          </button>
          <label className="checkbox-label"><input type="checkbox" checked={mirrored} onChange={(e) => setMirrored(e.target.checked)} />{t("mirror")}</label>
          {camera.error && <p className="inline-error" role="alert">{camera.error}</p>}
          <p className="field-help">{t("cameraOnlyOnTest")}</p>
        </div>
      </div>
    </section>

    <ScreenShareTest screen={screen} />

    <section aria-labelledby="pip-title">
      <h2 id="pip-title" className="settings-section-title">{t("pip")}</h2>
      <div className="switch-list">
        <Switch id="pip" label={t("pipAuto")} checked={pipOn} onChange={setPipOn}
          description={t("pipHint")} />
      </div>
    </section>

    <section aria-labelledby="processing-title">
      <h2 id="processing-title" className="settings-section-title">{t("processing")}</h2>
      <div className="switch-list">
        <Switch id="noise" label={t("noiseSuppression")} description={t("noiseSuppressionHint")} checked={processing.noiseSuppression} onChange={toggle("noiseSuppression")} />
        <Switch id="echo" label={t("echoCancellation")} description={t("echoCancellationHint")} checked={processing.echoCancellation} onChange={toggle("echoCancellation")} />
        <Switch id="gain" label={t("autoGain")} description={t("autoGainHint")} checked={processing.autoGainControl} onChange={toggle("autoGainControl")} />
      </div>
      <p className="field-help">{inCall ? t("processingNextTime") : t("processingOnJoin")}</p>
    </section>

    <div className={styles.settingsFooter}>
      <button className="button secondary" disabled={audio.refreshing || audio.busy} onClick={() => { void audio.refresh(); void camera.refresh(); }}>
        <RefreshCw size={15} className={audio.refreshing ? "spin" : ""} />{audio.refreshing ? t("searching") : t("refreshDevices")}
      </button>
      <span role="status"><span className={`status-dot ${active ? "ok" : ""}`} />{active ? t("testRunning") : t("noTestRunning")}</span>
      <button className="link-button" disabled={!active || audio.busy} onClick={stopAll}><Square size={12} />{t("stopAllTests")}</button>
    </div>
    <p className={styles.privacyNote}><ShieldCheck size={13} />{t("privacyNote")}</p>
  </div>;
}
