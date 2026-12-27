import type { Provider } from "@crosstalk/shared";
import { agentOutline } from "../agentMarks";

// SVG allows adjacent arc flags, e.g. "0 013.5-.2". Native path readers
// disagree on these shorthands. Send one token per operand on every host.
const number = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
export function normalizePath(path: string) {
  const parts: string[] = [];
  let arc = false, n = 0;
  for (let i = 0; i < path.length;) {
    const c = path[i];
    if (/[\s,]/.test(c)) { i++; continue; }
    if (/[mlhvzcsqta]/i.test(c)) {
      arc = c === "A" || c === "a";
      n = 0;
      parts.push(c);
      i++;
      continue;
    }
    number.lastIndex = i;
    const value = arc && (n % 7 === 3 || n % 7 === 4) ? (/^[01]$/.test(c) ? c : null) : number.exec(path)?.[0];
    if (!value || !Number.isFinite(Number(value))) return "";
    parts.push(value);
    i += value.length;
    n++;
  }
  return parts.join(" ");
}

const outlines = new Map<Provider, { path: string; box: string }>();
export function markPath(provider: Provider) {
  if (!outlines.has(provider)) {
    const { markup, box } = agentOutline(provider);
    if (!markup) return;
    const path = normalizePath(Array.from(markup.matchAll(/\sd="([^"]+)"/g), m => m[1]).join(" "));
    if (!path) return;
    outlines.set(provider, { path, box });
  }
  return outlines.get(provider);
}

// Only called on the app's own toolbar icons. No SVG markup crosses the bridge.
export function iconPath(svg: Element | null) {
  if (!svg) return;
  const shapes: string[] = [];
  for (const el of svg.querySelectorAll("path,line,polyline,polygon,circle,ellipse,rect")) {
    const a = (name: string) => Number(el.getAttribute(name) || 0);
    switch (el.localName) {
      case "path": shapes.push(el.getAttribute("d") || ""); break;
      case "line": shapes.push(`M${a("x1")} ${a("y1")}L${a("x2")} ${a("y2")}`); break;
      case "polyline": case "polygon":
        shapes.push("M" + el.getAttribute("points") + (el.localName === "polygon" ? "Z" : ""));
        break;
      case "circle": case "ellipse": {
        const rx = a("r") || a("rx"), ry = a("r") || a("ry");
        const start = `${a("cx") - rx} ${a("cy")}`, arc = `A${rx} ${ry} 0 1 0 `;
        shapes.push(`M${start}${arc}${a("cx") + rx} ${a("cy")}${arc}${start}Z`);
        break;
      }
      case "rect": {
        const x = a("x"), y = a("y"), w = a("width"), h = a("height");
        const rx = Math.min(a("rx") || a("ry"), w/2), ry = Math.min(a("ry") || a("rx"), h/2);
        const arc = `a${rx} ${ry} 0 0 1 `;
        shapes.push(rx && ry ? `M${x+rx} ${y}H${x+w-rx}${arc}${rx} ${ry}V${y+h-ry}${arc}-${rx} ${ry}H${x+rx}${arc}-${rx} -${ry}V${y+ry}${arc}${rx} -${ry}Z` :
          `M${x} ${y}h${w}v${h}h-${w}Z`);
      }
    }
  }
  return normalizePath(shapes.join(" ")) || undefined;
}
