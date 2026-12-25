// The backgrounds and palettes work with any texture. The matching controls live in styles/eras/ios.css.
import type { Preset } from "../theme";

// The grouped table backgrounds used different stripe widths and different shades of blue-grey.
const stripes = (base: string, stripe: string, width: number) => ({
  css: `linear-gradient(180deg, #ffffff0c, transparent 45%), repeating-linear-gradient(90deg, ${base} 0 ${width}px, ${stripe} ${width}px ${width + 2}px)`,
  colors: [base, base, stripe],
});

// A breaker seen from above, with spindrift across the edge. Keep the palette pale enough for the flat blue links.
const surf = {
  css: [
    "radial-gradient(ellipse 90% 49% at 5% -5%, #b0e0dc 0%, #d8f4ed 71%, #f6fffc 99.4%, transparent 100%)",
    "radial-gradient(ellipse 118% 62% at 14% -15%, #b7e7e8 53%, #b2e4e5 76%, #fcffff 99.4%, transparent 100%)",
    "radial-gradient(ellipse 119% 62% at 14% -14%, transparent 95%, #f5ffff 99.7%, transparent 100%)",
    "radial-gradient(ellipse 100% 50% at 82% 100%, #c7edf0, #f8fdfb 94%, transparent 100%)",
    "linear-gradient(165deg, #ffffff 0%, #cbf0eb 34%, #a5dadd 48%, #e0f7f4 61%, #ffffff 100%)",
  ].join(", "),
  colors: ["#ffffff", "#e0f7f4", "#a5dadd", "#b0e0dc", "#c7edf0"],
};

// Broad, intersecting banks of colour, with the pink and apricot glow of the sky showing through.
const hills = {
  css: [
    "radial-gradient(ellipse 86% 35% at 103% 107%, #b5cef8, #c3c6fa 68%, #d3daf9 99.5%, transparent 100%)",
    "radial-gradient(ellipse 99% 61% at -23% 98%, #ffd3eb, #f9d3dc 67%, #ffe4dd 99.5%, transparent 100%)",
    "radial-gradient(ellipse 84% 68% at 115% 92%, #ded5fc 60%, #e9e1fb 99.5%, transparent 100%)",
    "radial-gradient(ellipse 69% 59% at -8% -9%, #ffd7c1, #ffe6c9 83%, #fff4ed 99.5%, transparent 100%)",
    "linear-gradient(145deg, #fff9ef 8%, #ffe4d4 30%, #ffc9c2 56%, #f7dcef 78%, #eae1fa)",
  ].join(", "),
  colors: ["#fff9ef", "#ffe6c9", "#ffc9c2", "#f9d3dc", "#b5cef8", "#c3c6fa"],
};

// Pleats of light meeting at opposite sides of a dark screen. A single original drawing scales to the page and
// to the small preview. The illuminated crease is also the lightest ground behind words on the page.
const fold = encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 860" preserveAspectRatio="none">
  <defs>
    <linearGradient id="indigo" x1="0" y1="0" x2=".67" y2=".9">
      <stop stop-color="#12173c"/><stop offset=".58" stop-color="#070d22"/><stop offset=".85" stop-color="#202761"/><stop offset="1" stop-color="#3b4788"/>
    </linearGradient>
    <linearGradient id="ink" x1="0" y1=".05" x2=".47" y2="1">
      <stop stop-color="#2f3777"/><stop offset=".5" stop-color="#151848"/><stop offset=".81" stop-color="#0e123a"/><stop offset="1" stop-color="#313f85"/>
    </linearGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="1" y2="0">
      <stop stop-color="#384880"/><stop offset=".26" stop-color="#49578a"/><stop offset="1" stop-color="#232958"/>
    </linearGradient>
    <g id="pleats" stroke="url(#rim)" stroke-width="1.4">
      <path fill="url(#ink)" d="M-4 491 C40 205 383 386 438 82 V-8 H-4Z"/>
      <path fill="url(#indigo)" d="M-4 491 C37 216 385 347 339 -7 H-4Z"/>
      <path fill="url(#ink)" d="M-4 491 C11 251 339 139 138 -6 H-4Z"/>
      <path fill="url(#indigo)" d="M-4 491 C2 212 138 99 42 -4 H-4Z"/>
    </g>
  </defs>
  <use href="#pleats"/><use href="#pleats" transform="rotate(180 210 430)"/>
</svg>`);
const pleats = {
  css: `linear-gradient(155deg, #080b220d, #03072135), url("data:image/svg+xml,${fold}"), linear-gradient(160deg, #07091c, #151d42 50%, #080b22)`,
  colors: ["#07091c", "#151d42", "#0e123a", "#313f85", "#49578a"],
};

export const IOS_PRESETS: Preset[] = [
  {
    id: "ios3",
    name: "iOS 3",
    group: "iOS",
    about: "Pinstripes, square switches and glossy green SMS bubbles.",
    spec: { scheme: "light", bg: "#c7cfd8", accent: "#143d72", tint: "#1c3353", ink: "#101318", round: 32, glass: 0.1, blur: 6, backdrop: { kind: "css", ...stripes("#c5cdd6", "#cdd5dd", 5) } },
  },
  {
    id: "ios6",
    name: "iOS 6",
    group: "iOS",
    about: "Satin blue bars, brushed silver and blue iMessage bubbles.",
    spec: { scheme: "light", bg: "#d6dbe6", accent: "#194781", tint: "#242e50", ink: "#0c1220", round: 41, glass: 0.14, blur: 8, backdrop: { kind: "css", ...stripes("#d4dae5", "#dae0eb", 3) } },
  },
  {
    id: "ios10",
    name: "iOS 10",
    group: "iOS",
    about: "Sea foam, fine blue icons and flat white lists.",
    spec: { scheme: "light", bg: "#e8f6f6", accent: "#0049a6", tint: "#2e3141", ink: "#090b0e", round: 28, glass: 0.32, blur: 15, backdrop: { kind: "css", ...surf } },
  },
  {
    id: "ios15",
    name: "iOS 15",
    group: "iOS",
    about: "Pastel hills, inset lists and bright rounded controls.",
    spec: { scheme: "light", bg: "#f4e6ee", accent: "#0643a3", tint: "#262944", ink: "#121218", round: 64, glass: 0.52, blur: 18, depth: 0.9, backdrop: { kind: "css", ...hills } },
  },
  {
    id: "ios27",
    name: "iOS 27",
    group: "iOS",
    about: "Liquid Glass on midnight blue, with a thin rim of light.",
    spec: { scheme: "dark", bg: "#101536", accent: "#c0e1ff", tint: "#d7e5ff", ink: "#ffffff", round: 95, glass: 0.93, blur: 24, shine: 0.34, backdrop: { kind: "css", ...pleats } },
  },
];
