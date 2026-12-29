/**
 * Official QVAC VisionPsy2-850M Local Inference Client.
 *
 * Hardened & Self-Healing:
 *  - Image block is placed strictly BEFORE text prompt.
 *  - enable_thinking is explicitly set to false, temperature = 0.0.
 *  - Layer 5 SSRF protection: loopback-only allowlist (blocks cloud metadata & IPv4-mapped IPv6).
 *  - Transient retry with exponential backoff + jitter on network resets / 502 / 503 / 504.
 *  - Cross-platform Python resolution (BISIK_PYTHON -> python3 -> python -> py -3) with
 *    0o600 crypto-random temp files and shell:false (zero command-injection risk).
 */

import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { normalizeLabel, parseVisionResponse, validateImageBuffer } from "./frame-gate.mjs";
import { withTransientRetry } from "./resilience.mjs";
import { assertLoopbackEndpoint } from "./security.mjs";

const execFileAsync = promisify(execFile);

export { assertLoopbackEndpoint };

export const DEFAULT_VISION_ENDPOINT =
  process.env.VISIONPSY_URL || "http://127.0.0.1:47292/v1/chat/completions";
export const DEFAULT_MODEL_NAME =
  process.env.VISIONPSY_MODEL || "VisionPsy2-850M-q4_k_m-imat";

const parsedSharpnessEnv = Number.parseFloat(process.env.BISIK_SHARPNESS_THRESHOLD || "11.5");
export const SHARPNESS_BLUR_THRESHOLD =
  Number.isFinite(parsedSharpnessEnv) && parsedSharpnessEnv >= 1 && parsedSharpnessEnv <= 100
    ? parsedSharpnessEnv
    : 11.5;

export const VISION_SYSTEM_PROMPT =
  "You are an on-device screen-reading assistant for live meetings. Extract only visible facts from shared slides, tables, charts, or code. Never invent hidden numbers.";

export const VISION_USER_PROMPT = [
  "Inspect this live meeting screenshot and return ONE compact JSON object.",
  'First classify "screen_type": use "webcam_grid_only" if the screen ONLY shows video-call participant avatars or webcam tiles with NO shared slide, chart, table, document, or code; otherwise use "slide_or_document".',
  'If "screen_type" is "webcam_grid_only", return: {"screen_type": "webcam_grid_only", "has_visual_data": false, "title": "", "is_blurry_or_cropped": false, "confidence": "high", "warnings": [], "summary": "No shared slide or document visible.", "metrics": []}',
  'If "screen_type" is "slide_or_document", return: {"screen_type": "slide_or_document", "has_visual_data": true, "title": "short slide title", "is_blurry_or_cropped": false, "confidence": "high|medium|low", "warnings": [], "summary": "1-2 sentence factual summary", "metrics": [{"label": "Exact Metric Name", "value": "exact visible value with unit", "note": "optional visible note"}]}',
  "Rules: Copy numbers and units verbatim from the image. Never use generic placeholders like 'Metric Name'. If text looks blurry or cropped at the border, set is_blurry_or_cropped to true, lower confidence, and add a warning.",
].join("\n");

export const CROP_RETRY_PROMPT = [
  "This is a zoomed-in crop of a blurry or partially cropped meeting slide.",
  "Read ONLY the clearly visible metric labels and exact numbers from each row.",
  'Return JSON only: {"screen_type": "slide_or_document", "has_visual_data": true, "title": "...", "is_blurry_or_cropped": true, "confidence": "medium", "warnings": ["..."], "summary": "...", "metrics": [{"label": "...", "value": "..."}]}',
  "Do not guess text that is cut off past the image border.",
].join("\n");

