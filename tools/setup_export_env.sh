#!/usr/bin/env bash
# One-time: a Linux (WSL) Python env with NVIDIA NeMo, to export the French speech model.
# NeMo is only needed by the developer, once. End users never run this.
# Run from Windows:  wsl -d Ubuntu -u root -- bash tools/setup_export_env.sh
#
# Safe to re-run: every step skips what is already done, and pip reuses its download cache,
# so a failed run continues from where it stopped instead of downloading everything again.
set -euo pipefail

# 1. System packages (only if something is missing)
PKGS="python3-venv python3-dev build-essential libsndfile1 ffmpeg"
if ! dpkg -s $PKGS >/dev/null 2>&1; then
  apt-get update
  apt-get install -y $PKGS
else
  echo "[1/4] system packages: already installed"
fi

# 2. Python env (kept if it exists)
VENV="$HOME/.venvs/livecap-export"
[ -x "$VENV/bin/python" ] || python3 -m venv "$VENV"
. "$VENV/bin/activate"
echo "[2/4] env: $VENV"

# 3. CPU-only torch, pinned: NeMo 3.0 was built against torch 2.13 (2.16 removed torch.jit.script).
#    pip skips it if this exact version is already installed.
pip install "torch==2.13.0" --index-url https://download.pytorch.org/whl/cpu
echo "[3/4] torch: $(python -c 'import torch; print(torch.__version__)')"

# 4. NeMo + ONNX tools (already-installed packages are skipped, downloads come from cache)
#    onnxscript: newer torch versions export ONNX through it.
pip install "nemo_toolkit[asr]==3.0.0" "onnx==1.23.2" "onnxruntime==1.32.0" "torch==2.13.0" onnxscript \
  --extra-index-url https://download.pytorch.org/whl/cpu
# Import everything tools/export_model.py uses, so a missing piece shows up now, not mid-export.
python -c "import torch, onnx, onnxscript, onnxruntime, nemo.collections.asr; \
from onnxruntime.quantization import quantize_dynamic; \
assert torch.__version__.startswith('2.13'), torch.__version__; print('[4/4] NeMo ready')"
