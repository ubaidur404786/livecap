"""Build the one-click download: dist/LiveCap-<version>.zip (the extension folder, model included).

Users unzip it and pick the folder in chrome://extensions -> Load unpacked. Nothing else to install.
Run after tools/export_model.py has filled extension/model/:  python tools/package.py
"""
import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT = ROOT / "extension"
SKIP = {"lab"}                     # developer benchmark page and its test clips
NEED = ["model.int8.onnx", "manifest.json", "mel_fb.bin", "window.bin", "tokens.json"]

missing = [f for f in NEED if not (EXT / "model" / f).exists()]
if missing:
    raise SystemExit(f"extension/model/ is missing {missing}: run tools/export_model.py first")

version = json.loads((EXT / "manifest.json").read_text(encoding="utf-8"))["version"]
out = ROOT / "dist" / f"LiveCap-{version}.zip"
out.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for p in sorted(EXT.rglob("*")):
        rel = p.relative_to(EXT)
        if p.is_file() and rel.parts[0] not in SKIP and p.name not in ("ref_00.bin", "preproc.json"):
            z.write(p, Path("LiveCap") / rel)
print(f"{out}  ({out.stat().st_size / 1e6:.0f} MB)")
