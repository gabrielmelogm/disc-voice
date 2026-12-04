import { useCallback, useEffect, useRef, useState } from "react";
import { MonitorUp, Square } from "lucide-react";
import type { ScreenSourceKind } from "@noxxie/shared";
import type { ScreenShareController } from "@/hooks/useScreenShare";
import { nativeScreen } from "@/lib/nativeScreen";
import { NativeFramePreview, type FrameStats } from "@/features/voice/NativeFramePreview";
import { useT } from "@/i18n";
import { common } from "@/locales/common";
import { devices } from "@/locales/devices";
import styles from "./ScreenShareTest.module.css";

export const RESOLUTIONS = [
  { id: "720p", label: "720p · 1280 × 720", width: 1280, height: 720 },
  { id: "1080p", label: "1080p · 1920 × 1080", width: 1920, height: 1080 },
  { id: "1440p", label: "1440p · 2560 × 1440", width: 2560, height: 1440 },
] as const;

export const FRAME_RATES = [15, 30, 60] as const;

const SOURCE_NAMES = {
  monitor: "sourceMonitor",
  window: "sourceWindow",
  virtual: "sourceVirtual",
  unknown: "sourceUnknown",
} as const satisfies Record<ScreenSourceKind, string>;

/** The browser's capture (web client), with what its track reports each second. */
function StreamPreview({ stream, label, onError, onStats }: {
  stream: MediaStream; label: string; onError: (message?: string) => void; onStats: (stats: FrameStats) => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    let disposed = false;
    video.srcObject = stream;
    void video.play().catch(() => { if (!disposed) onError(); });
    const report = () => {
      const settings = stream.getVideoTracks()[0]?.getSettings();
      if (settings) onStats({ fps: Math.round(settings.frameRate ?? 0), width: settings.width ?? 0, height: settings.height ?? 0 });
    };
    report();
    const timer = setInterval(report, 1000);
    return () => {
      disposed = true;
      clearInterval(timer);
      video.pause();
      video.srcObject = null;
    };
  }, [stream, onError, onStats]);
  return <video ref={ref} muted autoPlay playsInline aria-label={label} />;
}

/**
 * Local screen-share test: the system picker chooses what to share and the
 * frames the native engine produces are drawn here, nothing is sent.
 */
export function ScreenShareTest({ screen }: { screen: ScreenShareController }) {
  const t = useT(devices);
  const tc = useT(common);
  const [resolution, setResolution] = useState<(typeof RESOLUTIONS)[number]["id"]>("720p");
  const [frameRate, setFrameRate] = useState<number>(30);
  const [cursor, setCursor] = useState(true);
  const [stats, setStats] = useState<FrameStats | null>(null);
  const { status, info } = screen;
  const live = status === "live";
  const picking = status === "picking";
  const available = status !== "unavailable" && status !== "pending";
  const locked = !available || live || picking;

  const onStats = useCallback((next: FrameStats) => setStats(next), []);

  const start = () => {
    const size = RESOLUTIONS.find((option) => option.id === resolution) ?? RESOLUTIONS[0];
    setStats(null);
    void screen.start({ maxWidth: size.width, maxHeight: size.height, frameRate, cursor });
  };

  return (
    <section aria-labelledby="screen-title">
      <h2 id="screen-title" className="settings-section-title">{t("screenSharing")} {live && <span className="status-chip">{t("sharing")}</span>}</h2>
      <p className="field-help">{t("screenTestHint")}</p>
      {status === "unavailable" && <p className="inline-error">{t("screenUnavailable")}</p>}
      <div className="video-settings">
        <div className={`video-stage ${styles.screenStage} ${live ? "is-live" : ""}`}>
          {screen.stream
            ? <StreamPreview stream={screen.stream} label={t("screenPreview")} onError={screen.previewFailed} onStats={onStats} />
            : <NativeFramePreview active={live} pull={nativeScreen.frame} label={t("screenPreview")} onError={screen.previewFailed} onStats={onStats} />}
          {!live && <div className="camera-placeholder"><MonitorUp size={36} aria-hidden="true" /><p>{picking ? t("pickInSystem") : t("screenHere")}</p>{picking && <span role="status">{t("waitingChoice")}</span>}</div>}
          {live && <span className="tile-name"><span className="live-dot" />{t("live")}</span>}
        </div>
        <div className="video-controls">
          <div className="field"><label htmlFor="screen-resolution">{t("maxResolution")}</label>
            <select id="screen-resolution" value={resolution} disabled={locked} onChange={(e) => setResolution(e.target.value as typeof resolution)}>
              {RESOLUTIONS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
          </div>
          <div className="field"><label htmlFor="screen-fps">{t("frameRate")}</label>
            <select id="screen-fps" value={frameRate} disabled={locked} onChange={(e) => setFrameRate(Number(e.target.value))}>
              {FRAME_RATES.map((rate) => <option key={rate} value={rate}>{rate} fps</option>)}
            </select>
          </div>
          <label className="checkbox-label"><input type="checkbox" checked={cursor} disabled={locked} onChange={(e) => setCursor(e.target.checked)} />{t("showCursor")}</label>
          <button className={`button full ${live || picking ? "danger" : "secondary"}`} disabled={!available} onClick={() => (live || picking ? screen.stop() : start())}>
            {live || picking ? <Square size={15} /> : <MonitorUp size={16} />}{picking ? tc("cancel") : live ? t("stopSharing") : t("shareScreen")}
          </button>
          {live && info && (
            <dl className={styles.screenDetails} aria-label={t("shareDetails")}>
              <div><dt>{t("source")}</dt><dd>{t(SOURCE_NAMES[info.source])}{info.width ? ` · ${info.width} × ${info.height}` : ""}</dd></div>
              <div><dt>{t("preview")}</dt><dd className="mono">{stats?.width ? `${stats.width} × ${stats.height}` : "—"}</dd></div>
              <div><dt>{t("frames")}</dt><dd className="mono">{t("framesUpTo", { fps: stats ? `${stats.fps} fps` : "—", max: info.frameRate })}</dd></div>
            </dl>
          )}
          <p className="field-help">{t("systemAsks")}</p>
          {screen.error && <p className="inline-error" role="alert">{screen.error}</p>}
        </div>
      </div>
    </section>
  );
}
