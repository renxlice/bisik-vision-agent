/**
 * 3-Layer Smart Vision Gate, Image Magic-Byte Validator, Fast Frame Hash,
 * and Deterministic Visual-vs-Document Contradiction Verifier.
 * Zero external dependencies — pure Node.js ES module.
 */

import crypto from "node:crypto";
import { safeJsonParse, sanitizeUntrustedVisualText } from "./security.mjs";

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB ceiling
const MAX_RAW_MODEL_TEXT = 128 * 1024; // 128 KB ReDoS safety cap
const MAX_DOCUMENT_TEXT = 250 * 1024; // 250 KB ReDoS safety cap

const PLACEHOLDER_LABELS = new Set([
  "...",
  "metric name",
  "exact metric name",
  "metric label",
  "copy row label from image",
  "row name",
  "row title",
  "label",
  "name",
  "metric",
  "value",
  "item",
  "target benchmark",
]);

/**
 * Validates raw image buffer using magic bytes (never trusts file extensions or MIME strings).
 * Supports PNG, JPEG, and WebP.
 */
export function validateImageBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) {
    return { valid: false, reason: "Image buffer is empty or truncated." };
  }
  if (buf.length > MAX_IMAGE_BYTES) {
    return { valid: false, reason: `Image exceeds ${MAX_IMAGE_BYTES / (1024 * 1024)} MB safety limit.` };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    const width = buf.length >= 24 ? buf.readUInt32BE(16) : 0;
    const height = buf.length >= 24 ? buf.readUInt32BE(20) : 0;
    if (width <= 0 || height <= 0 || width > 16000 || height > 16000) {
      return { valid: false, reason: "Invalid PNG dimensions." };
    }
    return { valid: true, mime: "image/png", width, height, bytes: buf.length };
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { valid: true, mime: "image/jpeg", width: null, height: null, bytes: buf.length };
  }

  // WebP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { valid: true, mime: "image/webp", width: null, height: null, bytes: buf.length };
  }

  return { valid: false, reason: "Unsupported or spoofed image binary (only PNG, JPEG, WebP allowed)." };
}

/**
 * Computes a fast deterministic frame fingerprint (< 2 ms) for proactive slide-change detection.
 */
export function computeFrameHash(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex").slice(0, 24);
}

/**
 * Layer 1 DOM / Metadata Screen-Share Gate (0 ms).
 */
export function checkScreenShareGate(meta = {}) {
  if (meta.shareScreenActive === false) {
    return {
      shouldRunVision: false,
      gateReason: "No active screen-share detected in meeting window (0 ms bypass).",
    };
  }
  return {
    shouldRunVision: true,
    gateReason: "Screen-share or manual slide frame eligible for VisionPsy2 inspection.",
  };
}

/**
 * Layer 2 Output Relevance & Quality Classifier.
 * Distinguishes real slide/document/code data from webcam-only frames (`NO_VISUAL_DATA`)
 * without matching JSON schema keys like `"is_blurry_or_cropped": false`.
 */