// Cached cross-platform Python binary probe (never hardcodes a single OS binary name)
let cachedPythonSpec = undefined;
async function resolvePythonBinary() {
  if (cachedPythonSpec !== undefined) return cachedPythonSpec;
  const candidates = [];
  if (process.env.BISIK_PYTHON) {
    candidates.push({ bin: process.env.BISIK_PYTHON, prefixArgs: [] });
  }
  if (process.platform === "win32") {
    candidates.push({ bin: "python", prefixArgs: [] });
    candidates.push({ bin: "py", prefixArgs: ["-3"] });
    candidates.push({ bin: "python3", prefixArgs: [] });
  } else {
    candidates.push({ bin: "python3", prefixArgs: [] });
    candidates.push({ bin: "python", prefixArgs: [] });
  }

  for (const cand of candidates) {
    try {
      await execFileAsync(cand.bin, [...cand.prefixArgs, "-c", "import PIL"], {
        timeout: 3000,
        windowsHide: true,
      });
      cachedPythonSpec = cand;
      return cand;
    } catch {
      // Try next candidate
    }
  }
  cachedPythonSpec = null;
  return null;
}

export async function checkVisionServerHealth(endpoint = DEFAULT_VISION_ENDPOINT, timeoutMs = 800) {
  const safeUrl = assertLoopbackEndpoint(endpoint);
  const parsed = new URL(safeUrl);
  const healthUrl = `${parsed.origin}/health`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const t0 = performance.now();
  try {
    const res = await fetch(healthUrl, { signal: controller.signal });
    const latencyMs = Math.round(performance.now() - t0);
    if (!res.ok) {
      return { ok: false, status: res.status, latencyMs, endpoint: parsed.origin };
    }
    const body = await res.json().catch(() => ({}));
    return { ok: true, status: res.status, latencyMs, endpoint: parsed.origin, detail: body };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Math.round(performance.now() - t0),
      endpoint: parsed.origin,
      error: err?.name === "AbortError" ? "Timeout" : String(err?.message || err).slice(0, 140),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function queryVisionPsyLlama(
  imageBuffer,
  {
    endpoint = DEFAULT_VISION_ENDPOINT,
    model = DEFAULT_MODEL_NAME,
    prompt = VISION_USER_PROMPT,
    maxTokens = 420,
    timeoutMs = 35000,
    maxRetries = 1,
    allowRemote = false,
  } = {}
) {
  const validation = validateImageBuffer(imageBuffer);
  if (!validation.valid) {
    const err = new Error(validation.reason);
    err.nonRetryable = true;
    throw err;
  }
  const safeUrl = assertLoopbackEndpoint(endpoint, allowRemote);
  const dataUri = `data:${validation.mime};base64,${imageBuffer.toString("base64")}`;

  const payload = {
    model,
    temperature: 0.0,
    max_tokens: maxTokens,
    chat_template_kwargs: { enable_thinking: false },
    messages: [
      { role: "system", content: VISION_SYSTEM_PROMPT },
      {
        role: "user",
        // Official VisionPsy2 rule: ALWAYS place image BEFORE text question
        content: [
          { type: "image_url", image_url: { url: dataUri } },
          { type: "text", text: prompt },
        ],
      },
    ],
  };

  return withTransientRetry(
    async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const t0 = performance.now();
      try {
        const res = await fetch(safeUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        const elapsedMs = Math.round(performance.now() - t0);
        if (!res.ok) {
          const errBody = await res.text().catch(() => "");
          const err = new Error(`VisionPsy2 server HTTP ${res.status}: ${errBody.slice(0, 180)}`);
          if (res.status >= 400 && res.status < 500) err.nonRetryable = true;
          throw err;
        }

        const json = await res.json();
        const rawText = json?.choices?.[0]?.message?.content ?? "";
        const usage = json?.usage ?? null;
        const cleanModel = json?.model ? path.basename(String(json.model)).replace(/\.gguf$/i, "") : model;

        return {
          rawText,
          elapsedMs,
          usage,
          modelUsed: cleanModel,
          imageMeta: validation,
        };
      } finally {
        clearTimeout(timer);
      }
    },
    { maxRetries, baseDelayMs: 250, maxDelayMs: 1200 }
  );
}

/**
 * Objective local sharpness probe (Laplacian variance via Pillow, ~30 ms).
 * Degrades cleanly (returns null) if Pillow is unavailable so inference never breaks.
 */
export async function measureFrameSharpness(imageBuffer) {
  const py = await resolvePythonBinary();
  if (!py) return null;

  const tmpIn = path.join(os.tmpdir(), `bisik-sharp-${crypto.randomBytes(12).toString("hex")}.img`);
  try {
    await fs.writeFile(tmpIn, imageBuffer, { mode: 0o600 });
    const pyScript = [
      "import sys, json",
      "from PIL import Image, ImageFilter, ImageStat",
      "im = Image.open(sys.argv[1]).convert('L')",
      "edges = im.filter(ImageFilter.FIND_EDGES)",
      "st = ImageStat.Stat(edges)",
      "lap = im.filter(ImageFilter.Kernel((3,3), (0,-1,0,-1,4,-1,0,-1,0), 1, 128))",
      "lap_std = ImageStat.Stat(lap).stddev[0]",
      "print(json.dumps({'edgeMean': round(st.mean[0], 2), 'edgeStd': round(st.stddev[0], 2), 'lapStd': round(lap_std, 2), 'width': im.width, 'height': im.height}))",
    ].join("; ");
    const { stdout } = await execFileAsync(py.bin, [...py.prefixArgs, "-c", pyScript, tmpIn], {
      timeout: 5000,
      windowsHide: true,
    });
    const metrics = JSON.parse(stdout.trim());
    const isBlurry = metrics.lapStd < SHARPNESS_BLUR_THRESHOLD;
    return { ...metrics, threshold: SHARPNESS_BLUR_THRESHOLD, isBlurry };
  } catch {
    return null;
  } finally {
    await fs.unlink(tmpIn).catch(() => {});
  }
}

/**
 * Local right-panel crop-zoom helper for blurry/compressed slides (never leaves device).
 */
export async function createRightPanelZoomCrop(imageBuffer) {
  const py = await resolvePythonBinary();
  if (!py) return null;

  const rand = crypto.randomBytes(12).toString("hex");
  const tmpIn = path.join(os.tmpdir(), `bisik-crop-in-${rand}.img`);
  const tmpOut = path.join(os.tmpdir(), `bisik-crop-out-${rand}.png`);
  try {
    await fs.writeFile(tmpIn, imageBuffer, { mode: 0o600 });
    const pyScript = [
      "import sys",
      "from PIL import Image, ImageFilter",
      "im = Image.open(sys.argv[1]).convert('RGB')",
      "w, h = im.size",
      "crop = im.crop((int(w * 0.48), int(h * 0.12), w, int(h * 0.96)))",
      "up = crop.resize((int(crop.width * 1.5), int(crop.height * 1.5)), Image.Resampling.BICUBIC)",
      "sharp = up.filter(ImageFilter.UnsharpMask(radius=1.2, percent=140, threshold=3))",
      "sharp.save(sys.argv[2], 'PNG')",
    ].join("; ");
    await execFileAsync(py.bin, [...py.prefixArgs, "-c", pyScript, tmpIn, tmpOut], {
      timeout: 8000,
      windowsHide: true,
    });
    return await fs.readFile(tmpOut);
  } catch {
    return null;
  } finally {
    await fs.unlink(tmpIn).catch(() => {});
    await fs.unlink(tmpOut).catch(() => {});
  }
}

/**
 * High-level VisionPsy2 inspection with objective local sharpness detection + targeted crop-zoom retry.
 */
export async function inspectSlideWithVisionPsy(imageBuffer, options = {}) {
  const sharpness = await measureFrameSharpness(imageBuffer);
  const firstPass = await queryVisionPsyLlama(imageBuffer, options);
  const firstParsed = parseVisionResponse(firstPass.rawText);

  let retryPass = null;
  let retryParsed = null;
  let finalParsed = firstParsed;
  const corrections = [];

  if (firstParsed.hasVisualData && sharpness?.isBlurry) {
    const blurNote = `Objective local sharpness check detected low-bandwidth blur (Laplacian std=${sharpness.lapStd} < ${SHARPNESS_BLUR_THRESHOLD}) even though raw model self-reported confidence="${firstParsed.confidence}".`;
    // Quarantine low-contrast footnotes on blurry frames so garbled micro-OCR (e.g. "meet all miss")
    // is never injected as verified fact into downstream answers.
    const quarantinedMetrics = firstParsed.metrics.map((m) =>
      m.note ? { ...m, noteReliable: false } : { ...m, noteReliable: true }
    );
    finalParsed = {
      ...firstParsed,
      metrics: quarantinedMetrics,
      confidence: firstParsed.confidence === "high" ? "medium" : firstParsed.confidence,
      warnings: Array.from(new Set([...firstParsed.warnings, blurNote])),
    };
  }

  const needsRetry =
    options.enableCropRetry !== false &&
    finalParsed.hasVisualData &&
    (sharpness?.isBlurry ||
      finalParsed.confidence !== "high" ||
      finalParsed.warnings.length > 0 ||
      finalParsed.metrics.length === 0);

  if (needsRetry) {
    const croppedBuf = await createRightPanelZoomCrop(imageBuffer);
    if (croppedBuf) {
      try {
        retryPass = await queryVisionPsyLlama(croppedBuf, {
          ...options,
          prompt: CROP_RETRY_PROMPT,
        });
        retryParsed = parseVisionResponse(retryPass.rawText);
        if (retryParsed.hasVisualData && retryParsed.metrics.length > 0) {
          const mergedMetrics = [...finalParsed.metrics];
          for (const rm of retryParsed.metrics) {
            const normR = normalizeLabel(rm.label);
            const idx = mergedMetrics.findIndex((m) => normalizeLabel(m.label) === normR);
            if (idx === -1) {
              mergedMetrics.push(rm);
              corrections.push(`Crop-zoom retry recovered missed metric "${rm.label}: ${rm.value}".`);
            } else if (mergedMetrics[idx].value !== rm.value) {
              corrections.push(
                `Crop-zoom retry spotted reading difference on "${rm.label}": first pass="${mergedMetrics[idx].value}" vs zoom="${rm.value}" (flagged for human check).`
              );
              mergedMetrics[idx] = {
                ...mergedMetrics[idx],
                note: `Zoom reading: ${rm.value} (verify manually)`,
              };
            }
          }
          const mergedWarnings = Array.from(
            new Set([
              ...finalParsed.warnings,
              ...retryParsed.warnings,
              ...(corrections.length > 0
                ? ["Crop-zoom verification ran on blurry frame; confirm flagged values against source document."]
                : []),
            ])
          );
          finalParsed = {
            ...finalParsed,
            metrics: mergedMetrics,
            warnings: mergedWarnings,
            promptInjectionsScrubbed:
              (finalParsed.promptInjectionsScrubbed || 0) + (retryParsed.promptInjectionsScrubbed || 0),
            confidence: finalParsed.confidence === "high" ? "medium" : finalParsed.confidence,
          };
        }
      } catch {
        // Non-fatal: retain original pass cleanly
      }
    }
  }

  return {
    modelUsed: firstPass.modelUsed,
    elapsedMs: firstPass.elapsedMs + (retryPass ? retryPass.elapsedMs : 0),
    firstPassMs: firstPass.elapsedMs,
    retryMs: retryPass ? retryPass.elapsedMs : 0,
    sharpness,
    rawModelAnswer: firstPass.rawText,
    firstParsed,
    retryRawAnswer: retryPass ? retryPass.rawText : null,
    finalParsed,
    corrections,
    imageMeta: firstPass.imageMeta,
  };
}
