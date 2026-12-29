# Bisik Vision Agent

**Zero-blocking, 100% on-device meeting screen-vision sidecar powered by [QVAC VisionPsy2-850M](https://huggingface.co/qvac/VisionPsy2-850M).**

Built for the **VisionPsy Hackathon: Build Agents That See** (**Track 01 · Everyday Apps**).

---

## Who It Helps & The Problem

During high-stakes live calls—thesis defenses, technical interviews, client reviews, and quarterly finance syncs—presenters frequently share slides or KPI tables whose numbers **quietly contradict your verified notes or report**.

Two hard constraints make existing AI meeting tools fail here:
1. **Privacy:** Uploading live screenshots of NDA decks, financial ledgers, or internal dashboards to cloud vision APIs is a non-starter.
2. **Latency:** Real-time copilots like **Bisik.** commit to **sub-second (< 1 s) answer latency**. Running a local VLM synchronously when someone asks a question adds **2–14 seconds** of awkward silence on a normal laptop.

**Bisik Vision Agent** solves both constraints cleanly:
- **100% Local & Private:** Screenshots stay strictly on `127.0.0.1` and are analyzed by local `qvac/VisionPsy2-850M`—**0 bytes** ever leave the device.
- **0 ms Answer-Path Blocking (Proactive Background Cache):** `VisionPsy2-850M` inspects shared slides asynchronously in the background *only when the active slide changes*. When the user needs an answer, `GET /api/context` returns pre-parsed slide metrics and document contradictions from RAM in **`< 0.05 ms`**.
- **3-Layer Smart Vision Gate:**
  - **Layer 1 (DOM/Metadata Gate — `0.01 ms`):** When no screen-share is active, `VisionPsy2` is bypassed completely (`0%` compute).
  - **Layer 2 (Visual Relevance Gate — `NO_VISUAL_DATA`):** Distinguishes video-call webcam grids from real slides/tables/charts so participant faces never hallucinate slide numbers.
  - **Layer 3 (Objective Blur Sensor + Crop-Zoom Recovery):** Uses a local Laplacian sharpness probe (`lapStd < 11.5`) to catch low-bandwidth compression blur even when the 850M model is overconfident, automatically triggering a local `1.5×` UnsharpMask right-panel crop-zoom pass and honest uncertainty warnings.

---

## What Already Existed vs. What Was Built for This Hackathon

- **Existing context:** **Bisik.** is our real-time audio/document meeting copilot that previously relied exclusively on speech transcripts and local text documents, with no screen-reading capability.
- **Built 100% from scratch for VisionPsy Hackathon (this standalone MIT repo):**
  - Clean-room local sidecar architecture (`src/visionpsy-client.mjs`, `src/frame-gate.mjs`, `src/proactive-cache.mjs`, `src/server.mjs`) with zero proprietary code.
  - Official `VisionPsy2-850M` integration following Tether AI Research best practices (**image before text**, **`enable_thinking=false`**, deterministic `temperature=0.0`) via both **`llama.cpp`** and **`transformers`** (`scripts/visionpsy_transformers.py`).
  - Objective Laplacian sharpness detector + targeted crop-zoom retry pipeline for low-bandwidth blurry/cropped meeting frames.
  - Deterministic visual-vs-document contradiction engine with strict time-period compatibility (`Q1 != Q3`) and deduplication.
  - Hardened local Workbench UI (`public/`) + `GET /api/context` loopback bridge + 1-command reproducible evaluation harness (`scripts/eval-visionpsy.mjs`) + 13 automated unit & security tests (`tests/agent.test.mjs`).

---

## Architecture

```text
Meeting Window / Screenshot
         │
         ▼
┌──────────────────────────────────────────────────────────┐
│ Layer 1: Share-Screen Gate (0.01 ms)                     │
│  shareScreenActive=false ──► Skip VisionPsy2 (0% CPU)    │
└───────────────────────────┬──────────────────────────────┘
                            │ active slide
                            ▼
┌──────────────────────────────────────────────────────────┐
│ SHA-256 Frame Hash Deduplication (< 1 ms)                │
│  Unchanged pixels ──► Serve RAM Cache immediately        │
└───────────────────────────┬──────────────────────────────┘
                            │ new slide frame
                            ▼
┌──────────────────────────────────────────────────────────┐
│ Local Laplacian Sharpness Probe (~30 ms, Pillow)         │
│  + QVAC VisionPsy2-850M (127.0.0.1:47292, image-first,   │
│    enable_thinking=false, temp=0.0)                      │
└───────────────────────────┬──────────────────────────────┘
                            │
        ┌───────────────────┴───────────────────┐
        ▼                                       ▼
 Layer 2: webcam_grid_only            Layer 3: slide_or_document
  ──► NO_VISUAL_DATA                   If lapStd < 11.5 or low confidence:
      (0 hallucinated metrics)          ──► 1.5x Crop-Zoom Retry Pass
                                        ──► Merge + Log Corrections
                                        ──► Deterministic Cross-Check vs.
                                            Verified Local Document
                                                    │
                                                    ▼
                                     Bounded RAM Cache (MAX 20 slides)
                                                    │
                     ┌──────────────────────────────┴──────────────────┐
                     ▼                                                 ▼
        Interactive Workbench UI                         Bisik. Desktop Bridge
        http://127.0.0.1:47291                           GET /api/context (< 0.05 ms)
```

---

## Quick Start (Reproduce in 3 Commands)

### Prerequisites
- **Node.js `>= 20`** (zero npm runtime dependencies—pure built-in Node ES modules!)
- **Python `>= 3.10`** with `Pillow` (used for local sharpness check, crop-zoom retry, and optional `transformers` runner)
- **~560 MB free disk** for `qvac/VisionPsy2-850M-GGUF` weights

### Step 1 — Download `VisionPsy2-850M-GGUF` + `llama.cpp` Runtime

**Windows (PowerShell):**
```powershell
.\scripts\setup-model.ps1
```

**macOS / Linux:**
```bash
chmod +x scripts/setup-model.sh scripts/start-llama-server.sh
./scripts/setup-model.sh
```

### Step 2 — Start Local `VisionPsy2-850M` Server (`127.0.0.1:47292`)

**Windows (PowerShell):**
```powershell
.\scripts\start-llama-server.ps1
```

**macOS / Linux:**
```bash
./scripts/start-llama-server.sh
```

> **Note:** Both scripts launch `llama-server` on loopback `127.0.0.1:47292` with `--jinja --reasoning off` (disabling thinking mode as required by the VisionPsy2 model card) and `--image-min-tokens 64 --image-max-tokens 1024`.

### Step 3 — Run Tests, Reproducible Evaluation, and Workbench UI

Open a second terminal in the repository root:

```bash
# 1. Run all 13 unit & security tests (offline, ~230 ms)
npm test

# 2. Reproduce all 3 Track 01 examples live on VisionPsy2-850M
#    Writes verbatim outputs + timings to examples/eval-output.json
npm run eval

# 3. Launch the local interactive Workbench UI & Desktop Bridge
npm start
# Open http://127.0.0.1:47291 in your browser
```

### Optional: Run Official Hugging Face `transformers` Verification

To test any image directly against the unquantized `qvac/VisionPsy2-850M` checkpoint using Hugging Face `transformers` (`image` before `text`, `enable_thinking=False`):

```bash
python scripts/visionpsy_transformers.py examples/case1-clean-slide-table.png
```

---

## Measured Results Summary

Full verbatim outputs, screenshots, corrections, and research feedback are documented in **[`RESULTS.md`](RESULTS.md)** and [`examples/eval-output.json`](examples/eval-output.json).

- **Device:** AMD Ryzen 5 5625U with Radeon Graphics (12 cores, 13.8 GB RAM, Windows 11 x64)
- **Case 1 (Clean Slide Table):** `4/4` metrics exact on Pass 1 (`4,812 ms`), **`Validation Accuracy` contradiction caught (`94.2%` vs `91.8%`, `+2.4%`)**, RAM lookup **`0.042 ms`**.
- **Case 2 (Webcam Grid Only):** Cleanly classified `NO_VISUAL_DATA` (`2,163 ms`, `0` hallucinated metrics), RAM lookup **`0.009 ms`**.
- **Case 3 (Blurry & Cropped Tricky Slide):** Local sharpness check (`lapStd = 10.42 < 11.5`) caught overconfident Pass 1, triggered crop-zoom retry, **recovered missed metric `Active Pilot Teams: 38`**, flagged **`Q3 Gross Margin` (`44.8%` vs `41.2%`, `+3.6%`)** with zero false `Q1`/`Q2` alerts, and surfaced honest `medium` confidence + warnings. RAM lookup **`0.025 ms`**.
- **Layer 1 DOM Gate (`shareScreenActive=false`):** **`0.01 ms`** (`0%` model compute).

---

## Security & Privacy Hardening

Because a local meeting sidecar processes sensitive screen frames, every boundary is hardened by default (verified in `tests/agent.test.mjs`):
- **Loopback-Only Binding & SSRF Protection:** Both the companion bridge (`127.0.0.1:47291`) and `VisionPsy2` client (`127.0.0.1:47292`) strictly reject non-loopback hosts by default.
- **DNS Rebinding Protection:** Rejects HTTP requests whose `Host` header is not `127.0.0.1`, `localhost`, or `[::1]`.
- **CSRF / Write Protection:** Per-session random 192-bit token (`X-Bisik-Token`) verified via constant-time `crypto.timingSafeEqual` on all state-changing `POST` endpoints.
- **Magic-Byte Image Validation:** Inspects raw PNG/JPEG/WebP headers and enforces an 8 MB ceiling (never trusts file extensions or client MIME strings).
- **Strict CSP & Zero Raw `innerHTML`:** `default-src 'self'`, zero external CDNs, and safe DOM construction across `public/app.js`.

---

## Project Structure

```text
bisik-vision-agent/
├── README.md                          # Setup, architecture, reproduction guide
├── RESULTS.md                         # Track 01 evaluation results & Tether Research feedback
├── LICENSE                            # MIT License
├── package.json                       # Zero-dependency Node.js ES module manifest
├── src/
│   ├── frame-gate.mjs                 # Magic-byte validator, 3-layer gate, contradiction verifier
│   ├── visionpsy-client.mjs           # Local VisionPsy2 client + Laplacian blur check + crop-zoom
│   ├── proactive-cache.mjs            # 0 ms answer-path RAM cache & bounded slide history
│   └── server.mjs                     # Hardened 127.0.0.1 Workbench server & /api/context bridge
├── public/
│   ├── index.html                     # Local Workbench UI
│   ├── styles.css                     # Clean editorial craft styling (zero external fonts/CDNs)
│   └── app.js                         # Safe DOM controller (zero innerHTML)
├── scripts/
│   ├── setup-model.ps1 / .sh          # One-command model + llama.cpp installer
│   ├── start-llama-server.ps1 / .sh   # Local VisionPsy2 server launcher (--reasoning off)
│   ├── generate-examples.py           # Reproducible generator for the 3 synthetic test PNGs
│   ├── eval-visionpsy.mjs             # 1-command live evaluation harness (npm run eval)
│   └── visionpsy_transformers.py      # Official Hugging Face transformers reference script
├── examples/
│   ├── reference-report.md            # Fictional verified document (zero PII)
│   ├── case1-clean-slide-table.png    # Case 1 test frame
│   ├── case2-webcam-no-slide.png      # Case 2 test frame
│   ├── case3-blurry-cropped-tricky.png# Case 3 tricky blurry/cropped test frame
│   └── eval-output.json               # Verbatim machine-readable eval run output
└── tests/
    └── agent.test.mjs                 # 13 automated unit & security tests (npm test)
```

---

## License

MIT — see [`LICENSE`](LICENSE).
