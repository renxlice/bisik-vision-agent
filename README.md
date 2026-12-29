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
- **Early prototype (pre-Jan 11, 2027 — explicitly permitted by hackathon rules):** Built 100% clean-room from scratch in this standalone MIT repo — `VisionPsy2-850M` local client (`llama.cpp` + `transformers`), 3-layer Smart Vision Gate, Laplacian sharpness sensor + `1.5×` crop-zoom recovery, blurry-footnote quarantine, `POST /api/correct` human override, 7-layer security defense, self-healing watchdog, 20 automated tests, and verbatim Track 01 evaluation (`RESULTS.md`).
- **Planned hackathon-week improvements (Jan 11–17, 2027):** Live browser window/tab screen capture (`getDisplayMedia` + auto-polling interval) and interactive one-click UI metric correction + Markdown audit export.

---

## What Each Tool & Component Does

| Component / Tool | Exact Version / Artifact | Role in Pipeline | Measured Latency |
|---|---|---|---|
| **QVAC VisionPsy2-850M** | `qvac/VisionPsy2-850M-GGUF` (`q4_k_m-imat` + `mmproj-q8`) | On-device multimodal slide reading, webcam vs. slide classification, chart+table extraction, crop-zoom recovery (`image`-first, `enable_thinking=false`, `temp=0.0`) | `2.1 – 14.5 s` (async background) |
| **`llama.cpp` `llama-server`** | `b13805` Windows Vulkan x64 / local PATH binary | Local OpenAI-compatible VLM inference server bound strictly to `127.0.0.1:47292` with `--jinja --reasoning off` | `2 ms` health probe |
| **Hugging Face `transformers`** | `scripts/visionpsy_transformers.py` (`qvac/VisionPsy2-850M`) | Stock PyTorch/Transformers reference runner matching the official model card usage example for independent judge verification | Device-dependent |
| **Python + Pillow (`PIL`)** | `ImageFilter.Kernel` (3×3 Laplacian) + `UnsharpMask` | Objective local blur sensor (`lapStd < 11.5`) + `1.5×` bicubic right-panel crop-zoom generator (degrades cleanly if absent) | `~30 ms` local |
| **Node.js 20+ Core (Zero npm deps)** | `src/frame-gate.mjs`, `src/proactive-cache.mjs`, `src/server.mjs` | SHA-256 frame deduplication, single-flight coalescing, O(1) LRU RAM cache, deterministic period-aware contradiction matcher (`Q1 != Q3`), `GET /api/context` bridge & `POST /api/correct` human override | **`0.016 – 0.097 ms`** RAM lookup (`1,000 req / 338 ms`) |
| **Security & Self-Healing Modules** | `src/security.mjs`, `src/resilience.mjs` | 7-layer local security perimeter + circuit breaker + backoff retry + `VisionServerSupervisor` auto-respawn watchdog | `< 0.1 ms` overhead |

