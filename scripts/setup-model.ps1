# Downloads official QVAC VisionPsy2-850M GGUF weights and llama.cpp Vulkan binary on Windows.
param(
  [string]$LlamaTag = $(if ($env:LLAMA_CPP_TAG) { $env:LLAMA_CPP_TAG } else { "b13805" }),
  [string]$ModelRepo = $(if ($env:VISIONPSY_HF_REPO) { $env:VISIONPSY_HF_REPO } else { "qvac/VisionPsy2-850M-GGUF" })
)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
New-Item -ItemType Directory -Force -Path "$Root\runtime\llama", "$Root\models\VisionPsy2-850M-GGUF" | Out-Null

if (-not (Get-Command "hf" -ErrorAction SilentlyContinue)) {
  Write-Error "Hugging Face CLI ('hf') not found on PATH. Install with: pip install -U huggingface_hub"
  exit 1
}

if (-not (Test-Path "$Root\runtime\llama\llama-server.exe")) {
  $zip = "$Root\runtime\llama-vulkan.zip"
  $url = "https://github.com/ggml-org/llama.cpp/releases/download/$LlamaTag/llama-$LlamaTag-bin-win-vulkan-x64.zip"
  Write-Host "Downloading llama.cpp $LlamaTag (Vulkan x64)..."
  curl.exe -fL --retry 3 -o $zip $url
  Expand-Archive -Path $zip -DestinationPath "$Root\runtime\llama" -Force
  Remove-Item $zip -Force -ErrorAction SilentlyContinue
}

Write-Host "Downloading $ModelRepo (~551 MB total)..."
hf download $ModelRepo `
  VisionPsy2-850M-q4_k_m-imat.gguf `
  mmproj-VisionPsy2-850M-q8.gguf `
  --local-dir "$Root\models\VisionPsy2-850M-GGUF"

Write-Host "Done. Start the local VisionPsy2 server with: .\scripts\start-llama-server.ps1"
