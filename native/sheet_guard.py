"""Check the boundary between the native bar and the dimmed production page."""
from pathlib import Path
from statistics import median
import struct
import zlib


# Empty columns and inclusive row bands on the fixed screenshot devices.
# Skip only intentional one-pixel toolbar separators. Include the entire
# Android fade and both three-pixel GNOME toolbar margins.
BANDS = {
    "android": (474, [(243, 260)], (261, 268)),
    "linux": (620, [(5, 50)], (51, 58)),
    "mac": (660, [(44, 51)], (52, 59)),
    "iphone": (24, [(293, 301)], (303, 311)),
    "ipad": (620, [(162, 170)], (172, 180)),
    "windows": (660, [(40, 47)], (49, 56)),
}


def _column(path, x, last):
    # Hosted workers do not share an image library. Decode only the rows
    # we need of the non-interlaced RGB/RGBA PNGs produced by these runners.
    data = Path(path).read_bytes()
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("Expected a PNG capture")
    width, height, depth, kind, method, filtering, interlace = struct.unpack_from(">IIBBBBB", data, 16)
    if not (x < width <= 8192 and last < height and depth == 8 and kind in (2, 6)
            and method == filtering == interlace == 0):
        raise ValueError("Expected an 8-bit RGB or RGBA screenshot of the test window")
    step = 3 if kind == 2 else 4
    stride = width * step + 1
    chunks = bytearray()
    pos = 8
    while pos + 12 <= len(data):
        size, name = struct.unpack_from(">I4s", data, pos)
        if name == b"IDAT":
            chunks.extend(data[pos + 8:pos + 8 + size])
        pos += size + 12
    raw = zlib.decompressobj().decompress(chunks, (last + 1) * stride)
    previous = bytearray((x + 2) * step)
    result = []
    for y in range(last + 1):
        start = y * stride
        mode = raw[start]
        if mode > 4:
            raise ValueError("Unknown PNG row filter")
        row = bytearray(step) + raw[start + 1:start + 1 + (x + 1) * step]
        if mode:
            for i in range(step, len(row)):
                a, b = row[i - step], previous[i]
                if mode == 4:
                    c = previous[i - step]
                    da, db, dc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                    predictor = a if da <= db and da <= dc else b if db <= dc else c
                else:
                    predictor = a if mode == 1 else b if mode == 2 else (a + b) // 2
                row[i] = (row[i] + predictor) & 255
        r, g, b = row[(x + 1) * step:(x + 1) * step + 3]
        result.append(round((299 * r + 587 * g + 114 * b) / 1000))
        previous = row
    return result


def check_sheet(path, platform):
    x, bands, (first, last) = BANDS[platform]
    levels = _column(path, x, last)
    bar = [levels[y] for lo, hi in bands for y in range(lo, hi + 1)]
    page_rows = levels[first:last + 1]
    page = median(page_rows)
    dark = Path(path).stem.endswith("-dark")
    tolerance = 8 if dark else 6
    if platform == "mac":
        tolerance = 15
    elif platform == "android" and dark:
        # The original double shade lowered an already dark edge by only four.
        tolerance = 3
    print(f"{Path(path).name} x={x} bar {min(bar)}–{max(bar)}, page {page:g}", flush=True)
    if (page < 100) != dark or max(abs(v - page) for v in bar + page_rows) > tolerance:
        raise AssertionError(f"Check the native dimming and page at the edge of {Path(path).name}")
