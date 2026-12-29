#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/models/VisionPsy2-850M-GGUF"

echo "Downloading qvac/VisionPsy2-850M-GGUF (~551 MB total)..."
hf download qvac/VisionPsy2-850M-GGUF \
  VisionPsy2-850M-q4_k_m-imat.gguf \
  mmproj-VisionPsy2-850M-q8.gguf \
  --local-dir "$ROOT/models/VisionPsy2-850M-GGUF"

echo "Done. Ensure llama-server (from llama.cpp) is on PATH, then run: ./scripts/start-llama-server.sh"
