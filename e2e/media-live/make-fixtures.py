#!/usr/bin/env python3
"""Generates decodable property-photograph fixtures for the live media suite.

Each source image is a synthetic landscape with sensitive metadata embedded (GPS, camera make/model/serial,
owner, timestamp). The four variants written beside it mimic the browser pipeline's output: orientation
applied, longest edge 480/960/1600/2400, WebP, and NO metadata. The suite asserts the published bytes carry
none of it. (The browser pipeline itself is covered by ui/src/features/media tests and the Playwright suite.)
"""
import hashlib, json, random, sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
count = int(sys.argv[2]) if len(sys.argv) > 2 else 10
MAX = {"thumbnail": 480, "card": 960, "gallery": 1600, "fullscreen": 2400}
Q = {"thumbnail": 78, "card": 82, "gallery": 85, "fullscreen": 88}

def source(seed):
    rnd = random.Random(seed)
    w, h = 3000, 2000
    img = Image.new("RGB", (w, h))
    d = ImageDraw.Draw(img)
    for y in range(h):
        d.line([(0, y), (w, y)], fill=(40 + y * 120 // h, 90 + (seed * 17) % 90, 180 - y * 90 // h))
    for _ in range(60):
        x, y = rnd.randrange(w), rnd.randrange(h)
        r = rnd.randrange(40, 260)
        d.rectangle([x, y, x + r, y + r // 2], fill=tuple(rnd.randrange(256) for _ in range(3)))
    noise = Image.effect_noise((w, h), 18).convert("RGB")
    return Image.blend(img, noise, 0.28)

manifest = []
for i in range(count):
    img = source(i + 1)
    exif = Image.Exif()
    exif[0x010F] = "SecretCam"; exif[0x0110] = "X100-SERIAL-12345"; exif[0xA431] = "BODYSERIAL-98765"
    exif[0x013B] = "Jane Owner"; exif[0x0132] = "2026:11:02 10:11:12"
    gps = exif.get_ifd(0x8825); gps[1] = "N"; gps[2] = (51.0, 30.0, 26.0); gps[3] = "W"; gps[4] = (0.0, 7.0, 39.0)
    src_path = out / f"source-{i}.jpg"
    img.save(src_path, "JPEG", quality=92, exif=exif)
    item = {"index": i, "source": src_path.name, "sourceBytes": src_path.stat().st_size, "variants": {}}
    for name, longest in MAX.items():
        v = img.copy(); v.thumbnail((longest, longest), Image.LANCZOS)
        p = out / f"photo-{i}-{name}.webp"
        v.save(p, "WEBP", quality=Q[name], method=4)  # no exif/xmp/icc passed: stripped
        data = p.read_bytes()
        item["variants"][name] = {"file": p.name, "width": v.width, "height": v.height, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
    manifest.append(item)
(out / "fixtures.json").write_text(json.dumps(manifest, indent=1))
print(f"wrote {count} photographs to {out}")
