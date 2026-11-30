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
import { preventDefaultContextMenu } from "./lib/contextMenu";
import { preventFileNavigation } from "./lib/files";
import { applyAppearance } from "./lib/theme";

applyAppearance();
preventFileNavigation();
// In development the menu stays, for "Inspect".
if (import.meta.env.PROD) preventDefaultContextMenu();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <div className="window-frame">
      <TitleBar />
      <div className="window-content">
        <App />
      </div>
    </div>
  </React.StrictMode>,
);
