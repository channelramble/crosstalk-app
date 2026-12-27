// A single fixed layer per dashboard. The small drawings use only local paths, gradients and repeated shapes.
// Their colour bounds include the brightest edge on dark screens and the darkest face on light ones.
import type { Preset } from "../theme";

/** `fit`: how the 400 by 400 drawing fills the page; null for a drawing measured in the page's own pixels. */
function drawing(body: string, fit: string | null = "none"): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"${fit ? ` viewBox="0 0 400 400" preserveAspectRatio="${fit}"` : ""}>${body}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg.replace(/>\s+</g, "><").trim())}")`;
}

// Xbox. The dashboard's orb in its shells, with four fins and a fine ring, on a dark green web. The orb is the brightest
// thing here, as bright as words over it allow: `colors` ends with it. It stays round and slightly left of centre even
// when the phone turns, while the web reaches all four edges.
const point = (r: number, a: number) => `${Math.round(r * Math.cos(a))} ${Math.round(r * Math.sin(a))}`;
const SPOKES = Array.from({ length: 24 }, (_, i) => (i * Math.PI) / 12 + 0.09 * Math.sin(i * 5));
const web = SPOKES.map((a) => `M${point(170, a)}L${point(900, a)}`).join("")
  + [200, 255, 320, 395, 480, 575, 680, 800].map((r, ring) => `M${SPOKES.map((a, i) => point(r * (1 + 0.04 * Math.sin(i * 3 + ring)), a)).join("L")}Z`).join("");
const reactor = {
  css: [
    drawing(`
      <defs>
        <radialGradient id="core" cx=".56" cy=".62" r=".64">
          <stop offset=".12" stop-color="#5c6705"/><stop offset=".5" stop-color="#4a6207"/>
          <stop offset=".8" stop-color="#28500a"/><stop offset="1" stop-color="#13330a"/>
        </radialGradient>
        <radialGradient id="glow">
          <stop offset=".5" stop-color="#3f6f0b" stop-opacity=".6"/><stop offset="1" stop-color="#1c4a08" stop-opacity="0"/>
        </radialGradient>
        <linearGradient id="shell" x2=".6" y2="1">
          <stop stop-color="#42652a"/><stop offset=".5" stop-color="#234a14"/><stop offset="1" stop-color="#3b6420"/>
        </linearGradient>
      </defs>
      <g transform="translate(145 188) scale(.92)" stroke-linejoin="round">
        <path d="${web}" fill="none" stroke="#2f8a1f" stroke-width=".8" opacity=".46"/>
        <circle r="150" fill="url(#glow)"/>
        <circle r="128" fill="none" stroke="#3d6d1c" stroke-width="1.4" opacity=".7"/>
        <g fill="#15380d" stroke="#3a6a18" stroke-width="1.2" opacity=".8">
          <path d="M-8 -176Q28 -132 38 -80L10 -88Q12 -132 -8 -176Z"/><path d="M-176 -10Q-124 -14 -84 -12L-88 12Q-126 2 -176 -10Z"/>
          <path d="M-4 172Q32 128 46 74L16 86Q16 130 -4 172Z"/>
        </g>
        <circle r="88" fill="url(#core)"/>
        <path d="M-50 -48Q-30 -30 -12 -32 12 -34 26 -62M-20 -27Q-32 10 -64 42M-2 -28Q30 2 54 46" fill="none" stroke="#2c4a09" stroke-width="2.2" stroke-linecap="round" opacity=".7"/>
        <g fill="url(#shell)" stroke="#48681c" stroke-width="1.5" fill-opacity=".86">
          <path d="M-112 -40C-104 -78 -64 -112 -20 -113L18 -108 24 -82C-20 -88 -56 -66 -76 -38Z"/><path d="M36 -90Q62 -98 78 -76L92 -36 76 -46Q60 -68 36 -72Z"/>
          <path d="M82 16L95 44Q84 68 62 80L57 62Q74 48 82 16Z"/><path d="M-94 48L-70 50Q-36 78 4 78T54 66L50 84Q20 102 -30 94 -74 82 -94 48Z"/>
        </g>
      </g>`, "xMidYMid meet"),
    "radial-gradient(ellipse at 36% 47%, #010701 12%, #031204 52%, #08290a)",
  ].join(", "),
  colors: ["#021004", "#021004", "#061a06", "#0b2705", "#5c6705"],
};

// Xbox 360. The Games blade sits forward of the brushed grey tabs on either side. The tabs keep to the margin beside the
// words: 12 pixels on a phone, more on a wide screen, where the words end further in.
const blades = {
  css: [
    "linear-gradient(0deg, #e4fffa80, transparent 26%, transparent 86%, #fff5)",
    drawing(`
      <style>@media(max-width:240px){g{transform:scaleX(.66)}}@media(min-width:1300px){g{transform:scaleX(4.5)}}@media(min-width:1600px){g{transform:scaleX(7)}}</style>
      <defs>
        <linearGradient id="silver">
          <stop stop-color="#bcc3c5"/><stop offset=".22" stop-color="#f9f9fb"/>
          <stop offset=".45" stop-color="#dbdae3"/><stop offset=".55" stop-color="#c0c8ce"/>
          <stop offset=".83" stop-color="#fdfefe"/><stop offset="1" stop-color="#bbc2c6"/>
        </linearGradient>
        <linearGradient id="panel" x2="0" y2="1">
          <stop stop-color="#c2f587"/><stop offset=".39" stop-color="#87d468"/>
          <stop offset=".7" stop-color="#ccffb2"/><stop offset=".9" stop-color="#fbffff"/>
        </linearGradient>
        <symbol id="tab" overflow="visible">
          <path d="M0 0H25Q25 75 21 93Q17 180 21 301Q21 331 25 351V400H0" fill="url(#panel)" stroke="#76b64f" stroke-width="1.2"/>
          <path d="M0 0H23V49C23 58 18 62 18 80V301Q18 321 12 333Q6 344 6 359V400H0" fill="url(#silver)" stroke="#9eaba9" stroke-width="1"/>
          <path d="M20 0V48C20 58 16 60 16 79V302Q16 321 10 332" fill="none" stroke="#ffffff" stroke-width="1.5"/>
          <path d="M0 0H10V92Q10 98 12 102T14 118V299Q14 312 9 322L6 331Q4 341 4 356V400H0" fill="url(#silver)" stroke="#94a3a3" stroke-width="1"/>
          <path d="M0 0H3V150Q3 155 6 156Q10 158 10 168V298Q10 304 7 312L0 334" fill="url(#silver)" stroke="#b3babf" stroke-width=".9"/>
        </symbol>
      </defs>
      <svg width="12" height="100%" viewBox="0 0 25 400" preserveAspectRatio="none" overflow="visible"><g><use href="#tab"/></g></svg>
      <svg x="100%" width="12" height="100%" viewBox="0 0 25 400" preserveAspectRatio="none" overflow="visible"><g><use href="#tab" transform="scale(-1 1)"/></g></svg>`, null),
    "radial-gradient(64% 40% at 22% 34%, #d4ffb8, transparent 91%)",
    "radial-gradient(76% 45% at 98% 52%, #91df85, transparent 90%)",
    "linear-gradient(145deg, #8dd87b 2%, #aceda0 31%, #d4f3d4 70%, #aff1d2)",
  ].join(", "),
  colors: ["#addef1", "#c2efaf", "#a6e683", "#94a3a3", "#76b64f", "#ffffff"],
};

// PlayStation 2. A sloping field of translucent pillars around an empty centre with a small trail of light.
// One width, height and position per pillar, viewed towards the same vanishing point.
const tower = ([x, y, w, h]: number[]) => {
  const foot = Math.round(x + (200 - x) * h / 320);
  const width = Math.round(w * (1 - h / 320));
  const end = y + h;
  return `<path d="M${x},${y}l${w},-4 ${w},4 -${w},5Z" fill="#44507c"/>
    <path d="M${x},${y}l${w},5 L${foot + width},${end + 3} ${foot},${end}Z" fill="url(#left)"/>
    <path d="M${x + w},${y + 5}l${w},-5 L${foot + 2 * width},${end} ${foot + width},${end + 3}Z" fill="url(#right)"/>`;
};
const towers = {
  css: [
    "linear-gradient(180deg, #00010c22, transparent 61%, #000315ba)",
    drawing(`
      <defs>
        <linearGradient id="left" x2="0" y2="1">
          <stop stop-color="#202d6d"/><stop offset="1" stop-color="#0e1b60" stop-opacity=".18"/>
        </linearGradient>
        <linearGradient id="right" x2="0" y2="1">
          <stop stop-color="#475484"/><stop offset=".62" stop-color="#192e75" stop-opacity=".6"/>
          <stop offset="1" stop-color="#172471" stop-opacity=".2"/>
        </linearGradient>
      </defs>
      ${[[147,215,6,46],[195,236,6,31],[270,241,8,60],[72,177,10,121],[289,177,11,104],
        [126,277,11,67],[216,277,6,58],[352,125,16,151],[3,75,18,203],[44,307,13,78],
        [317,271,14,94],[165,338,14,65],[241,320,15,100],[363,290,29,126],[-8,190,22,159]].map(tower).join("")}`),
    drawing(`
      <defs>
        <radialGradient id="star">
          <stop stop-color="#4c6491"/><stop offset=".18" stop-color="#36609a"/>
          <stop offset=".28" stop-color="#1f518d"/><stop offset="1" stop-color="#367feb" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <g fill="url(#star)">
        ${[[103,193],[112,175],[124,168],[141,167],[157,164],[170,154],[175,141]].map(([x,y]) => `<circle cx="${x}" cy="${y}" r="10"/>`).join("")}
      </g>`, "xMidYMid meet"),
    "radial-gradient(75% 42% at 70% 53%, #12265b, transparent 86%)",
    "radial-gradient(100% 65% at 8% 80%, #0e2078, transparent 90%)",
    "linear-gradient(175deg, #000008, #04091f 55%, #00020e)",
  ].join(", "),
  colors: ["#000008", "#000008", "#030826", "#091453", "#4c6391"],
};

// GameCube. The front of the menu is glass, with spectral edges and a second face seen through it.
const cube = {
  css: [
    "radial-gradient(ellipse at center, transparent 18%, #02000daa 94%)",
    drawing(`
      <defs>
        <linearGradient id="face" x1="0" y1="1" x2=".75" y2="0">
          <stop stop-color="#272769"/><stop offset=".43" stop-color="#120942"/>
          <stop offset=".76" stop-color="#343067"/><stop offset="1" stop-color="#39546c"/>
        </linearGradient>
        <linearGradient id="edge">
          <stop stop-color="#005f84"/><stop offset=".22" stop-color="#594eab"/>
          <stop offset=".48" stop-color="#7b5083"/><stop offset=".68" stop-color="#254988"/>
          <stop offset=".84" stop-color="#386080"/><stop offset="1" stop-color="#4634bc"/>
        </linearGradient>
        <g id="square">
          <rect x="73" y="73" width="254" height="254" rx="16" stroke-width="5"/>
          <rect x="80" y="80" width="240" height="240" rx="11" stroke-width="1.5"/>
          <rect x="84" y="84" width="232" height="232" rx="9" stroke-width="3" opacity=".55"/>
        </g>
      </defs>
      <g transform="rotate(10 200 200) skewX(-4) translate(15 0)">
        <rect x="73" y="73" width="254" height="254" fill="url(#face)" rx="16" opacity=".8"/>
        <g fill="url(#edge)">
          <path d="M75 85L129 122V287L75 317Z" opacity=".55"/>
          <path d="M83 75H311L268 117H134Z" opacity=".6"/>
          <path d="M322 83L273 121V287L322 315Z" opacity=".36"/>
          <path d="M84 324L132 292H270L312 324Z" opacity=".5"/>
        </g>
        <g stroke="url(#edge)" fill="none">
          <use href="#square" transform="translate(88 67) scale(.56 .69)" opacity=".86"/>
          <path d="M77 78L129 117 M84 320L129 292 M322 78L272 117 M321 320L272 292" stroke-width="5" opacity=".85" />
          <use href="#square"/>
        </g>
      </g>`, "xMidYMid meet"),
    "radial-gradient(circle at 49% 53%, #211144, #07031a 57%, #010009 83%)",
  ].join(", "),
  colors: ["#010009", "#07031a", "#0b0425", "#190e44", "#605888", "#7b5083", "#005f84"],
};

const channels = {
  css: [
    "radial-gradient(ellipse at 50% 12%, #ffffffa6, transparent 72%)",
    "repeating-linear-gradient(180deg, #89959c18 0 1px, transparent 1px 3px)",
    drawing(`
      <defs>
        <pattern id="channel" width="100" height="69" patternUnits="userSpaceOnUse">
          <path d="M6 11Q7 6 12 6Q50 4 88 6Q94 6 95 12Q97 35 95 57Q94 62 88 63Q50 65 12 63Q6 62 6 57Q4 35 6 11Z" fill="#fff" fill-opacity=".39" stroke="#cbd5da" stroke-width="1.6"/>
        </pattern>
      </defs>
      <rect width="400" height="400" fill="url(#channel)" opacity=".7"/>`, "xMidYMid slice"),
    "linear-gradient(180deg, #e5eaec, #f5f7f8 54%, #dce5e8)",
  ].join(", "),
  colors: ["#ffffff", "#eff4f5", "#e5ebed", "#c9d1d6"],
};

// PlayStation 3. Long translucent folds cross at different points. The two ends are deliberately outside
// the view so the wave can span a landscape display or wrap around the narrow side of a phone.
const ribbons = {
  css: [
    "linear-gradient(180deg, #01062830, #01062638 35%, #01062638 75%, #03062b40)",
    drawing(`
      <defs>
        <linearGradient id="silk" x2="1" y2=".08">
          <stop stop-color="#648edf"/><stop offset=".26" stop-color="#365eec"/>
          <stop offset=".5" stop-color="#103679"/><stop offset=".85" stop-color="#4b72f4"/><stop offset="1" stop-color="#6685dc"/>
        </linearGradient>
        <linearGradient id="satin" x2=".1" y2="1">
          <stop stop-color="#6698ef"/><stop offset=".47" stop-color="#467ef3"/><stop offset="1" stop-color="#2b48db" stop-opacity="0"/>
        </linearGradient>
      </defs>
      <g fill="url(#silk)">
        <path d="M-10 192 Q72 270 223 219 T425 160 Q360 150 207 187 T-10 171Z" opacity=".33"/>
        <path d="M-10 151 C103 267 266 142 413 140 C295 145 140 261 -10 201Z" opacity=".45" fill="url(#satin)"/>
        <path d="M-10 176 C144 249 260 169 411 160 C235 189 131 255 -10 188Z" opacity=".33"/>
        <path d="M-10 170 C106 240 319 164 411 164 C309 165 110 231 -10 166Z" opacity=".68"/>
        <path d="M-10 161 C99 222 332 220 411 146 C357 213 60 229 -10 183Z" opacity=".32"/>
      </g>
      <path d="M-10 168 C162 270 293 154 410 158 M-10 208 C127 296 286 156 410 155" fill="none" stroke="#5377d1" stroke-width=".65" opacity=".55"/>
      <g fill="#617ecb" opacity=".65">
        ${Array.from({length: 52}, (_, i) => `<circle cx="${(149*i) % 400}" cy="${Math.round(145+(i*37)%105+17*Math.sin(i*.8))}" r="${i%6 ? ".58" : "1.25"}"/>`).join("")}
      </g>`),
    "radial-gradient(105% 60% at 6% 98%, #1749bf, transparent 88%)",
    "linear-gradient(180deg, #01062b 0%, #081c61 58%, #123493 100%)",
  ].join(", "),
  colors: ["#01062b", "#091c59", "#101d58", "#1648b6", "#415da1"],
};

export const CONSOLE_PRESETS: Preset[] = [
  {
    id: "xbox", name: "Xbox Original", group: "Consoles", about: "Green reactor, wire mesh and glowing menu keys.",
    spec: { scheme: "dark", bg: "#051705", ink: "#e8ffbe", accent: "#cdff4e", tint: "#93d35c", glass: .55, blur: 8, round: 14, backdrop: { kind: "css", ...reactor } },
  },
  {
    id: "xbox360", name: "Xbox 360", group: "Consoles", about: "The green Games blade with curved silver tabs.",
    spec: { scheme: "light", bg: "#c4e9b7", ink: "#0d210f", accent: "#053c23", tint: "#183727", glass: .86, blur: 10, round: 37, backdrop: { kind: "css", ...blades } },
  },
  {
    id: "ps2", name: "PS2", group: "Consoles", about: "Translucent towers and blue lights in deep space.",
    spec: { scheme: "dark", bg: "#03061a", ink: "#eff7ff", accent: "#80dfff", tint: "#88adff", glass: .42, blur: 6, round: 9, backdrop: { kind: "css", ...towers } },
  },
  {
    id: "gamecube", name: "GameCube", group: "Consoles", about: "A floating glass cube with polished indigo edges.",
    spec: { scheme: "dark", bg: "#100a2b", ink: "#faf8ff", accent: "#edd5ff", tint: "#cdb7ff", glass: .54, blur: 12, round: 31, backdrop: { kind: "css", ...cube } },
  },
  {
    id: "wii", name: "Wii", group: "Consoles", about: "Porcelain channels and sky-blue edges.",
    spec: { scheme: "light", bg: "#f0f3f4", ink: "#23313c", accent: "#00577a", tint: "#2a4856", glass: .5, blur: 9, round: 82, backdrop: { kind: "css", ...channels } },
  },
  {
    id: "ps3", name: "PS3", group: "Consoles", about: "Blue XMB waves, floating lights and silver icons.",
    spec: { scheme: "dark", bg: "#0a1d52", ink: "#ffffff", accent: "#edfaff", tint: "#9db8ff", glass: .44, blur: 10, round: 24, backdrop: { kind: "css", ...ribbons } },
  },
];
