import { useEffect, useState } from "react";
import { continueRender, delayRender, staticFile } from "remotion";

/**
 * Brand tokens. Per-brand in production (VideoBrandProfile.theme); here each
 * brand is a named theme and the manifest's `brand.theme` picks one.
 */
export interface Theme {
  blue: string;
  blueHi: string;
  blueLo: string;
  blueWash: string;
  blueLine: string;
  /** The accent as "r, g, b", for tinted shadows. */
  blueRgb: string;
  ink: string;
  ink2: string;
  grey1: string;
  grey2: string;
  line: string;
  surface: string;
  paper: string;
  ok: string;
  font: string;
  mono: string;
  /** Multiplies every corner radius: ERP.io is soft, DEV.co is near-square. */
  radius: number;
  /** The square mark and the wordmark beside it in the corner bug. */
  /** `image` (a file in brands/<theme>/) replaces the text glyph when the brand's mark is a drawing. */
  mark: { text: string; bg: string; fg: string; font: string; italic: boolean; image?: string };
  wordmark: { bold: string; rest: string; font: string };
  /** Self-hosted faces, copied into the render's public dir from brands/<theme>/. */
  fontFiles: { family: string; file: string; weight: string }[];
}

/** ERP.io, from erp-io/app/globals.css. */
const erpio: Theme = {
  blue: "#0F4FE0",
  blueHi: "#3D76F5",
  blueLo: "#0A3AA8",
  blueWash: "#EEF3FF",
  blueLine: "#C9DAFF",
  blueRgb: "15, 79, 224",
  ink: "#08090B",
  ink2: "#1A1D22",
  grey1: "#40454D",
  grey2: "#6B717A",
  line: "#E3E6EA",
  surface: "#F7F8FA",
  paper: "#FFFFFF",
  ok: "#0F7B4F",
  font: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  mono: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
  radius: 1,
  mark: { text: "E.", bg: "#0F4FE0", fg: "#fff", font: "", italic: true },
  wordmark: { bold: "erp.io", rest: "", font: "" },
  fontFiles: [],
};

/**
 * DEV.co, from dev-co/src/app/tokens.css (light theme) and the homepage's
 * faces (src/app/fonts): Schibsted Grotesk for text, IBM Plex Mono for the
 * `</>` mark and figures. Monochrome with one blue; corners of 3–4 px.
 */
const devco: Theme = {
  blue: "#1F5FFF",
  blueHi: "#4C8DFF",
  blueLo: "#1442B8",
  blueWash: "#EDF2FF",
  blueLine: "#C1D3FF",
  blueRgb: "31, 95, 255",
  ink: "#0B0D12",
  ink2: "#24272D",
  grey1: "#474B53",
  grey2: "#656B75",
  line: "#E3E6EB",
  surface: "#F7F8FA",
  paper: "#FFFFFF",
  ok: "#15803D",
  font: '"Schibsted Grotesk", -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif',
  mono: '"IBM Plex Mono", "SF Mono", ui-monospace, Menlo, monospace',
  radius: 0.35,
  mark: { text: "</>", bg: "#0B0D12", fg: "#fff", font: '"IBM Plex Mono", ui-monospace, monospace', italic: false },
  wordmark: { bold: "DEV", rest: ".co", font: '"IBM Plex Mono", ui-monospace, monospace' },
  fontFiles: [
    { family: "Schibsted Grotesk", file: "schibsted-grotesk-latin-var.woff2", weight: "400 900" },
    { family: "IBM Plex Mono", file: "ibm-plex-mono-latin-400.woff2", weight: "400" },
    { family: "IBM Plex Mono", file: "ibm-plex-mono-latin-600.woff2", weight: "600" },
  ],
};

/**
 * Digital.Marketing, from digital-marketing/src/app/redesign.css (light): warm
 * near-black on white with one blue CTA, Mona Sans headings over Inter. The
 * mark is the site's lowercase "dm" logo, white on ink.
 */
