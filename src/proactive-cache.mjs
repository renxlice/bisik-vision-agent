/**
 * Proactive Background Slide Cache (0 ms answer-path overhead).
 *
 * Guarantees Bisik.'s < 1 second answer latency commitment by decoupling
 * VisionPsy2 screen inference (background, triggered only when frame hash changes)
 * from answer generation (instant O(1) RAM lookup in < 2 ms).
 */

import {
  checkScreenShareGate,
  computeFrameHash,
  crossCheckAgainstDocument,
  validateImageBuffer,
} from "./frame-gate.mjs";
import { inspectSlideWithVisionPsy } from "./visionpsy-client.mjs";

const MAX_HISTORY = 20;

export class ProactiveSlideCache {
  constructor({ visionInspector = inspectSlideWithVisionPsy } = {}) {
    this.visionInspector = visionInspector;
    this.referenceDocument = "";
    this.latest = null;
    this.frameHashMap = new Map();
    this.history = [];
    this.stats = {
      framesReceived: 0,
      cacheHits: 0,
      gateSkips: 0,
      visionCalls: 0,
      noVisualDrops: 0,
      contradictionsFound: 0,
    };
  }

  setReferenceDocument(text) {
    this.referenceDocument = String(text ?? "");
    // Re-evaluate contradictions on cached latest entry immediately (0 ms VisionPsy2 re-run!)
    if (this.latest && this.latest.finalParsed?.hasVisualData) {
      const check = crossCheckAgainstDocument(this.latest.finalParsed, this.referenceDocument);
      this.latest = {
        ...this.latest,
        crossCheck: check,
      };
    }
    return {
      ok: true,
      documentLength: this.referenceDocument.length,
    };
  }

  /**
   * Processes a new screen frame in the background.
   * Skips VisionPsy2 when:
   *  1) Layer 1 gate says shareScreenActive === false (0 ms)
   *  2) Frame hash matches an already-analyzed slide (0 ms cache hit)
   */
  async ingestFrame(imageBuffer, meta = {}) {
    this.stats.framesReceived += 1;
    const t0 = performance.now();

    const gate = checkScreenShareGate(meta);
    if (!gate.shouldRunVision) {
      this.stats.gateSkips += 1;
      return {
        source: "gate_bypass",
        elapsedMs: Number((performance.now() - t0).toFixed(2)),
        gateReason: gate.gateReason,
        cachedContext: this.getLatestContext(),
      };
    }

    const validation = validateImageBuffer(imageBuffer);
    if (!validation.valid) {
      throw new Error(validation.reason);
    }

    const frameHash = computeFrameHash(imageBuffer);

    // O(1) cache hit if slide pixels did not change
    if (!meta.forceRefresh && this.frameHashMap.has(frameHash)) {
      this.stats.cacheHits += 1;
      const existing = this.frameHashMap.get(frameHash);
      const refreshedCheck = existing.finalParsed?.hasVisualData
        ? crossCheckAgainstDocument(existing.finalParsed, this.referenceDocument)
        : null;
      const updated = {
        ...existing,
        crossCheck: refreshedCheck,
        lastSeenAt: new Date().toISOString(),
        cacheHit: true,
      };
      this.latest = updated;
      return {
        ...updated,
        source: "cache_hit",
        answerLookupMs: Number((performance.now() - t0).toFixed(2)),
      };
    }

    // Run local VisionPsy2-850M inference
    this.stats.visionCalls += 1;
    const result = await this.visionInspector(imageBuffer, {
      endpoint: meta.endpoint,
      enableCropRetry: meta.enableCropRetry !== false,
    });

    const isNoVisual = !result.finalParsed?.hasVisualData;
    if (isNoVisual) {
      this.stats.noVisualDrops += 1;
    }

    const crossCheck = isNoVisual
      ? null
      : crossCheckAgainstDocument(result.finalParsed, this.referenceDocument);

    if (crossCheck && crossCheck.contradictions.length > 0) {
      this.stats.contradictionsFound += crossCheck.contradictions.length;
    }

    const entry = {
      id: `frame-${Date.now()}-${frameHash.slice(0, 6)}`,
      label: String(meta.label || "Shared Screen Frame").slice(0, 120),
      frameHash,
      capturedAt: new Date().toISOString(),
      source: "visionpsy2_live",
      cacheHit: false,
      modelUsed: result.modelUsed,
      visionElapsedMs: result.elapsedMs,
      firstPassMs: result.firstPassMs,
      retryMs: result.retryMs,
      sharpness: result.sharpness || null,
      rawModelAnswer: result.rawModelAnswer,
      retryRawAnswer: result.retryRawAnswer,
      corrections: result.corrections,
      finalParsed: result.finalParsed,
      crossCheck,
      imageMeta: result.imageMeta,
    };

    // Store in bounded cache (prevent unbounded RAM growth during long meetings)
    this.frameHashMap.set(frameHash, entry);
    if (this.frameHashMap.size > MAX_HISTORY) {
      const oldestKey = this.frameHashMap.keys().next().value;
      this.frameHashMap.delete(oldestKey);
    }

    this.history.unshift(entry);
    if (this.history.length > MAX_HISTORY) {
      this.history.length = MAX_HISTORY;
    }

    // Only overwrite active answer context if the screen had real visual data,
    // or explicitly record NO_VISUAL_DATA state so caller sees clean empty visual context.
    this.latest = entry;
    return entry;
  }

  /**
   * Instant answer-path lookup called by Bisik. Desktop (< 2 ms, zero VisionPsy2 blocking!).
   */
  getLatestContext() {
    const t0 = performance.now();
    if (!this.latest || !this.latest.finalParsed?.hasVisualData) {
      return {
        hasVisualContext: false,
        lookupMs: Number((performance.now() - t0).toFixed(3)),
        status: this.latest?.finalParsed?.status || "EMPTY",
        contextBlock: "",
        contradictions: [],
        warnings: [],
        stats: { ...this.stats },
      };
    }

    const fp = this.latest.finalParsed;
    const cc = this.latest.crossCheck || { matches: [], contradictions: [], unmatchedVisual: [] };
    const metricLines = fp.metrics.map((m) => `- ${m.label}: ${m.value}${m.note ? ` (${m.note})` : ""}`);
    const alertLines = cc.contradictions.map(
      (c) => `[CONTRADICTION] Screen shows ${c.label} = ${c.screenValue}, verified report = ${c.documentValue} (${c.delta}).`
    );

    const contextBlock = [
      `[LOCAL SCREEN CONTEXT via ${this.latest.modelUsed}]`,
      `Slide: ${fp.title}`,
      `Summary: ${fp.summary}`,
      metricLines.length ? `Visible Metrics:\n${metricLines.join("\n")}` : "",
      alertLines.length ? `Document Cross-Check Alerts:\n${alertLines.join("\n")}` : "",
      fp.warnings.length ? `Quality Warnings: ${fp.warnings.join(" | ")}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    return {
      hasVisualContext: true,
      lookupMs: Number((performance.now() - t0).toFixed(3)),
      status: "OK",
      confidence: fp.confidence,
      frameHash: this.latest.frameHash,
      capturedAt: this.latest.capturedAt,
      title: fp.title,
      summary: fp.summary,
      metrics: fp.metrics,
      contradictions: cc.contradictions,
      matches: cc.matches,
      warnings: fp.warnings,
      corrections: this.latest.corrections || [],
      contextBlock,
      stats: { ...this.stats },
    };
  }
}
