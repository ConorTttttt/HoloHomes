#!/usr/bin/env python3
"""Prepares real (non-sensitive) photographs for the browser media acceptance test.

    python3 -I e2e/media-live/make-real-photos.py <out dir> <photo.jpg> [<photo.jpg> ...]

Each input photograph (for example the CC-BY-SA Ubuntu wallpapers in /usr/share/backgrounds) is
re-encoded as a camera-style JPEG carrying SENSITIVE metadata that a host must never publish: GPS
position, camera make/model/serial, owner name and capture time. The browser pipeline must strip all
of it; the test asserts none of these markers reach the media DNA or any other participant.
Writes <out>/photos.json (file names, sizes, sha256, and the markers to look for).
"""
import hashlib, json, sys
from pathlib import Path
from PIL import Image

out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
MARKERS = {"owner": "Fictional Owner Clara Testcase", "serial": "SN-HH-TEST-99881", "make": "HoloCam", "model": "HH-Sensitive-1"}
records = []
for i, src in enumerate(sys.argv[2:]):
    im = Image.open(src).convert("RGB")
    exif = Image.Exif()
    exif[0x010F] = MARKERS["make"]          # Make
    exif[0x0110] = MARKERS["model"]         # Model
    exif[0x013B] = MARKERS["owner"]         # Artist
    exif[0x0132] = "2026:12:01 10:00:00"    # DateTime
    exif[0x0112] = 1                        # Orientation
    ifd = exif.get_ifd(0x8769)              # Exif IFD
    ifd[0xA431] = MARKERS["serial"]         # BodySerialNumber
    gps = exif.get_ifd(0x8825)              # GPS IFD: 51.5392 N, 0.1419 W (fictional property)
    gps[1] = "N"; gps[2] = (51.0, 32.0, 21.12)
    gps[3] = "W"; gps[4] = (0.0, 8.0, 30.84)
    name = f"IMG_{4100 + i}.jpg"
    path = out / name
    im.save(path, "JPEG", quality=92, exif=exif.tobytes())
    data = path.read_bytes()
    assert MARKERS["serial"].encode() in data and MARKERS["owner"].encode() in data, "metadata was not embedded"
    records.append({"file": name, "source": Path(src).name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(), "width": im.width, "height": im.height})
(out / "photos.json").write_text(json.dumps({"markers": MARKERS, "photos": records}, indent=2))
print(f"wrote {len(records)} photographs with sensitive metadata to {out}")
