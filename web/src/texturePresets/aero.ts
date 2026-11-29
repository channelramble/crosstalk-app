// The looks made for the Aero texture: its own background on a white page, a dark grey one and a true black one
// (theme.ts lists them with the other presets; the picker recommends them when that texture is on).
//
// Frosted glass shows what moves behind it, so each page has bands of light sweeping across it: wide arcs that cross
// in the middle of the screen, a few thin bright ones riding on them, and a soft glow where they start. Our own
// drawing: a small picture written out here (arcs of circles, measured in parts of the screen, so a phone held upright
// and a wide window both get the whole of it), over two gradients. `colors` lists the page's own colour and the
// brightest and darkest the drawing gets to where its bands cross (measured from the drawing itself), and the theme's
// maths reads its words against each.

import type { Preset, ThemeSpec } from "../theme";

type Band = { from: "low" | "high"; r: number; width: number; colour: string; strength: number };

/**
 * The bands: arcs round two points off the screen, one below its left edge and one above its right, so one family
 * sweeps up and over and the other down and under, and they cross. Each fades out towards its ends. Sizes are
 * percentages (of the screen's width, height or diagonal), and the picture has no size of its own: it fills whatever
 * it's given.
 */
function bands(list: Band[]): string {
  const ends = (id: string, colour: string) =>
    `<linearGradient id='${id}' x1='0' y1='0' x2='1' y2='1'>` +
    [0.2, 0.42, 0.6, 0.8].map((at, i) => `<stop offset='${at}' stop-color='${colour}' stop-opacity='${[0, 1, 0.7, 0][i]}'/>`).join("") +
    `</linearGradient>`;
  const colours = [...new Set(list.map((b) => b.colour))];
  const defs = colours.map((c, i) => ends(`g${i}`, c)).join("");
  const arcs = list
    .map((b) => `<circle cx='${b.from === "low" ? "-30%" : "130%"}' cy='${b.from === "low" ? "125%" : "-22%"}' r='${b.r}%' stroke='url(#g${colours.indexOf(b.colour)})' stroke-width='${b.width}%' stroke-opacity='${b.strength}'/>`)
    .join("");
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='100%' height='100%'><defs>${defs}</defs><g fill='none'>${arcs}</g></svg>`;
  return `url("data:image/svg+xml,${svg.replace(/%/g, "%25").replace(/#/g, "%23").replace(/</g, "%3C").replace(/>/g, "%3E")}")`;
}
const glow = (size: string, at: string, colour: string) => `radial-gradient(${size} at ${at}, ${colour} 0%, ${colour}00 100%)`;
const page = (colour: string) => `linear-gradient(${colour}, ${colour})`;
/**
 * The colours a page gets to: the drawing's, and its own as often as it's seen. The theme takes the average of the list
 * as the page's colour on the whole (for its bars' glass, for panels made solid, for the browser's own bar), and most
 * of the page is its own colour.
 */
const seen = (own: string, ...drawn: string[]) => [...Array.from({ length: 8 }, () => own), ...drawn];

/** Where the bands lie, the same on each page: only their colours and strengths differ. */
const sweep = (wide: string, other: string, thin: string, k: number, t = k): Band[] => [
  { from: "low", r: 97, width: 15, colour: wide, strength: 0.3 * k },
  { from: "low", r: 118, width: 9, colour: wide, strength: 0.5 * k },
  { from: "low", r: 107.5, width: 2.4, colour: thin, strength: 0.5 * t },
  { from: "low", r: 128, width: 0.5, colour: thin, strength: 0.8 * t },
  { from: "high", r: 100, width: 13, colour: other, strength: 0.32 * k },
  { from: "high", r: 116, width: 6, colour: other, strength: 0.45 * k },
  { from: "high", r: 109, width: 0.5, colour: thin, strength: 0.7 * t },
  { from: "high", r: 124, width: 1.6, colour: thin, strength: 0.4 * t },
];

const white: ThemeSpec = {
  scheme: "light",
  bg: "#ffffff",
  accent: "#0058b4",
  glass: 1,
  blur: 22,
  shine: 0.6,
  round: 34,
  backdrop: {
    kind: "css",
    css: [glow("70% 44%", "0% 100%", "#d3ebff"), bands(sweep("#9fd2ff", "#a6ecd6", "#7fbcf5", 0.7)), glow("60% 40%", "100% 0%", "#d6f7ec"), page("#ffffff")].join(", "),
    colors: seen("#ffffff", "#d3ebff", "#d6f7ec", "#b4d7f9"),
  },
};

const grey: ThemeSpec = {
  scheme: "dark",
  bg: "#17181c",
  accent: "#9bd1ff",
  glass: 1,
  blur: 22,
  shine: 0.5,
  depth: 1.1,
  round: 34,
  backdrop: {
    kind: "css",
    css: [glow("70% 44%", "0% 100%", "#1c3350"), bands(sweep("#2f7fc6", "#1f9a8c", "#6fb4ea", 0.5, 0.3)), glow("60% 40%", "100% 0%", "#143c3c"), page("#17181c")].join(", "),
    colors: seen("#17181c", "#1c3350", "#143c3c", "#30495f"),
  },
};

// True black wherever a band isn't: one small glow where they start, and the page between the bands is the screen
// switched off.
const black: ThemeSpec = {
  scheme: "dark",
  bg: "#000000",
  accent: "#9dd4ff",
  glass: 1,
  blur: 22,
  shine: 0.5,
  depth: 1.1,
  round: 34,
  backdrop: {
    kind: "css",
    css: [glow("46% 30%", "0% 100%", "#0a2440"), bands(sweep("#1668c8", "#0f9a8a", "#5aa8ea", 0.5, 0.32)), page("#000000")].join(", "),
    colors: seen("#000000", "#19344e", "#12323b", "#0a2440"),
  },
};

export const AERO_PRESETS: Preset[] = [
  { id: "aero-white", name: "Beams, white", group: "Made for a texture", about: "Bands of light sweeping across a white page.", spec: white, for: "aero" },
  { id: "aero-grey", name: "Beams, grey", group: "Made for a texture", about: "Bands of light sweeping across dark grey.", spec: grey, for: "aero" },
  { id: "aero-black", name: "Beams, black", group: "Made for a texture", about: "Bands of light crossing true black.", spec: black, for: "aero" },
];
