// Android's generations. Their artwork and colours also work under a separately chosen texture.
// The matching controls for each generation are in styles/eras/android.css.
import type { Preset } from "../theme";

// A lavender bloom cropped by the right edge. The RGB values include the deepest petal under a fold.
const bloom = {
  css: [
    "radial-gradient(ellipse 26% 15% at 100% 27%, #f6e4ff 2%, #e9dbff 99%, transparent 100%)",
    "radial-gradient(ellipse 43% 16% at 98% 16%, #f5dcec 36%, #f6e0f4 99.5%, transparent 100%)",
    "radial-gradient(ellipse 30% 20% at 83% 30%, #ecdffd 48%, #ded2f6 99.5%, transparent 100%)",
    "radial-gradient(ellipse 32% 29% at 103% 30%, #f1e7fa 64%, #ebdef9 99.5%, transparent 100%)",
    "radial-gradient(ellipse 51% 28% at 7% 113%, #e6dbfe 98%, transparent 99%)",
    "radial-gradient(ellipse 44% 30% at -10% 92%, #ede8ff 52%, #e4dbfa 99.5%, transparent 100%)",
    "linear-gradient(154deg, #f8f4ff, #fffbfe 70%)",
  ].join(", "),
  colors: ["#fffbfe", "#f8f4ff", "#f6e0f4", "#ded2f6"],
};

// Offset lobes, paired arcs and a broad field of blackberry. The controls pick up the same three hues.
const curves = {
  css: [
    "radial-gradient(ellipse 28% 23% at 0% 66%, #292039 99%, transparent 100%)",
    "radial-gradient(ellipse 33% 26% at 0% 66%, #4c304d 99%, transparent 100%)",
    "radial-gradient(ellipse 42% 32% at 0% 66%, #38273c 99%, transparent 100%)",
    "radial-gradient(ellipse 25% 17% at 90% 30%, #312750 99%, transparent 100%)",
    "radial-gradient(ellipse 25% 17% at 99% 48%, #312750 99%, transparent 100%)",
    "radial-gradient(ellipse 49% 32% at 81% -1%, #39372c 99.5%, transparent 100%)",
    "linear-gradient(130deg, #18141f, #211b2b)",
  ].join(", "),
  colors: ["#18141f", "#211b2b", "#4c304d", "#312750", "#39372c"],
};

// The edge of one sheet of paper casts its own short shadow across the one beneath.
const paper = {
  css: [
    "linear-gradient(146deg, #e0e4f6 0%, #edeffa 27%, #d3d8ee 27.12%, transparent 28.6%)",
    "linear-gradient(33deg, #f9dfeb 0%, #fbe2ec 22%, #e3d5e4 22.12%, transparent 23.4%)",
    "linear-gradient(120deg, #f5f5f5 68%, #e0e4f2 68.1%, #f3f4fa 70%)",
  ].join(", "),
  colors: ["#f5f5f5", "#f3f4fa", "#d3d8ee", "#f9dfeb", "#e3d5e4"],
};

// KitKat's geometric wallpaper, with the translucent black shade pulled down over it.
const facets = {
  css: [
    "linear-gradient(32deg, #0a3853 10%, #154755 25%, transparent 25.1%)",
    "linear-gradient(149deg, transparent 70%, #320f42 70.1%, #512748 100%)",
    "radial-gradient(ellipse 62% 56% at 110% 72%, #3c2041 48%, #542437 48.2%, #682c2a 99.5%, transparent 100%)",
    "conic-gradient(from 48deg at 66% 42%, #653a21 0deg 62deg, #4e212a 62deg 128deg, #272147 128deg 195deg, #132843 195deg 239deg, #133945 239deg 291deg, #602133 291deg)",
  ].join(", "),
  colors: ["#0a3853", "#154755", "#653a21", "#682c2a", "#272147", "#320f42"],
};

