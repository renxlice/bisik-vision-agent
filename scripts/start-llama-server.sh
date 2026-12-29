#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-47292}"
GPU_LAYERS="${GPU_LAYERS:-99}"
MODEL="$ROOT/models/VisionPsy2-850M-GGUF/VisionPsy2-850M-q4_k_m-imat.gguf"
MMPROJ="$ROOT/models/VisionPsy2-850M-GGUF/mmproj-VisionPsy2-850M-q8.gguf"

exec llama-server \
  --host 127.0.0.1 \
  --port "$PORT" \
  -m "$MODEL" \
  --mmproj "$MMPROJ" \
  -c 8192 \
  -ngl "$GPU_LAYERS" \
  --jinja \
  --reasoning off \
  --image-min-tokens 64 \
  --image-max-tokens 1024
