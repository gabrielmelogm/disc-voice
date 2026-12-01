import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-react";
import { useT } from "@/i18n";
import { common } from "@/locales/common";
import { ui } from "@/locales/ui";
import { NoxxieMark, Wordmark } from "@/shared/ui/ui";
import "./TitleBar.css";

/**
 * Window title bar drawn by the app where the native one is turned off
 * (Windows), so the frame follows the app theme instead of the system's.
 */
export function TitleBar() {
  const t = useT(ui);
  const tc = useT(common);
  const [custom, setCustom] = useState(false);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isTauri()) return;
    const window = getCurrentWindow();
    let active = true;
    let unlisten: (() => void) | undefined;
    const sync = () => window.isMaximized().then(value => { if (active) setMaximized(value); }).catch(() => {});
    void window.isDecorated().then(decorated => {
      if (!active || decorated) return;
      setCustom(true);
      void sync();
      void window.onResized(() => void sync()).then(stop => {
        if (active) unlisten = stop; else stop();
      });
    }).catch(() => {});
    return () => { active = false; unlisten?.(); };
  }, []);

  if (!custom) return null;
  const window = getCurrentWindow();
  return <header className="window-titlebar" data-tauri-drag-region>
    <span className="window-title" data-tauri-drag-region>
      <NoxxieMark size={14} />
      <Wordmark />
    </span>
    <div className="window-controls">
      <button className="window-control" aria-label={t("minimize")} title={t("minimize")} onClick={() => void window.minimize()}><Minus size={16} /></button>
      <button className="window-control" aria-label={maximized ? t("restore") : t("maximize")} title={maximized ? t("restore") : t("maximize")}
        onClick={() => void window.toggleMaximize()}>{maximized ? <Copy size={13} /> : <Square size={13} />}</button>
      <button className="window-control close" aria-label={tc("close")} title={tc("close")} onClick={() => void window.close()}><X size={17} /></button>
    </div>
  </header>;
}
