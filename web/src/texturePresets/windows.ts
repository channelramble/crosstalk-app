import type { Preset } from "../theme";

// Round outlines on teal, clustered near the two edges like the early Start screen.
const circles = [
  [2, 7, 12], [11, 8, 6], [16, 2, 11], [26, 9, 3], [33, 5, 9],
  [34, 17, 4], [72, 97, 10], [80, 89, 5], [94, 81, 13], [98, 98, 19],
  [69, 87, 2], [88, 76, 4], [82, 105, 11], [98, 67, 5],
].map(([x, y, r]) =>
  `radial-gradient(circle ${r}vmin at ${x}% ${y}%, transparent calc(100% - 2px), #20bcce22 calc(100% - 1px), #20bcce22 100%, transparent calc(100% + 1px))`,
);

// Cut four openings into the blue light. The rays follow the perspective of the panes, with
// separate highlights on the lintels. Keep the window square as the screen changes shape.
const panes = encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
  <defs>
    <linearGradient id="glass" x2=".6" y2="1">
      <stop stop-color="#004982"/><stop offset=".53" stop-color="#0062a1"/><stop offset="1" stop-color="#002c61"/>
    </linearGradient>
    <linearGradient id="trim" x1=".2" y1="1" x2=".7" y2="0">
      <stop stop-color="#005684"/><stop offset=".7" stop-color="#0c669d"/><stop offset="1" stop-color="#005f9c"/>
    </linearGradient>
    <linearGradient id="shaft"><stop stop-color="#044b82" stop-opacity="0"/><stop offset="1" stop-color="#005a94" stop-opacity=".52"/></linearGradient>
  </defs>
  <path fill="url(#shaft)" d="M-8 30L255 143V205L-8 166ZM-8 231L255 211V267L-8 395Z"/>
  <path fill="#00132a" d="M251 140L376 119V286L251 270Z"/>
  <path stroke="url(#trim)" stroke-width="2" fill="url(#glass)" d="M255 143L305 135V203H255ZM311 134L372 124V203H311ZM255 209H305V273L255 266ZM311 209H372V282L311 274Z"/>
  <path stroke="#12689c" stroke-opacity=".6" fill="none" d="M256 144L304 136M312 135L371 125M256 210H304M312 210H371"/>
</svg>`);
const light = [
  "radial-gradient(ellipse 24% 38% at 81% 44%, #00315844, transparent)",
  `url("data:image/svg+xml,${panes}")`,
  "conic-gradient(from 0deg at 93% 51%, #001024, #001024 206deg, #00365b 230deg, #005794 239deg, #004072 239.4deg, #002448 248deg, #003c6c 255deg, #001e3b 263deg, #005086 265deg, #003265 268deg, #001e3b 269deg, #004b85 275deg, #001938 281deg, #003561 283deg, #004479 297deg, #001329 298deg, #001024 340deg)",
].join(", ");

export const WINDOWS_PRESETS: Preset[] = [
  {
    id: "windows-phone", name: "Windows Phone", group: "Windows",
    about: "Metro on black, with cobalt tiles and outlined action buttons.",
    spec: { scheme: "dark", bg: "#000000", ink: "#ffffff", accent: "#53c5ff", round: 0, depth: 1.25 },
  },
  {
    id: "windows-8", name: "Windows 8", group: "Windows",
    about: "Colourful Start tiles over the teal bubbles of the Consumer Preview.",
    spec: {
      scheme: "dark", bg: "#003746", accent: "#9df7fa", ink: "#ffffff", tint: "#72c9e8", depth: 0.9, round: 0,
      backdrop: { kind: "css", css: [...circles, "linear-gradient(130deg, #003748, #002c39)"].join(", "), colors: ["#003748", "#002c39", "#075366"] },
      glass: 0.3, blur: 6, shine: 0,
    },
  },
  {
    id: "windows-10", name: "Windows 10", group: "Windows",
    about: "Blue light beams, charcoal taskbar and acrylic panels.",
    spec: {
      scheme: "dark", bg: "#002649", accent: "#a0dcff", ink: "#ffffff", depth: 0.85, round: 3,
      backdrop: { kind: "css", css: light, colors: ["#001024", "#003265", "#001938", "#001329", "#0062a1"] },
      glass: 0.68, blur: 22, shine: 0,
    },
  },
];