const digitalmarketing: Theme = {
  blue: "#1F4BFF",
  blueHi: "#5A7BFF",
  blueLo: "#1438D6",
  blueWash: "#EDF0FF",
  blueLine: "#C3CEFF",
  blueRgb: "31, 75, 255",
  ink: "#0C0C0B",
  ink2: "#1A1A18",
  grey1: "#3A3A36",
  grey2: "#66655F",
  line: "#E4E4E0",
  surface: "#F4F4F2",
  paper: "#FFFFFF",
  ok: "#15803D",
  font: '"Mona Sans", Inter, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif',
  mono: 'ui-monospace, "SF Mono", Menlo, monospace',
  radius: 0.5,
  mark: { text: "dm", bg: "#0C0C0B", fg: "#fff", font: "", italic: false, image: "dm-logo-white.png" },
  wordmark: { bold: "Digital", rest: ".Marketing", font: "" },
  fontFiles: [
    { family: "Mona Sans", file: "mona-sans-latin-var.woff2", weight: "200 900" },
    { family: "Inter", file: "inter-latin-var.woff2", weight: "100 900" },
  ],
};

/**
 * Law.co, from the live law.co site's CSS (--lawx-* / --cro-* tokens): navy ink
 * #111827 on white, one teal accent (#14b8a6, #0f766e where it carries white
 * text), Inter throughout. The mark is the logo's "L/" with its teal slash.
 */
const lawco: Theme = {
  blue: "#0F766E",
  blueHi: "#14B8A6",
  blueLo: "#115E59",
  blueWash: "#ECFDF9",
  blueLine: "#B4EDE3",
  blueRgb: "15, 118, 110",
  ink: "#111827",
  ink2: "#1E293B",
  grey1: "#334155",
  grey2: "#64748B",
  line: "#E2E8F0",
  surface: "#F8FAFC",
  paper: "#FFFFFF",
  ok: "#0F766E",
  font: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  radius: 0.6,
  mark: { text: "L/", bg: "#111827", fg: "#fff", font: "", italic: false, image: "lawco-mark-white.png" },
  wordmark: { bold: "LAW", rest: ".co", font: "" },
  fontFiles: [{ family: "Inter", file: "inter-latin-var.woff2", weight: "100 900" }],
};

/**
 * Nathan Nead's personal channel: neutral, no company logo. Dark ink (#0E1117)
 * with one steady blue, Inter throughout; the mark is an "NN" monogram and the
 * wordmark is his name. Topics come from any of his brands' pages.
 */
const nathannead: Theme = {
  blue: "#2558E8",
  blueHi: "#5B85F5",
  blueLo: "#1A42B5",
  blueWash: "#EEF2FD",
  blueLine: "#C7D5FA",
  blueRgb: "37, 88, 232",
  ink: "#0E1117",
  ink2: "#1C2027",
  grey1: "#3E444E",
  grey2: "#686F7A",
  line: "#E3E5E9",
  surface: "#F5F6F8",
  paper: "#FFFFFF",
  ok: "#15803D",
  font: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  radius: 0.6,
  mark: { text: "NN", bg: "#0E1117", fg: "#fff", font: "", italic: false },
  wordmark: { bold: "Nathan Nead", rest: "", font: "" },
  fontFiles: [{ family: "Inter", file: "inter-latin-var.woff2", weight: "100 900" }],
};

export const themes: Record<string, Theme> = { erpio, devco, digitalmarketing, lawco, nathannead };

/**
 * The active brand's tokens. Components read `theme.x` while rendering, so the
 * composition selects its brand first (`useBrandTheme`) and everything under
 * it picks the tokens up. One render is one brand.
 */
export const theme: Theme = { ...erpio };

/** A corner radius scaled to the brand. */
export const r = (px: number) => Math.round(px * theme.radius);

const loaded = new Set<string>();

/** Select the brand's theme and hold the frame until its faces have loaded. */
export function useBrandTheme(brand: { theme?: string }) {
  const t = themes[brand.theme ?? "erpio"] ?? erpio;
  Object.assign(theme, t);
  const [handle] = useState(() => (t.fontFiles.some((f) => !loaded.has(f.file)) ? delayRender("brand fonts") : null));
  useEffect(() => {
    if (handle === null) return;
    Promise.all(
      t.fontFiles.map(async (f) => {
        const face = new FontFace(f.family, `url(${staticFile(f.file)}) format("woff2")`, { weight: f.weight });
        await face.load();
        document.fonts.add(face);
        loaded.add(f.file);
      }),
    ).then(() => continueRender(handle), (e) => { console.error(e); continueRender(handle); });
  }, [handle]);
}

export const FPS = 30;
