// The looks made for the Skeuomorphic texture: its own background on a white page, a dark grey one and a true black one
// (theme.ts lists them with the other presets; the picker recommends them when that texture is on).

import type { Preset } from "../theme";

/** A drawing as one background layer: an SVG with no size of its own, so it's drawn once at the size of the page. */
const drawing = (body: string) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='100%' height='100%'>${body}</svg>`).replace(/'/g, "%27").replace(/\(/g, "%28").replace(/\)/g, "%29")}")`;

/**
 * Brushed metal: long sideways hairs (noise stretched along the sheet), dark ones at `dark` and light ones at `light`
 * (0 to 1), from one noise so a hair is one or the other.
 */
const hairs = (dark: number, light: number, seed: number) =>
  `<filter id='h' x='0' y='0' width='100%' height='100%'>` +
  `<feTurbulence type='fractalNoise' baseFrequency='0.0025 0.9' numOctaves='2' seed='${seed}' result='n'/>` +
  `<feColorMatrix in='n' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 5 0 0 -2'/><feComponentTransfer result='k'><feFuncA type='linear' slope='${dark}'/></feComponentTransfer>` +
  `<feColorMatrix in='n' values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 5 0 0 0 -2'/><feComponentTransfer result='w'><feFuncA type='linear' slope='${light}'/></feComponentTransfer>` +
  `<feMerge><feMergeNode in='k'/><feMergeNode in='w'/></feMerge></filter>`;

/** A sheet of brushed aluminium, lit from above, with the light catching it in a slanted band. */
const ALUMINIUM = {
  css: [
    "linear-gradient(112deg, rgba(255, 255, 255, 0) 18%, rgba(255, 255, 255, 0.55) 34%, rgba(255, 255, 255, 0) 52%, rgba(255, 255, 255, 0) 70%, rgba(255, 255, 255, 0.35) 84%, rgba(255, 255, 255, 0) 100%)",
    drawing(`${hairs(0.05, 0.5, 7)}<rect width='100%' height='100%' filter='url(#h)'/>`),
    "linear-gradient(180deg, #f6f7f9 0%, #eceef1 50%, #e3e6ea 100%)",
  ].join(", "),
  // White where the light catches a hair; the sheet as it mostly is; its foot under a dark hair.
  colors: ["#ffffff", "#eceef1", "#d6d9de"],
};

/** Brushed graphite: the same sheet in dark grey, its band of light only a trace. */
const GRAPHITE = {
  css: [
    "linear-gradient(112deg, rgba(255, 255, 255, 0) 18%, rgba(255, 255, 255, 0.035) 34%, rgba(255, 255, 255, 0) 52%, rgba(255, 255, 255, 0) 70%, rgba(255, 255, 255, 0.02) 84%, rgba(255, 255, 255, 0) 100%)",
    drawing(`${hairs(0.22, 0.04, 11)}<rect width='100%' height='100%' filter='url(#h)'/>`),
    "linear-gradient(180deg, #1d1f24 0%, #191a1f 50%, #15161a 100%)",
  ].join(", "),
  // The band of light on a light hair; the sheet as it mostly is; its foot under a dark hair.
  colors: ["#33353b", "#191a1f", "#0b0c0e"],
};

/**
 * Black steel: true black, with one pool of light on brushed steel at the top of the page. The shade over the sheet
 * closes to black around the pool, so everything else is off.
 */
const BLACK_STEEL = {
  css: [
    "radial-gradient(95% 58% at 50% 0%, rgba(0, 0, 0, 0) 0%, rgba(0, 0, 0, 0.62) 55%, #000000 100%)",
    drawing(`${hairs(0.45, 0.06, 5)}<rect width='100%' height='100%' filter='url(#h)'/>`),
    "linear-gradient(#22252b, #22252b)",
  ].join(", "),
  // Black, three times over (the page is mostly that, and the panels take their colour from the whole), and the
  // brightest hair in the pool of light.
  colors: ["#000000", "#000000", "#000000", "#30333a"],
};

export const SKEUO_PRESETS: Preset[] = [
  {
    id: "skeuo-white",
    name: "Metal white",
    group: "Made for a texture",
    about: "Brushed aluminium, bright.",
    for: "skeuo",
    spec: { scheme: "light", bg: "#eceef1", accent: "#195abe", tint: "#1c2433", glass: 0.1, blur: 8, shine: 0, depth: 1.15, round: 42, backdrop: { kind: "css", ...ALUMINIUM } },
  },
  {
    id: "skeuo-grey",
    name: "Metal grey",
    group: "Made for a texture",
    about: "Brushed graphite, dark grey.",
    for: "skeuo",
    spec: { scheme: "dark", bg: "#191a1f", accent: "#8ab8f5", tint: "#dfe6f2", glass: 0.1, blur: 8, shine: 0, depth: 1.15, round: 42, backdrop: { kind: "css", ...GRAPHITE } },
  },
  {
    id: "skeuo-black",
    name: "Metal black",
    group: "Made for a texture",
    about: "True black, with light on steel at the top.",
    for: "skeuo",
    spec: { scheme: "dark", bg: "#000000", accent: "#8ab8f5", tint: "#dfe6f2", glass: 0.1, blur: 8, shine: 0, depth: 1.1, round: 42, backdrop: { kind: "css", ...BLACK_STEEL } },
  },
];
