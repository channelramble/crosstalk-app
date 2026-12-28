// A picture on this machine as Claude Duet can look at it: an answer through the connector holds about 150,000
// characters, so a bigger one is made smaller first, with what the machine has (sips on a Mac, ImageMagick or ffmpeg).

import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const KINDS: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
/** As a file; in the answer it's a third bigger. */
export const MOST_BYTES = 96_000;
/** Tried in turn until it's small enough: the longest side in pixels, and the JPEG quality. */
const TRIES: [side: number, quality: number][] = [
  [1568, 72],
  [1200, 60],
  [900, 45],
];

const ending = (path: string) => /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() ?? "";
export const isPicture = (path: string): boolean => ending(path) in KINDS || ending(path) === "heic";

/** The command that writes `path` smaller, as a JPEG, to `out`; null when this machine has none. */
function shrinker(path: string, out: string, side: number, quality: number, which = Bun.which): string[] | null {
  if (process.platform === "darwin") return ["/usr/bin/sips", "-s", "format", "jpeg", "-s", "formatOptions", String(quality), "-Z", String(side), path, "--out", out];
  const magick = which("magick") ?? which("convert");
  if (magick) return [magick, `${path}[0]`, "-auto-orient", "-background", "white", "-flatten", "-resize", `${side}x${side}>`, "-quality", String(quality), out];
  const ffmpeg = which("ffmpeg");
  return ffmpeg ? [ffmpeg, "-loglevel", "error", "-y", "-i", path, "-frames:v", "1", "-vf", `scale='min(${side},iw)':'min(${side},ih)':force_original_aspect_ratio=decrease`, "-q:v", String(Math.round((100 - quality) / 6)), out] : null;
}

export async function pictureFor(path: string): Promise<{ words: string; image: { data: string; mimeType: string } }> {
  const size = statSync(path).size;
  const mb = `${size < 1e6 ? `${Math.max(1, Math.round(size / 1000))} KB` : `${(size / 1e6).toFixed(1)} MB`}`;
  const kind = KINDS[ending(path)];
  if (kind && size <= MOST_BYTES) return { words: `a picture (${mb})`, image: { data: readFileSync(path).toString("base64"), mimeType: kind } };
  const dir = mkdtempSync(join(tmpdir(), "crosstalk-picture-"));
  try {
    const out = join(dir, "small.jpg");
    for (const [side, quality] of TRIES) {
      const argv = shrinker(path, out, side, quality);
      if (!argv) throw new Error(`This picture is too big to show (${mb}), and this machine has nothing to make it smaller. Installing ImageMagick would do.`);
      const p = Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
      const timer = setTimeout(() => p.kill(), 20_000);
      const code = await p.exited;
      clearTimeout(timer);
      if (code !== 0) throw new Error(`This picture couldn't be opened (${mb}).`);
      if (statSync(out).size <= MOST_BYTES) return { words: `a picture (${mb}, shown smaller)`, image: { data: readFileSync(out).toString("base64"), mimeType: "image/jpeg" } };
    }
    throw new Error(`This picture is too big to show (${mb}), also when it's made smaller.`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
