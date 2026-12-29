#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODEL_REPO="${VISIONPSY_HF_REPO:-qvac/VisionPsy2-850M-GGUF}"
mkdir -p "$ROOT/models/VisionPsy2-850M-GGUF"

if ! command -v hf >/dev/null 2>&1; then
  echo "ERROR: Hugging Face CLI ('hf') not found. Install with: pip install -U huggingface_hub" >&2
  exit 1
fi

echo "Downloading $MODEL_REPO (~551 MB total)..."
hf download "$MODEL_REPO" \
  VisionPsy2-850M-q4_k_m-imat.gguf \
  mmproj-VisionPsy2-850M-q8.gguf \
  --local-dir "$ROOT/models/VisionPsy2-850M-GGUF"

echo "Done. Ensure llama-server (from llama.cpp) is on PATH, then run: ./scripts/start-llama-server.sh"
