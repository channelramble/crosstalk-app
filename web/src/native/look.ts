import { surfaces, type Appearance, type Colors, type Host, type Look, type Surface } from "@crosstalk/shared/native";
import { agentTile, contrasted, platformPresets, devicePaint, OLED_VARS, paintOf, presetById } from "../theme";
import { applyNativePaint, currentTheme, onTheme } from "../themeDevice";
import { barDrawnByApp } from "../navPlace";
import { setSystemZoom } from "../zoom";
import "./shell.css";

const keys: Record<keyof Colors, string> = { page: "--bg", panel: "--surface", raised: "--surface-2", ink: "--text",
  ink2: "--text-2", ink3: "--text-3", accent: "--accent", onAccent: "--accent-text", line: "--sep-strong", danger: "--red",
  good: "--green", warn: "--orange" };
const hex = (v: unknown): v is string => typeof v === "string" && /^#[a-f\d]{6}$/i.test(v);

/**
 * The system's text size, once and everywhere. (Android and Windows size a page's text themselves, and Linux its view:
 * those apps say 1.) On a Mac the page grows as a whole, as it does with Settings → Text size. On an iPhone every word
 * grows as far as the largest ordinary size; past it, in the accessibility sizes, only what's read and answered goes on
 * (`--native-scale`: messages, the message box, requests), as iOS's own bars and buttons stop there too.
 */
const LARGEST_ORDINARY = 1.35;
function textSize(platform: Host["platform"], scale: number) {
  const root = document.documentElement.style;
  // Safari's own way to size every word of a page.
  const adjusts = platform === "ios" && CSS.supports("-webkit-text-size-adjust", "100%");
  const words = adjusts ? Math.min(scale, LARGEST_ORDINARY) : 1;
  setSystemZoom(platform === "macos" ? scale : 1);
  if (adjusts) root.setProperty("-webkit-text-size-adjust", `${Math.round(words * 1000) / 10}%`);
  root.setProperty("--native-scale", String(platform === "macos" ? 1 : scale / words));
}

export function appearance(host: Host, post: (v: Look) => void, changed: () => void) {
  let device = host.look;
  // An app looks as the page does everywhere else, until the person picks the system's own look. (Until 0.18 an untouched
  // theme meant the system's, and only a tap on OLED black was kept: what's left of that is cleared.)
  const choice = "crosstalk.native.system-look";
  let system = false;
  try {
    system = localStorage.getItem(choice) === "1";
    localStorage.removeItem("crosstalk.native.explicit-oled");
  } catch { /* Memory only. */ }
  const followsSystem = () => system && currentTheme().theme === "oled" && currentTheme().texture === "flat";
  let tile = (color: string) => agentTile(color, "dark", OLED_VARS["--surface-2"]);
  let active: Surface[] = [];
  /** The page has its own look with the system's higher contrast on top. */
  let stronger = false;
  const listeners = new Set<() => void>();
  const update = () => {
    const settings = currentTheme();
    const root = document.documentElement;
    const id = platformPresets[host.platform];
    const dark = device.scheme === "dark";
    const platform = followsSystem();
    let paint = devicePaint(settings, device.reduceTransparency);
    let mode: Look["mode"] = "theme";
    if (platform) {
      mode = "platform";
      const spec = presetById(id + (dark ? "-dark" : "-light"))?.spec;
      const palette = host.platform === "android" ? device.palette : undefined;
      const accent = palette?.accent ?? device.accent;
      paint = paintOf({ ...spec, scheme: device.scheme, bold: !!device.contrast,
        bg: hex(palette?.page) ? palette.page : spec?.bg ?? (dark ? "#121216" : "#ffffff"),
        accent: hex(accent) ? accent : spec?.accent ?? (dark ? "#97baff" : "#0066c9") }, id, device.reduceTransparency || settings.calm);
      paint.attrs["data-platform-look"] = host.platform === "linux" ? "gnome" : host.platform;
      if (device.contrast) paint.attrs["data-native-contrast"] = "";
      if (device.reduceTransparency || settings.calm) paint.attrs["data-native-solid"] = "";
      if (palette) for (const key of Object.keys(keys) as (keyof Colors)[]) {
        const value = palette[key];
        if (hex(value)) paint.vars[keys[key]] = paint.vars["--device-" + key] = value;
      }
      applyNativePaint(paint);
      stronger = false;
    } else {
      if (paint?.attrs["data-era"]) mode = "web";
      // Higher contrast is the person's setting for everything on this device: the page's own look follows it too.
      const own = paint;
      if (device.contrast && mode === "theme") paint = contrasted(own);
      if (stronger || paint !== own) applyNativePaint(paint);
      stronger = paint !== own;
    }
    const vars = { ...OLED_VARS, ...paint?.vars };
    const colors = {} as Colors;
    for (const key of Object.keys(keys) as (keyof Colors)[]) {
      const color = vars[keys[key]];
      // Native palettes use opaque sRGB, including when the page has a translucent backdrop.
      colors[key] = hex(color) ? color : vars[key === "line" ? "--text-3" : "--bg"];
    }
    active = mode === "web" ? [] : surfaces.filter(s => host.draws.includes(s));
    root.dataset.nativeDraws = active.join(" ");
    root.dataset.nativePlatform = host.platform;
    barDrawnByApp(active.includes("bar"));
    root.toggleAttribute("data-native-still", !!device.reduceMotion);
    textSize(host.platform, Math.min(3.2, Math.max(.75, device.textScale || 1)));
    const shade = paint?.scheme ?? "dark";
    tile = (color) => agentTile(color, shade, shade === "dark" ? colors.raised : colors.panel);
    post({ t: "look", mode, scheme: shade, colors });
    listeners.forEach(cb => cb());
    changed();
  };
  onTheme(update);
  update();
  return {
    followsSystem,
    tile: (color: string) => tile(color),
    largeText: () => host.platform === "ios" && (device.textScale || 1) > LARGEST_ORDINARY,
    selectSystem(follow: boolean) {
      system = follow;
      try { if (follow) localStorage.setItem(choice, "1"); else localStorage.removeItem(choice); } catch { /* Memory only. */ }
    },
    draws: (surface: Surface) => active.includes(surface),
    subscribe: (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    change(next: Appearance) {
      const merged = { ...device, ...next };
      // Some hosts repeat their initial appearance when they receive ready.
      if (JSON.stringify(device) === JSON.stringify(merged)) return;
      device = merged;
      update();
    },
  };
}
