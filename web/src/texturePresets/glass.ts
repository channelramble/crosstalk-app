// The looks made for the Liquid glass texture: its own background on a white page, a dark grey one and a true black one
// (theme.ts lists them with the other presets; the picker recommends them when that texture is on).
//
// Glass needs something behind it to be seen through, so each page has soft pools of colour at its corners and edges,
// and two rings of the same colours, like beads of glass lying on it. All of it is gradients (our own drawing: no
// picture is read), in sizes that follow the screen, so a phone held upright and a wide window both get the whole of it.
// `colors` lists every colour a pool is at its middle and the page's own: nothing in the drawing is brighter or darker
// than those (a pool over another only mixes the two; measured from the drawing itself), and the theme's maths reads
// its words against each.

import type { Preset, ThemeSpec } from "../theme";

/** A pool: an oval of `colour`, fading to nothing at its edge. `size` and `at` are CSS (percentages of the screen). */
const pool = (size: string, at: string, colour: string) => `radial-gradient(${size} at ${at}, ${colour} 0%, ${colour}00 100%)`;
/** A bead: a ring of `colour` (#rrggbb) `r` pixels across its middle, clear inside, fading outwards. */
const bead = (at: string, r: number, colour: string, strength: string) =>
  `radial-gradient(circle at ${at}, ${colour}00 0, ${colour}00 ${Math.round(r * 0.5)}px, ${colour}${strength} ${r}px, ${colour}00 ${Math.round(r * 1.7)}px)`;
const page = (colour: string) => `linear-gradient(${colour}, ${colour})`;
/**
 * The colours a page gets to: the pools', and its own as often as it's seen. The theme takes the average of the list as
 * the page's colour on the whole (for its bars' glass, for panels made solid, for the browser's own bar), and most of
 * the page is its own colour.
 */
const seen = (own: string, pools: Record<string, string>) => [...Array.from({ length: 8 }, () => own), ...Object.values(pools)];

const WHITE = { blue: "#c6dbff", pink: "#ffd0e3", mint: "#c4efe0", lilac: "#dcd1ff" };
const GREY = { blue: "#273a6c", violet: "#47295f", teal: "#134347", rose: "#572941" };
const BLACK = { blue: "#0c2f80", magenta: "#571363", teal: "#05423d" };

const white: ThemeSpec = {
  scheme: "light",
  bg: "#ffffff",
  accent: "#0054c7",
  glass: 1,
  blur: 24,
  shine: 0.6,
  round: 78,
  backdrop: {
    kind: "css",
    css: [
      bead("80% 15%", 58, "#ffffff", "e6"),
      bead("14% 71%", 40, "#ffffff", "cc"),
      pool("72% 46%", "2% 0%", WHITE.blue),
      pool("62% 40%", "104% 24%", WHITE.pink),
      pool("66% 42%", "98% 104%", WHITE.mint),
      pool("62% 44%", "-4% 76%", WHITE.lilac),
      page("#ffffff"),
    ].join(", "),
    colors: seen("#ffffff", WHITE),
  },
};

const grey: ThemeSpec = {
  scheme: "dark",
  bg: "#17181c",
  accent: "#aacdff",
  glass: 1,
  blur: 24,
  shine: 0.5,
  depth: 1.1,
  round: 78,
  backdrop: {
    kind: "css",
    css: [
      bead("80% 15%", 58, GREY.blue, "cc"),
      bead("14% 71%", 40, GREY.violet, "cc"),
      pool("72% 46%", "2% 0%", GREY.violet),
      pool("62% 40%", "104% 24%", GREY.blue),
      pool("66% 42%", "98% 104%", GREY.teal),
      pool("62% 44%", "-4% 76%", GREY.rose),
      page("#17181c"),
    ].join(", "),
    colors: seen("#17181c", GREY),
  },
};

// True black wherever a pool isn't: the pools keep to the corners, and the middle of the page is the screen switched off.
const black: ThemeSpec = {
  scheme: "dark",
  bg: "#000000",
  accent: "#a6ceff",
  glass: 1,
  blur: 24,
  shine: 0.5,
  depth: 1.1,
  round: 78,
  backdrop: {
    kind: "css",
    css: [
      bead("80% 15%", 58, BLACK.blue, "cc"),
      bead("14% 71%", 40, BLACK.magenta, "cc"),
      pool("60% 38%", "0% 0%", BLACK.magenta),
      pool("54% 34%", "104% 22%", BLACK.blue),
      pool("58% 36%", "100% 104%", BLACK.teal),
      pool("50% 34%", "-6% 82%", BLACK.blue),
      page("#000000"),
    ].join(", "),
    colors: seen("#000000", BLACK),
  },
};

export const GLASS_PRESETS: Preset[] = [
  { id: "glass-white", name: "Pools, white", group: "Made for a texture", about: "Soft pools of colour on a white page.", spec: white, for: "glass" },
  { id: "glass-grey", name: "Pools, grey", group: "Made for a texture", about: "Soft pools of colour on dark grey.", spec: grey, for: "glass" },
  { id: "glass-black", name: "Pools, black", group: "Made for a texture", about: "Pools of colour at the corners of true black.", spec: black, for: "glass" },
];
