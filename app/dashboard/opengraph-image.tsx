import { ImageResponse } from "next/og";
import data from "@/public/demo-data/index.json";
import { AUTHOR } from "./links";
import { TITLE } from "./meta";

export const alt = TITLE;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// Light-theme colors from app/globals.css.
const INK = "#1a1d23";
const MUTED = "#4b5563";
const ACCENT = "#1d4ed8";
const LINE = "#d9e0e4";

export default function Image() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", background: "#f7faf9", padding: "56px 64px", color: INK }}>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 68, fontWeight: 700, color: ACCENT, letterSpacing: -1 }}>Support agent simulator</div>
          <div style={{ fontSize: 28, color: MUTED, marginTop: 8 }}>{`Built by ${AUTHOR}`}</div>
          <div style={{ fontSize: 30, color: INK, marginTop: 24, lineHeight: 1.35 }}>
            Simulated customers, an AI grader checked against human grading, and an auto-fix loop.
          </div>
        </div>
        <div style={{ display: "flex", gap: 20 }}>
          {data.headline.map((h) => (
            <div key={h.id} style={{ flex: 1, display: "flex", flexDirection: "column", background: "#ffffff", border: `2px solid ${LINE}`, borderRadius: 16, padding: "22px 20px" }}>
              <div style={{ fontSize: 32, fontWeight: 700, color: INK, whiteSpace: "nowrap" }}>{h.value}</div>
              <div style={{ fontSize: 19, color: MUTED, marginTop: 10, lineHeight: 1.3 }}>{h.label}</div>
            </div>
          ))}
        </div>
      </div>
    ),
    { ...size },
  );
}
