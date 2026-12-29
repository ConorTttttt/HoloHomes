#!/usr/bin/env python3
"""Generate crisp multi-resolution HoloHomes desktop icons (16..512 px) via Pillow supersampling."""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "assets" / "icons"
OUT_DIR.mkdir(parents=True, exist_ok=True)

SIZE = 1024  # 2x supersample base

def make_base() -> Image.Image:
    img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Rounded dark espresso background (#231D1A)
    draw.rounded_rectangle((48, 48, 976, 976), radius=216, fill=(35, 29, 26, 255))
    # Subtle warm ivory inner border
    draw.rounded_rectangle((64, 64, 960, 960), radius=200, outline=(232, 226, 217, 42), width=8)

    # Warm ivory house body (#FAF9F6)
    house_poly = [
        (336, 464),
        (512, 312),
        (688, 464),
        (688, 704),
        (680, 728),
        (660, 736),
        (364, 736),
        (344, 728),
        (336, 704),
    ]
    draw.polygon(house_poly, fill=(250, 249, 246, 255))

    # Terracotta roofline stroke (#C85B39)
    roof = [(252, 496), (512, 268), (772, 496)]
    draw.line(roof, fill=(200, 91, 57, 255), width=68, joint="curve")
    for px, py in (roof[0], roof[2]):
        draw.ellipse((px - 34, py - 34, px + 34, py + 34), fill=(200, 91, 57, 255))
    draw.ellipse((512 - 34, 268 - 34, 512 + 34, 268 + 34), fill=(217, 115, 82, 255))

    # Terracotta arched doorway / hearth
    draw.rectangle((452, 592, 572, 736), fill=(196, 82, 48, 255))
    draw.ellipse((452, 532, 572, 652), fill=(217, 115, 82, 255))

    # Subtle peer-network accent nodes
    draw.ellipse((512 - 20, 216 - 20, 512 + 20, 216 + 20), fill=(232, 226, 217, 216))
    draw.ellipse((236 - 16, 512 - 16, 236 + 16, 512 + 16), fill=(232, 226, 217, 165))
    draw.ellipse((788 - 16, 512 - 16, 788 + 16, 512 + 16), fill=(232, 226, 217, 165))

    return img

def main() -> None:
    base = make_base()
    for s in (16, 32, 48, 128, 256, 512):
        resized = base.resize((s, s), Image.Resampling.LANCZOS)
        out = OUT_DIR / f"holohomes-{s}.png"
        resized.save(out, "PNG", optimize=True)
        print(f"wrote {out}")
    base.resize((256, 256), Image.Resampling.LANCZOS).save(ROOT / "assets" / "icon-256.png", "PNG", optimize=True)
    print(f"wrote {ROOT / 'assets' / 'icon-256.png'}")

if __name__ == "__main__":
    main()
