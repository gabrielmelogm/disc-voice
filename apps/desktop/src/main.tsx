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
import { App } from "./App";
import { TitleBar } from "./shared/TitleBar";
import { DesktopOverlay } from "./features/voice/ScreenAnnotations";
import { preventDefaultContextMenu } from "./lib/contextMenu";
import { isOverlayWindow } from "./lib/desktopOverlay";
import { isGameOverlayWindow } from "./lib/gameOverlay";
import { GameOverlay } from "./features/voice/GameOverlay";
import { roomChatTarget } from "./lib/roomChatWindow";
import { RoomChatWindow } from "./features/voice/RoomChatWindow";
import { preventFileNavigation } from "./lib/files";
import { applyAppearance } from "./lib/theme";
import { applyMotion } from "./lib/motion";

const root = ReactDOM.createRoot(document.getElementById("root")!);
// A voice room's chat popped out into a window of its own.
const roomChat = roomChatTarget();
if (isGameOverlayWindow()) {
  // The transparent window over a game: only the voice widget, on the dark
  // theme's colors whatever the app's theme (it sits over the game).
  document.documentElement.classList.add("overlay-window");
  document.documentElement.dataset.theme = "dark";
  root.render(<React.StrictMode><GameOverlay /></React.StrictMode>);
} else if (isOverlayWindow()) {
  // The transparent window over the shared monitor: only the drawings. Clear
  // before the first paint, or the whole monitor would flash the app's background.
  document.documentElement.classList.add("overlay-window");
  root.render(<React.StrictMode><DesktopOverlay /></React.StrictMode>);
} else {
  applyAppearance();
  applyMotion();
  preventFileNavigation();
  // In development the menu stays, for "Inspect".
  if (import.meta.env.PROD) preventDefaultContextMenu();

  root.render(
    <React.StrictMode>
      <div className="window-frame">
        <TitleBar />
        <div className="window-content">
          {roomChat ? <RoomChatWindow {...roomChat} /> : <App />}
        </div>
      </div>
    </React.StrictMode>,
  );
}
