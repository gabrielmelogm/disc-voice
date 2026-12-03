// Renames the saved preferences before any module reads them.
import "./lib/storageMigration";
import React from "react";
import ReactDOM from "react-dom/client";
// The design system first: component sheets come after it and build on it.
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/controls.css";
import "./styles/feedback.css";
import "./styles/overlays.css";
import "./styles/layout.css";
import "./styles/video.css";
import { languageReady } from "./i18n";
import { isOverlayWindow } from "./lib/desktopOverlay";
import { isGameOverlayWindow } from "./lib/gameOverlay";
import { roomChatTarget } from "./lib/roomChatWindow";

// Each window loads only its own code: an overlay is a web process of its own
// and must not carry the whole app.
const root = ReactDOM.createRoot(document.getElementById("root")!);
// A voice room's chat popped out into a window of its own.
const roomChat = roomChatTarget();
if (isGameOverlayWindow()) {
  // The transparent window over a game: only the voice widget, on the dark
  // theme's colors whatever the app's theme (it sits over the game).
  document.documentElement.classList.add("overlay-window");
  document.documentElement.dataset.theme = "dark";
  void Promise.all([import("./features/voice/GameOverlay"), languageReady()]).then(([{ GameOverlay }]) =>
    root.render(<React.StrictMode><GameOverlay /></React.StrictMode>));
} else if (isOverlayWindow()) {
  // The transparent window over the shared monitor: only the drawings. Clear
  // before the first paint, or the whole monitor would flash the app's background.
  document.documentElement.classList.add("overlay-window");
  void Promise.all([import("./features/voice/ScreenAnnotations"), languageReady()]).then(([{ DesktopOverlay }]) =>
    root.render(<React.StrictMode><DesktopOverlay /></React.StrictMode>));
} else {
  // Two separate `import()` calls: in one conditional expression, Vite preloads only the
  // second one's stylesheets, and the popped-out chat would open without its own.
  const page = async () => {
    if (roomChat) {
      const { RoomChatWindow } = await import("./features/voice/RoomChatWindow");
      return <RoomChatWindow {...roomChat} />;
    }
    const { App } = await import("./App");
    return <App />;
  };
  void Promise.all([
    import("./lib/theme"), import("./lib/motion"), import("./lib/files"), import("./lib/contextMenu"), import("./shared/TitleBar"),
    page(), languageReady(),
  ]).then(([theme, motion, files, contextMenu, { TitleBar }, content]) => {
    theme.applyAppearance();
    motion.applyMotion();
    files.preventFileNavigation();
    // In development the menu stays, for "Inspect".
    if (import.meta.env.PROD) contextMenu.preventDefaultContextMenu();
    root.render(
      <React.StrictMode>
        <div className="window-frame">
          <TitleBar />
          <div className="window-content">{content}</div>
        </div>
      </React.StrictMode>,
    );
  });
}
