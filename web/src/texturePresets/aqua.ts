// The looks made for the Aqua texture: its own background on a white page, a dark grey one and a true black one
// (theme.ts lists them with the other presets; the picker recommends them when that texture is on).

import type { Preset } from "../theme";

/**
 * Ripples: rings spreading from a point (as percentages of the page), each fainter than the one inside it. `rgb` is
 * the rings' colour and `a` how strong the first one is.
 */
const ripples = (at: string, rgb: string, a: number, scale = 1) => {
  const clear = `rgba(${rgb}, 0)`;
  const px = (n: number) => `${Math.round(n * scale)}px`;
  const ring = (strength: number) => `rgba(${rgb}, ${Math.round(a * strength * 1000) / 1000})`;
  return `radial-gradient(circle at ${at}, ${clear} 0, ${clear} ${px(64)}, ${ring(1)} ${px(72)}, ${ring(1)} ${px(75)}, ${clear} ${px(84)}, ${clear} ${px(122)}, ${ring(0.72)} ${px(131)}, ${ring(0.72)} ${px(135)}, ${clear} ${px(146)}, ${clear} ${px(196)}, ${ring(0.48)} ${px(207)}, ${ring(0.48)} ${px(212)}, ${clear} ${px(226)}, ${clear} ${px(290)}, ${ring(0.28)} ${px(303)}, ${ring(0.28)} ${px(309)}, ${clear} ${px(326)})`;
};
/** Pinstripes: two pixels of `colour` and two of nothing, down the page. */
const pinstripes = (colour: string) => `repeating-linear-gradient(180deg, ${colour} 0, ${colour} 2px, rgba(0, 0, 0, 0) 2px, rgba(0, 0, 0, 0) 4px)`;

/** A white page ruled with pinstripes, a swell of pale blue at two corners, and ripples spreading from each. */
const WHITE_WATER = {
  css: [
    ripples("84% 7%", "70, 140, 230", 0.16),
    ripples("10% 92%", "70, 140, 230", 0.12, 0.7),
    pinstripes("rgba(20, 60, 140, 0.045)"),
    "radial-gradient(70% 48% at 86% 4%, #d5e6fa 0%, rgba(213, 230, 250, 0) 100%)",
    "radial-gradient(80% 50% at 4% 100%, #dcebfb 0%, rgba(220, 235, 251, 0) 100%)",
    "linear-gradient(180deg, #ffffff 0%, #f4f8fd 100%)",
  ].join(", "),
  // White between the stripes (twice: the page is mostly that, and the panels take their colour from the whole), the
  // foot of the page, and the heart of a swell under a ring and a stripe.
  colors: ["#ffffff", "#ffffff", "#f4f8fd", "#b2cdef"],
};

/** The same in dark grey: deep blue swells, and the ripples a lighter blue. */
const GREY_WATER = {
  css: [
    ripples("84% 7%", "120, 180, 255", 0.1),
    ripples("10% 92%", "120, 180, 255", 0.075, 0.7),
    pinstripes("rgba(0, 0, 0, 0.22)"),
    "radial-gradient(70% 48% at 86% 4%, #1d2f4d 0%, rgba(29, 47, 77, 0) 100%)",
    "radial-gradient(80% 50% at 4% 100%, #1a2740 0%, rgba(26, 39, 64, 0) 100%)",
    "linear-gradient(180deg, #1a1b20 0%, #15161a 100%)",
  ].join(", "),
  // A ring over the heart of a swell; the page as it mostly is, between stripes and under one.
  colors: ["#2a4166", "#17181c", "#15161a", "#0f1013"],
};

/** True black: one swell of deep blue at the top corner with its ripples, and nothing anywhere else. */
const BLACK_WATER = {
  css: [ripples("86% 4%", "90, 160, 255", 0.14), "radial-gradient(75% 46% at 88% 0%, #10284c 0%, rgba(16, 40, 76, 0) 100%)", "linear-gradient(#000000, #000000)"].join(", "),
  // Black, three times over (the page is mostly that), and a ring over the heart of the swell.
  colors: ["#000000", "#000000", "#000000", "#1e3f6e"],
};

export const AQUA_PRESETS: Preset[] = [
  {
    id: "aqua-white",
    name: "Aqua white",
    group: "Made for a texture",
    about: "Pinstripes and pale blue ripples.",
    for: "aqua",
    spec: { scheme: "light", bg: "#f4f8fd", accent: "#004eba", tint: "#10244a", glass: 0.1, blur: 8, shine: 0, depth: 1.1, round: 76, backdrop: { kind: "css", ...WHITE_WATER } },
  },
  {
    id: "aqua-grey",
    name: "Aqua grey",
    group: "Made for a texture",
    about: "Dark grey pinstripes over deep blue.",
    for: "aqua",
    spec: { scheme: "dark", bg: "#17181c", accent: "#76b8ff", tint: "#cfe0ff", glass: 0.1, blur: 8, shine: 0, depth: 1.15, round: 76, backdrop: { kind: "css", ...GREY_WATER } },
  },
  {
    id: "aqua-black",
    name: "Aqua black",
    group: "Made for a texture",
    about: "True black, with ripples of blue in one corner.",
    for: "aqua",
    spec: { scheme: "dark", bg: "#000000", accent: "#6db3ff", tint: "#cfe0ff", glass: 0.1, blur: 8, shine: 0, depth: 1.1, round: 76, backdrop: { kind: "css", ...BLACK_WATER } },
  },
];
