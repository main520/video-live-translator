#!/usr/bin/env python3
"""Generate the extension icons (PNG) with Pillow.

The source is intentionally a small, reproducible script so the icons can be
regenerated without any external design asset.

Usage: python3 tools/make-icons.py
"""
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "icons"
SIZE = 1024


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def rounded_gradient(size: int) -> Image.Image:
    top = (37, 99, 235)      # blue-600
    bottom = (124, 58, 237)  # violet-600
    base = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    pixels = base.load()
    for y in range(size):
        color = lerp(top, bottom, y / max(1, size - 1))
        for x in range(size):
            # subtle diagonal light
            light = int(18 * (1 - (x + y) / (2 * size)))
            pixels[x, y] = (
                min(255, color[0] + light),
                min(255, color[1] + light),
                min(255, color[2] + light),
                255,
            )

    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        (0, 0, size - 1, size - 1), radius=int(size * 0.23), fill=255
    )
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(base, (0, 0), mask)
    return out


def draw_icon(size: int) -> Image.Image:
    img = rounded_gradient(size)
    draw = ImageDraw.Draw(img)

    # Play triangle
    cx, cy = size * 0.5, size * 0.40
    r = size * 0.135
    triangle = [
        (cx - r * 0.62, cy - r),
        (cx - r * 0.62, cy + r),
        (cx + r * 0.95, cy),
    ]
    draw.polygon(triangle, fill=(255, 255, 255, 245))

    # Two subtitle bars
    bar_h = max(2, int(size * 0.072))
    bar_r = bar_h // 2
    y1 = int(size * 0.64)
    y2 = int(size * 0.78)
    x1 = int(size * 0.22)
    x2 = int(size * 0.78)
    x3 = int(size * 0.62)
    draw.rounded_rectangle((x1, y1, x2, y1 + bar_h), radius=bar_r, fill=(255, 255, 255, 235))
    draw.rounded_rectangle((x1, y2, x3, y2 + bar_h), radius=bar_r, fill=(255, 255, 255, 180))
    return img


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    master = draw_icon(SIZE)
    for target in (16, 32, 48, 128):
        icon = master.resize((target, target), Image.Resampling.LANCZOS)
        path = OUT / f"icon{target}.png"
        icon.save(path, "PNG", optimize=True)
        print(f"wrote {path.relative_to(ROOT)} ({target}x{target})")


if __name__ == "__main__":
    main()
