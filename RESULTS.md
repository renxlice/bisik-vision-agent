# Evaluation Results — Bisik Vision Agent (Track 01: Everyday Apps)

All outputs, latencies, and raw model responses below were captured verbatim from a live local run of **`qvac/VisionPsy2-850M-GGUF`** via `npm run eval` (full machine-readable JSON saved at [`examples/eval-output.json`](examples/eval-output.json)).

---

## 1. Reproducibility & Test Environment

| Field | Value |
|---|---|
| **Timestamp (UTC)** | `2026-12-29T21:26:04.798Z` |
| **Hardware** | AMD Ryzen 5 5625U with Radeon Graphics (12 logical cores, 13.8 GB RAM) |
| **Operating System** | Windows 11 x64 (`win32 10.0.26300`) |
| **Model Repository** | [`qvac/VisionPsy2-850M-GGUF`](https://huggingface.co/qvac/VisionPsy2-850M-GGUF) |
| **Weights** | `VisionPsy2-850M-q4_k_m-imat.gguf` (442.3 MB) + `mmproj-VisionPsy2-850M-q8.gguf` (108.3 MB) |
| **Inference Runtime** | `llama.cpp` `llama-server` (Vulkan/CPU, `--jinja --reasoning off --image-min-tokens 64 --image-max-tokens 1024`) |
| **Decoding Settings** | `temperature = 0.0`, `max_tokens = 420`, `enable_thinking = false`, **image placed strictly BEFORE text prompt** |
| **Reference Document** | [`examples/reference-report.md`](examples/reference-report.md) (100% fictional data, zero PII) |
| **Reproduce Locally** | `npm run verify && npm run eval` |

---

## 2. Latency & Architecture Summary (Why Proactive Background Caching Matters)

`Bisik.` commits to **sub-second (< 1,000 ms) answer latency** during live calls. Running a local 850M VLM synchronously inside the answer path would add **9.9 s – 18.4 s** on cold start (or **2.1 s – 14.1 s** warm) on a standard laptop. By running `VisionPsy2-850M` asynchronously in the background *only when the active slide frame hash changes* and serving cached structured context over local loopback RAM (`GET /api/context`), **answer-path visual overhead drops below `0.1 ms`**:

| Case | Frame Sharpness (`lapStd`) | Background `VisionPsy2` Time | Answer-Path RAM Lookup (`GET /api/context`) | Duplicate-Frame Skip | Status |
|---|---:|---:|---:|---:|---|
| **Case 1** — Clean Meeting Slide Table | `29.78` (crisp) | `14,633 ms` (1 pass, `0 ms` retry) | **`0.097 ms`** | `0.53 ms` | `OK` (`high`, 4/4 metrics, 1 contradiction) |
| **Case 2** — Webcam Grid Only | `17.63` (crisp) | `9,936 ms` (1 pass, `0 ms` retry) | **`0.016 ms`** | `0.07 ms` | `NO_VISUAL_DATA` (`high`, 0 metrics) |
| **Case 3** — Blurry & Cropped Q3 Slide *(Tricky)* | `10.42` (**blurry < 11.5**) | `18,693 ms` (`11,433 ms` pass 1 + `7,260 ms` crop-zoom) | **`0.024 ms`** | `0.64 ms` | `OK` (`medium`, 8 metrics, 1 contradiction, 4 warnings) |
| **Layer 1 DOM Gate** (`shareScreenActive=false`) | N/A | **`0 ms` (0% compute)** | **`0.01 ms`** | N/A | `gate_bypass` |

> **Automated QA, 7-Layer Security, Stress & Self-Healing Suite (`npm test`):** `20/20` passing (`~1.0 s`) — includes **1,000 concurrent pooled HTTP `GET /api/context` requests in `338 ms`**, **250 simultaneous identical-frame requests coalesced into 1 VLM call**, blurry-footnote quarantine + `0 ms` `POST /api/correct` human override, bounded concurrency shedding, O(1) LRU memory-leak check across 100 slides, chaos outage Circuit Breaker + live `llama-server` auto-respawn verification (`healed=True`), and all 7 security layers.

---

## 3. Exact Prompts Used

### Pass 1 Prompt (Image placed BEFORE text, `enable_thinking=false`)
```text
Inspect this live meeting screenshot and return ONE compact JSON object.
First classify "screen_type": use "webcam_grid_only" if the screen ONLY shows video-call participant avatars or webcam tiles with NO shared slide, chart, table, document, or code; otherwise use "slide_or_document".
If "screen_type" is "webcam_grid_only", return: {"screen_type": "webcam_grid_only", "has_visual_data": false, "title": "", "is_blurry_or_cropped": false, "confidence": "high", "warnings": [], "summary": "No shared slide or document visible.", "metrics": []}
If "screen_type" is "slide_or_document", return: {"screen_type": "slide_or_document", "has_visual_data": true, "title": "short slide title", "is_blurry_or_cropped": false, "confidence": "high|medium|low", "warnings": [], "summary": "1-2 sentence factual summary", "metrics": [{"label": "Exact Metric Name", "value": "exact visible value with unit", "note": "optional visible note"}]}
Rules: Copy numbers and units verbatim from the image. Never use generic placeholders like 'Metric Name'. If text looks blurry or cropped at the border, set is_blurry_or_cropped to true, lower confidence, and add a warning.
```

### Pass 2 Crop-Zoom Retry Prompt (Triggered only when local `lapStd < 11.5` or model reports low confidence/warnings)
```text
This is a zoomed-in crop of a blurry or partially cropped meeting slide.
Read ONLY the clearly visible metric labels and exact numbers from each row.
Return JSON only: {"screen_type": "slide_or_document", "has_visual_data": true, "title": "...", "is_blurry_or_cropped": true, "confidence": "medium", "warnings": ["..."], "summary": "...", "metrics": [{"label": "...", "value": "..."}]}
Do not guess text that is cut off past the image border.
```

---

## 4. Detailed Case-by-Case Results (All 3 Track 01 Examples)

### Case 1 — Clean Meeting Slide Table (Real-Time Contradiction Detection)

![Case 1 Clean Meeting Slide Table](examples/case1-clean-slide-table.png)

- **What We Expected:**
  - Detect `hasVisualData = true` in a single pass (zero wasted retries).
  - Extract all 4 visible table metrics verbatim: `Validation Accuracy: 94.2%`, `F1 Score: 90.4%`, `Median Latency (p50): 142 ms`, `False Positive Rate: 2.1%`.
  - Cross-check against [`examples/reference-report.md`](examples/reference-report.md) and immediately flag **`Validation Accuracy`** (`94.2%` on slide vs. `91.8%` in verified report, delta `+2.4%`) while verifying the other 3 metrics match.

- **Original Raw `VisionPsy2-850M` Answer (Pass 1 — `14,633 ms`, `retryMs = 0`):**
```json
{
    "screen_type": "slide_or_document",
    "has_visual_data": true,
    "title": "Aurora Edge Classifier — Chapter 4 Evaluation",
    "is_blurry_or_cropped": false,
    "confidence": "high",
    "warnings": [],
    "summary": "Slide displays evaluation metrics for Aurora Edge Classifier, including validation accuracy of 94.2% and F1 score of 90.4% against target benchmarks.",
    "metrics": [
        {"label": "Validation Accuracy", "value": "94.2%", "note": ""},
        {"label": "F1 Score", "value": "90.4%", "note": ""},
        {"label": "Median Latency (p50)", "value": "142 ms", "note": ""},
        {"label": "False Positive Rate", "value": "2.1%", "note": ""}
    ]
}
```

- **Final System Result:**
  - **Status:** `OK` · **Confidence:** `high` · **Local Sharpness:** `lapStd = 29.78` (crisp — skipped retry cleanly).
  - **Verified Matches (3/3):** `F1 Score (90.4%)`, `Median Latency (p50) (142 ms)`, `False Positive Rate (2.1%)`.
  - **Contradiction Flagged (1/1):** `HIGH — Validation Accuracy: screen=94.2% vs report=91.8% (+2.4%)`.
  - **Corrections Needed:** **None** (100% accurate on Pass 1).

---

### Case 2 — Video-Call Webcam Grid Only (Layer 2 Smart Relevance Gate)

![Case 2 Webcam Grid Only](examples/case2-webcam-no-slide.png)

- **What We Expected:**
  - Even when a screenshot is sent directly to `VisionPsy2-850M` (bypassing Layer 1 DOM detection), the model and Layer 2 gate must recognize that only video-call participant tiles are shown—NO presentation slide, chart, or document—and return `NO_VISUAL_DATA` with **0 hallucinated metrics**.

- **Original Raw `VisionPsy2-850M` Answer (Pass 1 — `9,936 ms`, `retryMs = 0`):**
```json
{
    "screen_type": "webcam_grid_only",
    "has_visual_data": false,
    "title": "Live Meeting Window | Weekly Sync — Camera Grid Only (No Screen Shared)",
    "is_blurry_or_cropped": false,
    "confidence": "high",
    "warnings": [],
    "summary": "Live meeting window showing four participant avatars (D, P, A, S) in a grid layout without shared slide or document",
    "metrics": []
}
```

- **Final System Result:**
  - **Status:** `NO_VISUAL_DATA` · **Has Visual Data:** `false` · **Metrics:** `0` · **Answer-Path Lookup:** `0.016 ms`.
  - **Corrections Needed:** **None** on this prompt revision.
  - **Engineering Iteration Note:** During our first prototype run, asking the 850M model to choose between a bare string sentinel (`NO_VISUAL_DATA`) *or* a JSON schema caused **schema-compliance bias** (the model emitted valid JSON with `"label": "Metric Name", "value": "4 participants"`). Adding an explicit `"screen_type": "webcam_grid_only" | "slide_or_document"` enum *inside* the JSON schema eliminated that failure completely.

---

### Case 3 (Tricky Case) — Low-Bandwidth Blurry, Compressed & Right-Edge Cropped Q3 Slide

![Case 3 Tricky Blurry Cropped Slide](examples/case3-blurry-cropped-tricky.png)

- **Why This Case Is Tricky:**
  - Simulates a poor-bandwidth Zoom/Teams screen-share: downscaled (`1040×584`), Gaussian-blurred, aggressively JPEG-compressed (`Q=32`), and **cropped past the right edge** so margin notes like `"vs 41.2% ledger"` are clipped and faint grey annotations (`"stable QoQ"`, `"met all mos."`) lose contrast.

- **What We Expected:**
  - Detect the low-bandwidth blur/crop honestly (lower confidence + visible warnings) instead of pretending certainty.
  - Extract all 5 Operating KPI rows (including **`Active Pilot Teams: 38`**) and the bar chart values without confusing `Q1 (36.4%)` or `Q2 (38.9%)` with `Q3 Gross Margin`.
  - Flag **exactly one** contradiction: **`Q3 Gross Margin: 44.8% (screen) vs. 41.2% (verified report), delta +3.6%`**.
  - Never invent the cut-off text past the right border.

- **Original Raw `VisionPsy2-850M` Answer — Pass 1 (`11,433 ms`):**
```json
{
    "screen_type": "slide_or_document",
    "has_visual_data": true,
    "title": "Aurora Edge — Q3 Margin & Infrastructure Ledger",
    "is_blurry_or_cropped": false,
    "confidence": "high",
    "warnings": [],
    "summary": "Visible bar chart and table data showing quarterly gross margin percentages and operating KPIs for Q1, Q2, and Q3",
    "metrics": [
        {"label": "Quarterly Gross Margin (%)", "value": "44.8%", "note": "red bar for Q3 (Slide)"},
        {"label": "Q1 Gross Margin", "value": "36.4%", "note": ""},
        {"label": "Q2 Gross Margin", "value": "38.9%", "note": ""},
        {"label": "Q3 Gross Margin", "value": "44.8%", "note": ""},
        {"label": "Monthly Infra Cost", "value": "$1,240", "note": "stable OsQ"},
        {"label": "Target SLA Uptime", "value": "99.5%", "note": "meet all miss"},
        {"label": "p50 Inference Time", "value": "142 ms", "note": "laptop CPU"}
    ]
}
```

- **Where Pass 1 Made Mistakes (Observed Verbatim):**
  1. **Overconfident quality self-assessment:** Reported `"is_blurry_or_cropped": false`, `"confidence": "high"`, and `"warnings": []` even though the frame was visibly Gaussian-blurred and cropped at the right border.
  2. **Dropped Row 3 completely:** Omitted **`Active Pilot Teams: 38`** from the right-hand KPI card.
  3. **OCR distortion on faint compressed grey notes:** Misread `"stable QoQ"` as **`"stable OsQ"`** and `"met all mos."` as **`"meet all miss"`** (meaning inversion!).

- **Automated Local Correction & Crop-Zoom Retry — Pass 2 (`7,260 ms`):**
  1. Our objective local Laplacian sharpness sensor measured **`lapStd = 10.42 < 11.5`** (`isBlurry = true`), automatically overriding the model's `"high"` confidence to `"medium"` and appending an explicit blur warning.
  2. Because `isBlurry === true`, the agent locally cropped the right KPI panel (`48%–100%` width), upscaled `1.5×` with bicubic + `UnsharpMask`, and ran a targeted second `VisionPsy2-850M` pass:

```json
{
    "screen_type": "slide_or_document",
    "has_visual_data": true,
    "title": "Operating KPIs (Q3 Snapshot)",
    "is_blurry_or_cropped": true,
    "confidence": "medium",
    "warnings": ["blurry or partially cropped image"],
    "summary": "operating KPIs data snapshot",
    "metrics": [
        {"label": "Q3 Gross Margin", "value": "44.8%"},
        {"label": "Monthly Infra Cost", "value": "$1,240"},
        {"label": "Active Pilot Teams", "value": "38"},
        {"label": "Target SLA Uptime", "value": "99.5%"},
        {"label": "p50 Inference Time", "value": "142 ms"}
    ]
}
```

- **Final System Result (After Correction):**
  - **Corrections Logged:** `Crop-zoom retry recovered missed metric "Active Pilot Teams: 38".`
  - **Honest Calibration:** Confidence downgraded to **`medium`** with 4 transparent warnings (objective `lapStd = 10.42 < 11.5`, model's `"blurry or partially cropped image"`, and manual confirmation reminder).
  - **Verified Matches (4/4):** `Monthly Infrastructure Cost ($1,240)`, `Target SLA Uptime (99.5%)`, `Median Latency (p50) (142 ms)`, and **`Active Pilot Teams (38)`** (recovered!).
  - **Contradiction Flagged (1/1):** **`Q3 Gross Margin: screen=44.8% vs report=41.2% (+3.6%)`**. Strict period matching (`Q1 != Q3`, `Q2 != Q3`) prevented false contradictions on historical bar chart columns.
  - **Active Mitigation for Garbled Low-Contrast Footnotes:** Because Pass 1 corrupted low-contrast grey footnotes (`"met all mos."` → `"meet all miss"`, `"stable QoQ"` → `"stable OsQ"`), frames flagged by `sharpness.isBlurry === true` automatically mark extracted footnotes `noteReliable: false` and quarantine them as `[low-contrast footnote unverified]` inside `GET /api/context` so downstream answers never hallucinate inverted footnote claims.
  - **Human-in-the-Loop Override (`POST /api/correct`):** If a user visually confirms a value on a degraded slide, calling `POST /api/correct` records an auditable `Human correction` entry and immediately re-runs document cross-checking in `0 ms` without re-invoking `VisionPsy2`.

---

## 5. Difficult-Case Failure & Mitigation Matrix (What Can Still Go Wrong)

| Failure Mode | Observed / Expected Behavior | Automated System Mitigation | What Could Still Go Wrong |
|---|---|---|---|
| **Low-bandwidth blur + dropped table row** *(Observed in Case 3)* | Pass 1 self-reported `confidence="high"` and omitted Row 3 (`Active Pilot Teams: 38`) | Local Pillow Laplacian sensor (`lapStd = 10.42 < 11.5`) overrides confidence → triggers `1.5×` UnsharpMask crop-zoom → recovers Row 3 | Extreme sub-360p compression where digits themselves merge (`6` vs `8`); mitigated by `medium` confidence warning + human override |
| **Faint grey footnote OCR inversion** *(Observed in Case 3)* | `"met all mos."` misread as `"meet all miss"` | `noteReliable: false` quarantines footnotes on blurry frames into `[low-contrast footnote unverified]` in `contextBlock` | Footnotes on crisp slides with intentionally tiny `< 8px` fonts may still need manual verification |
| **Right-edge cropped slide borders** *(Observed in Case 3)* | `"vs 41.2% ledger"` clipped past right boundary | Prompt forbids inventing cut-off text; verifier cross-checks visible primary metric (`44.8%`) directly against local report (`41.2%`) | If the primary numeric column itself is cropped off-screen, no contradiction can be computed until presenter scrolls |
| **Overlapping popups / webcam PiP / handwritten notes** *(Residual risk)* | A Zoom chat toast or presenter webcam tile can occlude a KPI cell | `POST /api/correct` lets the user override or add a metric with a `0 ms` audit trail; Layer 2 filters pure webcam grids cleanly | Heavy occlusion over the exact contradicting digit or stylized cursive handwriting can still cause misses — documented honestly to the user |

---

## 6. Concrete Feedback for Tether AI Research

Working closely with `qvac/VisionPsy2-850M` across real screen-share scenarios surfaced **three actionable research insights** we would love Tether AI Research to improve in future VisionPsy releases:

1. **Calibration on Low-Bandwidth Blur & Cropped Borders (Highest Priority):**
   - On `case3-blurry-cropped-tricky.png` (`Laplacian std = 10.42`), Pass 1 predicted `"is_blurry_or_cropped": false` and `"confidence": "high"`, while quietly dropping Row 3 (`Active Pilot Teams: 38`) and corrupting faint grey sub-text (`"met all mos."` → `"meet all miss"`). Only after cropping/upscaling did the model recognize `"is_blurry_or_cropped": true`.
   - **Suggestion for Research:** Include synthetic JPEG-compressed (`Q=20–40`), downscaled, and border-cropped UI/slide screenshots during VLM fine-tuning with explicit abstention/uncertainty labels so small 850M models reliably self-report visual degradation without requiring an external classical sharpness sensor.

2. **Literal Copy Bias on Quoted JSON Prompt Placeholders:**
   - During development, putting descriptive English phrases inside example JSON slots in `CROP_RETRY_PROMPT` (e.g., `"label": "Exact Metric Name"` or `"label": "copy row label from image"`) caused `VisionPsy2-850M` on zoomed crops to echo those exact placeholder strings for every metric row. Switching the schema slots to neutral ellipses (`"label": "..."`) immediately restored 100% real label extraction (`"Active Pilot Teams": "38"`).
   - **Suggestion for Research:** Strengthen instruction-following resistance against schema-example string echoing when structured JSON prompts are paired with tightly cropped images.

3. **Schema-Compliance Bias vs. Bare Negative Sentinels:**
   - When prompted *"return `NO_VISUAL_DATA` if no slide is visible, otherwise return JSON"*, the 850M model preferred wrapping webcam avatars inside the JSON schema rather than breaking format to output a bare string. Making negative classification a first-class enum *inside* the JSON schema (`"screen_type": "webcam_grid_only"`) fixed accuracy to 100%.
   - **Suggestion for Research:** Expose more negative/irrelevant-frame refusal examples in post-training so compact on-device vision agents can cheaply reject non-document screens in meeting/desktop pipelines.