export function parseVisionResponse(rawText) {
  const cleaned = String(rawText ?? "").slice(0, MAX_RAW_MODEL_TEXT).trim();
  if (!cleaned) {
    return {
      status: "NO_VISUAL_DATA",
      hasVisualData: false,
      confidence: "low",
      warnings: ["Model returned an empty response."],
      title: "",
      summary: "",
      metrics: [],
      promptInjectionsScrubbed: 0,
      rawText: cleaned,
    };
  }

  const upper = cleaned.toUpperCase();
  const isSentinel =
    upper === "NO_VISUAL_DATA" ||
    upper.startsWith("NO_VISUAL_DATA") ||
    /\bNO_VISUAL_DATA\b/.test(upper);

  // Parse JSON block safely (blocks __proto__ / constructor / prototype pollution)
  let parsedJson = null;
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : cleaned;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      const obj = safeJsonParse(candidate.slice(firstBrace, lastBrace + 1));
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        parsedJson = obj;
      }
    } catch {
      parsedJson = null;
    }
  }

  // Extract prose text ONLY (never inspect raw JSON key names!)
  const proseForChecks = parsedJson
    ? [parsedJson.title, parsedJson.summary, ...(Array.isArray(parsedJson.warnings) ? parsedJson.warnings : [])]
        .filter((x) => typeof x === "string")
        .join(" ")
    : cleaned;

  const screenType = String(parsedJson?.screen_type ?? "").toLowerCase().trim();
  const isWebcamEnum =
    screenType === "webcam_grid_only" ||
    screenType === "webcam_only" ||
    screenType === "no_visual_data";

  const webcamOnlyProse =
    /(camera grid only|no screen shared|only (?:shows? )?(?:four |two |three |\d+ )?video[- ]call participant|participant avatars|webcam faces|video[- ]call tiles|no shared slide|no readable (document|slide|data|text))/i.test(
      proseForChecks
    );

  // Gather structured metrics, discarding schema placeholder keys & scrubbing injection payloads
  let promptInjectionsScrubbed = 0;
  const scrub = (val, maxLen) => {
    const s = sanitizeUntrustedVisualText(val, maxLen);
    if (s.scrubbed) promptInjectionsScrubbed += 1;
    return s.text;
  };

  const metrics = [];
  const seen = new Set();
  if (parsedJson && Array.isArray(parsedJson.metrics)) {
    for (const item of parsedJson.metrics.slice(0, 64)) {
      if (!item || typeof item !== "object") continue;
      const label = scrub(item.label ?? item.name ?? item.metric ?? "", 120);
      const value = scrub(item.value ?? "", 64);
      if (!label || !value) continue;
      if (PLACEHOLDER_LABELS.has(label.toLowerCase())) continue;
      const parsedNum = parseNumericValue(value);
      const key = `${normalizeLabel(label)}::${value}`;
      if (!seen.has(key)) {
        seen.add(key);
        metrics.push({
          label,
          value,
          numeric: parsedNum.numeric,
          unit: parsedNum.unit,
          note: scrub(item.note ?? "", 160),
        });
      }
    }
  }

  if (!parsedJson) {
    for (const m of extractMetricPairs(cleaned)) {
      const norm = normalizeLabel(m.label);
      if (!PLACEHOLDER_LABELS.has(m.label.toLowerCase()) && !metrics.some((e) => normalizeLabel(e.label) === norm)) {
        metrics.push({
          ...m,
          label: scrub(m.label, 120),
          value: scrub(m.value, 64),
        });
      }
    }
  }

  if (
    isSentinel ||
    isWebcamEnum ||
    (parsedJson && parsedJson.has_visual_data === false) ||
    (parsedJson && String(parsedJson.status ?? "").toUpperCase() === "NO_VISUAL_DATA") ||
    (webcamOnlyProse && metrics.length === 0)
  ) {
    return {
      status: "NO_VISUAL_DATA",
      hasVisualData: false,
      confidence: "high",
      warnings: [],
      title: "",
      summary: "No presentation slide, table, chart, or readable document detected on screen.",
      metrics: [],
      promptInjectionsScrubbed,
      rawText: cleaned,
    };
  }

  const warnings = [];
  let confidence = "high";

  if (parsedJson) {
    if (typeof parsedJson.confidence === "string") {
      const c = parsedJson.confidence.toLowerCase();
      if (c === "low" || c === "medium" || c === "high") confidence = c;
    }
    if (parsedJson.is_blurry_or_cropped === true) {
      confidence = confidence === "high" ? "medium" : confidence;
      warnings.push("VisionPsy2 flagged the shared frame as blurry, compressed, or partially cropped.");
    }
    if (Array.isArray(parsedJson.warnings)) {
      for (const w of parsedJson.warnings.slice(0, 12)) {
        if (typeof w === "string" && w.trim()) warnings.push(scrub(w, 220));
      }
    }
  }

  // Only inspect actual prose/summary/warnings (NEVER raw JSON key names!)
  if (/(blurry|unclear|hard to read|cut off|cropped|partially visible|low[- ]resolution|illegible|pixelated)/i.test(proseForChecks)) {
    if (confidence === "high") confidence = "medium";
    const msg = "Frame quality warning: text or edge annotations appear blurry or cropped.";
    if (!warnings.some((w) => /blurry|cropped/i.test(w))) warnings.push(msg);
  }

  const title = scrub(
    (parsedJson && typeof parsedJson.title === "string" && parsedJson.title.trim()) ||
      cleaned.split(/\r?\n/)[0].replace(/^#+\s*/, ""),
    120
  );

  const summary = scrub(
    (parsedJson && typeof parsedJson.summary === "string" && parsedJson.summary.trim()) || cleaned,
    360
  );

  return {
    status: "OK",
    hasVisualData: true,
    confidence,
    warnings,
    title,
    summary,
    metrics,
    promptInjectionsScrubbed,
    rawText: cleaned,
  };
}