// Traces of blue light cross the tablet's dark indigo wallpaper.
const hologram = {
  css: [
    "radial-gradient(ellipse 112% 57% at 84% 97%, transparent 75%, #1c426d 75.3%, #172c64 75.5%, transparent 80%)",
    "radial-gradient(ellipse 146% 60% at 111% 100%, transparent 79%, #17325a 79.4%, #17536f 79.65%, transparent 80%)",
    "radial-gradient(ellipse 135% 52% at -8% 19%, transparent 68%, #203070 71.4%, #164978 71.6%, transparent 72%)",
    "radial-gradient(ellipse 120% 31% at -12% 69%, #162963 3%, transparent 85%)",
    "radial-gradient(ellipse 72% 54% at 105% 0%, #25216a 0%, transparent 100%)",
    "linear-gradient(152deg, #020618, #060d21 52%, #0b1530)",
  ].join(", "),
  colors: ["#020618", "#060d21", "#0b1530", "#25216a", "#17536f"],
};

// Stationary light tracks, as on an early Nexus wallpaper. The grid stays near black behind long replies.
const tracks = {
  css: [
    "linear-gradient(90deg, transparent 11.8%, #163b28 11.9%, #214e27 12.2%, transparent 12.35%)",
    "linear-gradient(180deg, transparent 21%, #14345d 21.1%, #13445a 21.2%, transparent 21.35%)",
    "linear-gradient(90deg, transparent 82.55%, #482619 82.7%, #63311e 83%, transparent 83.12%)",
    "linear-gradient(180deg, transparent 78.3%, #47201c 78.44%, transparent 78.6%)",
    "repeating-linear-gradient(0deg, #00000066 0 1px, transparent 1px 32px)",
    "repeating-linear-gradient(90deg, #00000066 0 1px, transparent 1px 32px)",
    "radial-gradient(ellipse at 25% 22%, #191d1b 0%, #0e0e0e 46%, #050505 96%)",
  ].join(", "),
  colors: ["#050505", "#0e0e0e", "#191d1b", "#214e27", "#63311e", "#13445a"],
};

export const ANDROID_PRESETS: Preset[] = [
  {
    id: "material-you",
    name: "Material You",
    group: "Android",
    about: "Lilac petals, rounded panels and soft lavender buttons.",
    spec: { scheme: "light", bg: "#fffbfe", accent: "#56378d", ink: "#1c1b1f", tint: "#261046", round: 92, glass: 0.18, blur: 8, backdrop: { kind: "css", ...bloom } },
  },
  {
    id: "material-expressive",
    name: "Material You Expressive",
    group: "Android",
    about: "Bold shapes in lime, orchid and pink on blackberry.",
    spec: { scheme: "dark", bg: "#19141f", accent: "#dbf582", ink: "#fff5ff", tint: "#efceff", round: 100, glass: 0.15, blur: 8, backdrop: { kind: "css", ...curves } },
  },
  {
    id: "material-2",
    name: "Material 2",
    group: "Android",
    about: "White cards, restrained shadows and blue outlines.",
    spec: { scheme: "light", bg: "#f8f9fa", accent: "#1556b2", ink: "#202124", tint: "#495467", round: 34 },
  },
  {
    id: "material-1",
    name: "Material 1",
    group: "Android",
    about: "Indigo toolbar, pink action button and layers of paper.",
    spec: { scheme: "light", bg: "#f5f5f5", accent: "#3949ab", ink: "#212121", tint: "#171723", round: 0, glass: 0.1, blur: 4, backdrop: { kind: "css", ...paper } },
  },
  {
    id: "kitkat",
    name: "Android 4.4 KitKat",
    group: "Android",
    about: "White icons, charcoal bars and the colours of a Nexus prism.",
    spec: { scheme: "dark", bg: "#1c1c1c", accent: "#a7ebff", ink: "#ffffff", tint: "#dedfe3", round: 0, glass: 0.34, blur: 5, backdrop: { kind: "css", ...facets } },
  },
  {
    id: "honeycomb",
    name: "Android 3.0 Honeycomb",
    group: "Android",
    about: "Electric blue light trails and glowing tablet controls.",
    spec: { scheme: "dark", bg: "#070c22", accent: "#79e4ff", ink: "#f3fbff", tint: "#87c9ff", round: 0, glass: 0.35, blur: 5, backdrop: { kind: "css", ...hologram } },
  },
  {
    id: "android-classic",
    name: "Classic Android",
    group: "Android",
    about: "Gingerbread green, graphite buttons and orange highlights.",
    spec: { scheme: "dark", bg: "#0e0e0e", accent: "#b4e353", ink: "#fafafa", round: 10, depth: 0.85, glass: 0.15, blur: 4, backdrop: { kind: "css", ...tracks } },
  },
];
