import { ImageResponse } from "next/og";

// The preview shown when someone shares the site link.
export const alt = "noxxie — Sua turma, sua voz, sua tela.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", gap: 72, padding: "0 96px", background: "#1b1b1b", color: "#f5f5f2", fontFamily: "sans-serif" }}>
        <svg width="300" height="300" viewBox="0 0 100 100" fill="none" strokeWidth="16" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="22,22 50,50 22,78" stroke="#ffffff" />
          <polyline points="78,22 50,50 78,78" stroke="#d4f542" />
        </svg>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", fontSize: 120 }}>
            <span>nox</span>
            {/* The fallback font leaves extra room after "nox"; pull the accent x back. */}
            <span style={{ color: "#d4f542", marginLeft: -16 }}>x</span>
            <span>ie</span>
          </div>
          <div style={{ display: "flex", fontSize: 40, color: "#b4b5b0", marginTop: 8 }}>Sua turma, sua voz, sua tela.</div>
        </div>
      </div>
    ),
    size,
  );
}
