"""Draw LiveCap's icons (red rounded square, white "CC") as PNGs, no image library needed.
Run: python tools/make_icons.py  ->  extension/icons/icon{16,32,48,128}.png
"""
import math
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "extension" / "icons"
RED, WHITE = (198, 40, 40), (255, 255, 255)


def pixel(x, y):
    """Colour at (x, y) in a 1×1 square, or None for transparent."""
    r = 0.2                                                    # corner radius
    cx, cy = min(max(x, r), 1 - r), min(max(y, r), 1 - r)
    if math.hypot(x - cx, y - cy) > r:
        return None
    for ox in (0.31, 0.69):                                   # two "C" rings, open on the right
        d, a = math.hypot(x - ox, y - 0.5), math.atan2(y - 0.5, x - ox)
        if 0.11 <= d <= 0.19 and abs(a) > 0.75:
            return WHITE
    return RED


def png(size):
    ss, rows = 4, []                                          # 4×4 supersampling for smooth edges
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            acc, n = [0, 0, 0], 0
            for i in range(ss):
                for j in range(ss):
                    c = pixel((x + (i + 0.5) / ss) / size, (y + (j + 0.5) / ss) / size)
                    if c:
                        n += 1
                        acc = [a + b for a, b in zip(acc, c)]
            row += bytes([a // n for a in acc] + [255 * n // ss ** 2]) if n else bytes(4)
        rows.append(bytes(row))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(b"".join(rows), 9)) + chunk(b"IEND", b""))


OUT.mkdir(exist_ok=True)
for s in (16, 32, 48, 128):
    (OUT / f"icon{s}.png").write_bytes(png(s))
print("icons ->", OUT)
