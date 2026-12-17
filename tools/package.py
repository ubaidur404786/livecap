"""Build the release zips (the extension folder, model included): dist/LiveCap-<version>.zip
for users and GitHub, dist/LiveCap-<version>-store.zip for the Chrome Web Store.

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
files = [p for p in sorted(EXT.rglob("*")) if p.is_file() and p.relative_to(EXT).parts[0] not in SKIP
         and p.name not in ("ref_00.bin", "preproc.json")]
(ROOT / "dist").mkdir(exist_ok=True)
# Two zips with the same files: one unzips to a LiveCap/ folder (Load unpacked, GitHub release),
# the other has manifest.json at the top, as the Chrome Web Store upload needs.
for name, folder in ((f"LiveCap-{version}.zip", Path("LiveCap")), (f"LiveCap-{version}-store.zip", Path())):
    out = ROOT / "dist" / name
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for p in files:
            z.write(p, folder / p.relative_to(EXT))
    print(f"{out}  ({out.stat().st_size / 1e6:.0f} MB)")