### Reference Device, Model & Prompt
- **Tested Hardware:** AMD Ryzen 5 5625U with Radeon Graphics (12 logical cores, 13.8 GB RAM, Windows 11 x64).
- **Exact Prompts:** Verbatim Pass 1 and Pass 2 (crop-zoom) prompts live in [`src/visionpsy-client.mjs`](src/visionpsy-client.mjs) and [`RESULTS.md` §3](RESULTS.md#3-exact-prompts-used).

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
# 1. One-command judge reproducibility check (assets SHA-256 + eval audit + all 20 tests)
npm run verify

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
- **Case 1 (Clean Slide Table):** `4/4` metrics exact on Pass 1 (`14,633 ms` cold / `4,812 ms` warm), **`Validation Accuracy` contradiction caught (`94.2%` vs `91.8%`, `+2.4%`)**, RAM lookup **`0.097 ms`**.
- **Case 2 (Webcam Grid Only):** Cleanly classified `NO_VISUAL_DATA` (`9,936 ms` cold / `2,163 ms` warm, `0` hallucinated metrics), RAM lookup **`0.016 ms`**.
- **Case 3 (Blurry & Cropped Tricky Slide):** Local sharpness check (`lapStd = 10.42 < 11.5`) caught overconfident Pass 1, triggered crop-zoom retry (`18,693 ms` total), **recovered missed metric `Active Pilot Teams: 38`**, quarantined garbled blurry footnotes (`[low-contrast footnote unverified]`), flagged **`Q3 Gross Margin` (`44.8%` vs `41.2%`, `+3.6%`)** with zero false `Q1`/`Q2` alerts, and surfaced honest `medium` confidence + warnings. RAM lookup **`0.024 ms`**.
- **Layer 1 DOM Gate (`shareScreenActive=false`):** **`0.01 ms`** (`0%` model compute).
- **High-Concurrency & Self-Healing Benchmark:** `1,000` concurrent pooled `GET /api/context` requests served in `338 ms` (`0%` errors); `250` simultaneous identical-slide frames coalesced into `1` VLM call; live `VisionServerSupervisor` automatically respawned offline `llama-server` (`healed=True`, `2 ms` health probe).

---

## 7-Layer Defense-in-Depth Security & Self-Healing Architecture

Every security boundary and failure mode is enforced in code ([`src/security.mjs`](src/security.mjs), [`src/resilience.mjs`](src/resilience.mjs)) and verified by `npm test` (`20/20` tests):

1. **Layer 1 — Network & Transport Perimeter:** Strict loopback-only binding (`127.0.0.1`, refuses `0.0.0.0`), `Host` header DNS-rebinding lock, large TCP accept backlog (`1024`), and Slowloris socket timeouts (`headersTimeout`, `requestTimeout`, `keepAliveTimeout`).
2. **Layer 2 — Cross-Origin & CSRF Guard:** Enforces `Origin` / `Sec-Fetch-Site` validation on API routes plus a per-session 192-bit cryptographic token (`X-Bisik-Token`) verified via constant-time `crypto.timingSafeEqual`.
3. **Layer 3 — Adaptive Token-Bucket Rate Limiting:** Separate high-throughput read bucket (`GET /api/context`) and strict write/vision bucket (`POST /api/inspect-*`, returning `429 Too Many Requests` + `Retry-After`) with bounded memory.
4. **Layer 4 — Input, Binary & Schema Sanitization:** Strict `Content-Type: application/json`, prototype-pollution-safe JSON parsing (`__proto__`/`constructor`/`prototype` stripped), pre-decode base64 size cap, raw PNG/JPEG/WebP magic-byte & dimension check (8 MB max), guarded `decodeURIComponent`, null-byte block, and static path containment.
5. **Layer 5 — Outbound SSRF & Subprocess Sandbox:** Strict loopback-only allowlist (blocks cloud metadata `169.254.169.254`, IPv4-mapped IPv6 bypasses `[::ffff:...]`, and embedded `user:pass@` credentials), cross-platform Python resolution with `shell: false` and `0o600` crypto-random temp files.
6. **Layer 6 — Browser & UI Execution Hardening:** `Content-Security-Policy` (`default-src 'self'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin`, `Cross-Origin-Opener-Policy: same-origin`, `Permissions-Policy`, `Referrer-Policy: no-referrer`, zero external CDNs, and zero raw `innerHTML`.
7. **Layer 7 — Output Integrity & Prompt-Injection Containment:** Scrubs control characters and untrusted slide prompt-injection directives (`[redacted-slide-directive]`) before constructing downstream LLM context, never leaks OS file paths or stack traces in HTTP errors, and logs non-PII security telemetry via `GET /api/health`.

### Scale-to-Millions Local-First Design & Self-Healing
- **Zero Central Bottleneck (100 → 1,000,000+ users):** Because every user executes `VisionPsy2-850M` and `bisik-vision-agent` locally on their own machine, concurrency scales linearly with zero central server cost or single point of failure.
- **Per-Node Burst Resilience:** Single-flight frame coalescing + bounded VLM semaphore + O(1) LRU RAM cache ensure sudden burst traffic never crashes local `llama-server`.
- **Autonomous Self-Healing (`BISIK_AUTO_HEAL=1`, enabled by default on `npm start`):** Combines transient backoff retries, a `CLOSED → OPEN → HALF_OPEN` circuit breaker with graceful degraded fallback (preserving cached/audio context without crashing), a background `VisionServerSupervisor` that automatically respawns crashed local `llama-server` with crash-loop protection, and an on-demand `POST /api/heal` trigger.

---

## Project Structure

```text
bisik-vision-agent/
├── README.md                          # Setup, architecture, 7-layer security & reproduction guide
├── RESULTS.md                         # Track 01 evaluation results & Tether Research feedback
├── LICENSE                            # MIT License
├── package.json                       # Zero-dependency Node.js ES module manifest
├── src/
│   ├── security.mjs                   # 7-layer defense-in-depth security primitives
│   ├── resilience.mjs                 # Circuit breaker, retry backoff, semaphore & auto-heal watchdog
│   ├── frame-gate.mjs                 # Magic-byte validator, 3-layer gate, contradiction verifier
│   ├── visionpsy-client.mjs           # Local VisionPsy2 client + Laplacian blur check + crop-zoom
│   ├── proactive-cache.mjs            # 0 ms answer-path LRU cache + single-flight coalescing
│   └── server.mjs                     # Hardened 127.0.0.1 Workbench server & /api/context bridge
├── public/
│   ├── index.html                     # Local Workbench UI
│   ├── styles.css                     # Clean editorial craft styling (zero external fonts/CDNs)
│   └── app.js                         # Safe DOM controller (zero innerHTML) + auto-reconnect health poll
├── scripts/
│   ├── setup-model.ps1 / .sh          # One-command model + llama.cpp installer
│   ├── start-llama-server.ps1 / .sh   # Local VisionPsy2 server launcher (--reasoning off)
│   ├── generate-examples.py           # Reproducible generator for the 3 synthetic test PNGs
│   ├── eval-visionpsy.mjs             # 1-command live evaluation harness (npm run eval)
│   ├── verify-reproducibility.mjs     # 1-command judge verifier (npm run verify)
│   └── visionpsy_transformers.py      # Official Hugging Face transformers reference script
├── examples/
│   ├── reference-report.md            # Fictional verified document (zero PII)
│   ├── case1-clean-slide-table.png    # Case 1 test frame
│   ├── case2-webcam-no-slide.png      # Case 2 test frame
│   ├── case3-blurry-cropped-tricky.png# Case 3 tricky blurry/cropped test frame
│   └── eval-output.json               # Verbatim machine-readable eval run output
└── tests/
    └── agent.test.mjs                 # 20 security, stress, chaos & unit tests (npm test)
```

---

## License

MIT — see [`LICENSE`](LICENSE).