/**
 * Extracts explicit time-period qualifiers (Q1..Q4, FY2024..FY2029, years) so Q1 never matches Q3.
 */
export function extractPeriodTokens(text) {
  const matches = String(text ?? "").toLowerCase().match(/\b(?:q[1-4]|h[1-2]|fy\d{2,4}|20[1-3]\d)\b/g);
  return new Set(matches || []);
}

export function normalizeLabel(label) {
  return String(label ?? "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9%$]+/g, " ")
    .replace(/\b(the|of|in|on|at|for|value|slide|table|figure|snapshot|draft|quarterly)\b/g, " ")
    .replace(/\binfra\b/g, "infrastructure")
    .replace(/\bp50\b/g, "median")
    .replace(/\binference time\b/g, "latency")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseNumericValue(raw) {
  const str = String(raw ?? "").slice(0, 80).trim();
  const match = str.match(/((?:Rp|USD|EUR|GBP|[$€£])?)\s*(-?\d+(?:[.,]\d+)?)\s*(%|ms|s|kg|mb|gb|tb|x|k|m)?/i);
  if (!match) return { numeric: null, unit: "" };
  const prefix = (match[1] ?? "").trim();
  let numStr = match[2];
  if (/^\d{1,3}(,\d{3})+$/.test(numStr)) {
    numStr = numStr.replace(/,/g, "");
  } else {
    numStr = numStr.replace(",", ".");
  }
  const numeric = Number.parseFloat(numStr);
  const unit = (match[3] || prefix || "").toLowerCase();
  return { numeric: Number.isFinite(numeric) ? numeric : null, unit };
}

export function extractMetricPairs(text) {
  const results = [];
  const seen = new Set();
  const lines = String(text ?? "").slice(0, MAX_DOCUMENT_TEXT).split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.replace(/[*`_]/g, "").replace(/^\s*[-•\d.]+\s*/, "").trim();
    if (!line || line.length > 200) continue;

    const colonMatch = line.match(
      /^([A-Za-z][A-Za-z0-9 /\-()]{2,55}?)\s*[:—|]\s*([$€£]?\s*-?\d+(?:[.,]\d+)?(?:\s*(?:%|ms|s|kg|mb|gb|x))?)/i
    );
    if (colonMatch) {
      const label = colonMatch[1].trim();
      const value = colonMatch[2].replace(/\s+/g, " ").trim();
      const parsed = parseNumericValue(value);
      const norm = normalizeLabel(label);
      if (norm && parsed.numeric !== null && !seen.has(norm)) {
        seen.add(norm);
        results.push({ label, value, numeric: parsed.numeric, unit: parsed.unit, note: "" });
      }
    }
  }
  return results;
}

function labelSimilarity(rawA, rawB) {
  // Enforce strict period compatibility (e.g., Q1 must NEVER match Q3)
  const pA = extractPeriodTokens(rawA);
  const pB = extractPeriodTokens(rawB);
  if (pA.size > 0 && pB.size > 0) {
    let sharedPeriod = false;
    for (const p of pA) {
      if (pB.has(p)) sharedPeriod = true;
    }
    if (!sharedPeriod) return 0;
  }

  const normA = normalizeLabel(rawA);
  const normB = normalizeLabel(rawB);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  if (normA.includes(normB) || normB.includes(normA)) return 0.85;

  const setA = new Set(normA.split(" ").filter((t) => t.length >= 2));
  const setB = new Set(normB.split(" ").filter((t) => t.length >= 2));
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter++;
  }
  return inter / (setA.size + setB.size - inter);
}

/**
 * Cross-checks visual metrics extracted by VisionPsy2 against the user's verified local document.
 * Deduplicates identical contradictions and strictly enforces period matching (Q1 != Q3).
 */
export function crossCheckAgainstDocument(visionParsed, documentText) {
  const docMetrics = extractMetricPairs(documentText);
  const visualMetrics = Array.isArray(visionParsed?.metrics) ? visionParsed.metrics : [];

  const matches = [];
  const contradictions = [];
  const unmatchedVisual = [];
  const seenMatchKeys = new Set();
  const seenContradictionKeys = new Set();

  for (const vm of visualMetrics) {
    if (vm.numeric === null || vm.numeric === undefined) {
      unmatchedVisual.push(vm);
      continue;
    }

    // Include note text (e.g., "Q3 (Slide)") when checking period compatibility
    const visualContextLabel = vm.note ? `${vm.label} ${vm.note}` : vm.label;

    let bestDoc = null;
    let bestSim = 0;
    for (const dm of docMetrics) {
      const sim = labelSimilarity(visualContextLabel, dm.label);
      if (sim > bestSim) {
        bestSim = sim;
        bestDoc = dm;
      }
    }

    if (!bestDoc || bestSim < 0.5) {
      unmatchedVisual.push(vm);
      continue;
    }

    const unitsCompatible = !vm.unit || !bestDoc.unit || vm.unit === bestDoc.unit;
    const diff = Math.abs(vm.numeric - bestDoc.numeric);
    const tol = Math.max(0.05, Math.abs(bestDoc.numeric) * 0.002);

    if (unitsCompatible && diff <= tol) {
      const key = `${normalizeLabel(bestDoc.label)}::${vm.numeric}`;
      if (!seenMatchKeys.has(key)) {
        seenMatchKeys.add(key);
        matches.push({
          label: bestDoc.label,
          screenValue: vm.value,
          documentValue: bestDoc.value,
          similarity: Number(bestSim.toFixed(2)),
        });
      }
    } else if (unitsCompatible) {
      const key = `${normalizeLabel(bestDoc.label)}::${vm.numeric}`;
      if (!seenContradictionKeys.has(key)) {
        seenContradictionKeys.add(key);
        const signedDelta = Number((vm.numeric - bestDoc.numeric).toFixed(2));
        contradictions.push({
          severity: "HIGH",
          label: bestDoc.label,
          screenLabel: vm.label,
          screenValue: vm.value,
          documentValue: bestDoc.value,
          delta: signedDelta > 0 ? `+${signedDelta}${vm.unit}` : `${signedDelta}${vm.unit}`,
          guidance: `Shared screen displays ${vm.value} for ${bestDoc.label}, while your verified document records ${bestDoc.value}. Clarify the discrepancy calmly and cite your verified document.`,
        });
      }
    } else {
      unmatchedVisual.push(vm);
    }
  }

  return {
    documentMetricsCount: docMetrics.length,
    visualMetricsCount: visualMetrics.length,
    matches,
    contradictions,
    unmatchedVisual,
  };
}
