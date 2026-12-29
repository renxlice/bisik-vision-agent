# Launches local QVAC VisionPsy2-850M OpenAI-compatible server bound strictly to 127.0.0.1:47292.
param(
  [int]$Port = 47292,
  [int]$GpuLayers = 99
)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Server = "$Root\runtime\llama\llama-server.exe"
if (-not (Test-Path $Server)) {
  $Server = "llama-server"
}
$Model = "$Root\models\VisionPsy2-850M-GGUF\VisionPsy2-850M-q4_k_m-imat.gguf"
$Mmproj = "$Root\models\VisionPsy2-850M-GGUF\mmproj-VisionPsy2-850M-q8.gguf"

if (-not (Test-Path $Model) -or -not (Test-Path $Mmproj)) {
  Write-Error "Missing VisionPsy2 GGUF weights. Run .\scripts\setup-model.ps1 first."
  exit 1
}

& $Server `
  --host 127.0.0.1 `
  --port $Port `
  -m $Model `
  --mmproj $Mmproj `
  -c 8192 `
  -ngl $GpuLayers `
  --jinja `
  --reasoning off `
  --image-min-tokens 64 `
  --image-max-tokens 1024
