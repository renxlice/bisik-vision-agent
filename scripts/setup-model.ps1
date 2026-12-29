# Downloads official QVAC VisionPsy2-850M GGUF weights and llama.cpp Vulkan binary on Windows.
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
New-Item -ItemType Directory -Force -Path "$Root\runtime\llama", "$Root\models\VisionPsy2-850M-GGUF" | Out-Null

if (-not (Test-Path "$Root\runtime\llama\llama-server.exe")) {
  $zip = "$Root\runtime\llama-vulkan.zip"
  $url = "https://github.com/ggml-org/llama.cpp/releases/download/b13805/llama-b13805-bin-win-vulkan-x64.zip"
  Write-Host "Downloading llama.cpp b13805 (Vulkan x64)..."
  curl.exe -fL --retry 3 -o $zip $url
  Expand-Archive -Path $zip -DestinationPath "$Root\runtime\llama" -Force
  Remove-Item $zip -Force -ErrorAction SilentlyContinue
}

Write-Host "Downloading qvac/VisionPsy2-850M-GGUF (~551 MB total)..."
hf download qvac/VisionPsy2-850M-GGUF `
  VisionPsy2-850M-q4_k_m-imat.gguf `
  mmproj-VisionPsy2-850M-q8.gguf `
  --local-dir "$Root\models\VisionPsy2-850M-GGUF"

Write-Host "Done. Start the local VisionPsy2 server with: .\scripts\start-llama-server.ps1"
