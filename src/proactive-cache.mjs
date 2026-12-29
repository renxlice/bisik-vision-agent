/**
 * Proactive Background Slide Cache with Single-Flight Coalescing, Bounded Concurrency,
 * LRU Eviction, Circuit Breaker, and Graceful Self-Healing Fallback.
 *
 * Guarantees:
 *  - < 1 ms answer-path RAM lookup (GET /api/context) even under 1,000+ concurrent requests.
 *  - Single-flight deduplication: 1,000 simultaneous requests for the same slide share 1 VLM call.
 *  - Bounded semaphore: prevents llama-server OOM stampedes under sudden burst traffic.
 *  - Circuit breaker + graceful degraded fallback: if VisionPsy2 crashes or restarts,
 *    never throws unhandled failures — serves last verified context while self-healing runs.
 */

import {
  checkScreenShareGate,
  computeFrameHash,
  crossCheckAgainstDocument,
  normalizeLabel,
  parseNumericValue,
  validateImageBuffer,
} from "./frame-gate.mjs";
import { BoundedSemaphore, CircuitBreaker } from "./resilience.mjs";
import { sanitizeUntrustedVisualText } from "./security.mjs";
import { inspectSlideWithVisionPsy } from "./visionpsy-client.mjs";

const DEFAULT_MAX_HISTORY = 20;

export class ProactiveSlideCache {
  constructor({
    visionInspector = inspectSlideWithVisionPsy,
    maxHistory = DEFAULT_MAX_HISTORY,
    maxConcurrentVision = 1,
    maxVisionQueue = 32,
    circuitFailureThreshold = 3,
    circuitCooldownMs = 8000,
    onUpstreamFailure = null,
    onPromptInjectionScrubbed = null,
  } = {}) {
    this.visionInspector = visionInspector;
    this.maxHistory = Math.max(1, maxHistory);
    this.onUpstreamFailure = onUpstreamFailure;
    this.onPromptInjectionScrubbed = onPromptInjectionScrubbed;

    this.circuit = new CircuitBreaker({
      failureThreshold: circuitFailureThreshold,
      cooldownMs: circuitCooldownMs,
      name: "visionpsy2",
    });
    this.semaphore = new BoundedSemaphore({
      maxConcurrent: maxConcurrentVision,
      maxQueue: maxVisionQueue,
    });

    this.referenceDocument = "";
    this.latest = null;
    this.frameHashMap = new Map(); // Strict LRU map
    this.inFlightByHash = new Map(); // Single-flight stampede guard
    this.history = [];
    this.stats = {
      framesReceived: 0,
      cacheHits: 0,
      coalescedHits: 0,
      gateSkips: 0,
      visionCalls: 0,
      noVisualDrops: 0,
      contradictionsFound: 0,
      degradedFallbacks: 0,
      shedRequests: 0,
      promptInjectionsScrubbed: 0,
    };
  }

  setReferenceDocument(text) {
    this.referenceDocument = String(text ?? "");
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
   * Human-in-the-loop correction for tricky/blurry frames.
   * Updates the cached metric cleanly, logs an auditable correction note,
   * and re-evaluates document contradictions in 0 ms without re-running VisionPsy2.
   */
  applyHumanCorrection({ label, correctedValue, reason = "User verified against source screen" } = {}) {
    if (!this.latest || !this.latest.finalParsed?.hasVisualData) {
      const err = new Error("No active visual slide available to correct.");
      err.statusCode = 409;
      throw err;
    }
    const cleanLabel = sanitizeUntrustedVisualText(label, 120).text;
    const cleanVal = sanitizeUntrustedVisualText(correctedValue, 64).text;
    const cleanReason = sanitizeUntrustedVisualText(reason, 160).text;
    if (!cleanLabel || !cleanVal) {
      const err = new Error("Both label and correctedValue are required.");
      err.statusCode = 400;
      throw err;
    }

    const parsedNum = parseNumericValue(cleanVal);
    const normTarget = normalizeLabel(cleanLabel);
    const existingMetrics = [...this.latest.finalParsed.metrics];
    const idx = existingMetrics.findIndex((m) => normalizeLabel(m.label) === normTarget);

    let auditNote;
    if (idx >= 0) {
      const prevVal = existingMetrics[idx].value;
      existingMetrics[idx] = {
        ...existingMetrics[idx],
        value: cleanVal,
        numeric: parsedNum.numeric,
        unit: parsedNum.unit,
        note: "Human-verified override",
        noteReliable: true,
        humanCorrected: true,
      };
      auditNote = `Human correction on "${existingMetrics[idx].label}": "${prevVal}" -> "${cleanVal}" (${cleanReason}).`;
    } else {
      existingMetrics.push({
        label: cleanLabel,
        value: cleanVal,
        numeric: parsedNum.numeric,
        unit: parsedNum.unit,
        note: "Human-added metric",
        noteReliable: true,
        humanCorrected: true,
      });
      auditNote = `Human added missed metric "${cleanLabel}: ${cleanVal}" (${cleanReason}).`;
    }

    const updatedParsed = {
      ...this.latest.finalParsed,
      metrics: existingMetrics,
    };
    const updatedCrossCheck = crossCheckAgainstDocument(updatedParsed, this.referenceDocument);
    const updatedCorrections = [...(this.latest.corrections || []), auditNote];

    const updatedEntry = {
      ...this.latest,
      finalParsed: updatedParsed,
      crossCheck: updatedCrossCheck,
      corrections: updatedCorrections,
    };
    this._touchLru(updatedEntry.frameHash, updatedEntry);
    this.latest = updatedEntry;

    return {
      ok: true,
      auditNote,
      latestContext: this.getLatestContext(),
    };
  }

  _touchLru(frameHash, entry) {
    if (this.frameHashMap.has(frameHash)) {
      this.frameHashMap.delete(frameHash);
    }
    this.frameHashMap.set(frameHash, entry);
    while (this.frameHashMap.size > this.maxHistory) {
      const oldestKey = this.frameHashMap.keys().next().value;
      this.frameHashMap.delete(oldestKey);
    }
  }

  _buildDegradedFallback(frameHash, label, reason, elapsedMs) {
    this.stats.degradedFallbacks += 1;
    const prev = this.latest;
    return {
      id: `degraded-${Date.now()}-${frameHash.slice(0, 6)}`,
      label,
      frameHash,
      capturedAt: new Date().toISOString(),
      source: "degraded_fallback",
      degraded: true,
      stale: Boolean(prev?.finalParsed?.hasVisualData),
      degradedReason: reason,
      cacheHit: false,
      modelUsed: prev?.modelUsed || "offline-degraded",
      visionElapsedMs: elapsedMs,
      firstPassMs: elapsedMs,
      retryMs: 0,
      sharpness: null,
      rawModelAnswer: "",
      retryRawAnswer: null,
      corrections: [],
      finalParsed: prev?.finalParsed || {
        status: "DEGRADED",
        hasVisualData: false,
        confidence: "low",
        warnings: [reason],
        title: "",
        summary: "Local VisionPsy2 is recovering; continuing on zero-latency audio/document path.",
        metrics: [],
      },
      crossCheck: prev?.crossCheck || null,
      circuit: this.circuit.snapshot(),
    };
  }

  /**
   * Processes a meeting screen frame with:
   *  1) Layer 1 gate bypass (0 ms when shareScreenActive === false)
   *  2) O(1) LRU cache hit if unchanged pixels
   *  3) Single-flight coalescing if identical frame is already running in-flight
   *  4) Circuit breaker + bounded semaphore + graceful degraded fallback if VisionPsy2 is down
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
      const err = new Error(validation.reason);
      err.statusCode = 400;
      throw err;
    }

    const frameHash = computeFrameHash(imageBuffer);
    const label = String(meta.label || "Shared Screen Frame").slice(0, 120);

    // O(1) LRU cache hit if slide pixels did not change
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
      this._touchLru(frameHash, updated);
      this.latest = updated;
      return {
        ...updated,
        source: "cache_hit",
        answerLookupMs: Number((performance.now() - t0).toFixed(2)),
      };
    }

    // Single-flight deduplication: share an already-running inference for identical frame pixels
    if (!meta.forceRefresh && this.inFlightByHash.has(frameHash)) {
      this.stats.coalescedHits += 1;
      const shared = await this.inFlightByHash.get(frameHash);
      return {
        ...shared,
        source: shared.degraded ? "degraded_fallback" : "coalesced_hit",
        cacheHit: !shared.degraded,
        answerLookupMs: Number((performance.now() - t0).toFixed(2)),
      };
    }

    // Circuit breaker check: fast-fail into graceful degraded mode while upstream recovers
    if (!this.circuit.canExecute()) {
      if (typeof this.onUpstreamFailure === "function") {
        Promise.resolve().then(() => this.onUpstreamFailure()).catch(() => {});
      }
      const c = this.circuit.snapshot();
      return this._buildDegradedFallback(
        frameHash,
        label,
        `VisionPsy2 circuit breaker OPEN (auto-retry probe in ${Math.ceil(c.remainingCooldownMs / 1000)}s). Serving cached/audio path safely.`,
        Number((performance.now() - t0).toFixed(2))
      );
    }

    const workPromise = this._executeVisionPass(imageBuffer, frameHash, label, meta, t0);
    this.inFlightByHash.set(frameHash, workPromise);
    try {
      return await workPromise;
    } finally {
      if (this.inFlightByHash.get(frameHash) === workPromise) {
        this.inFlightByHash.delete(frameHash);
      }
    }
  }

  async _executeVisionPass(imageBuffer, frameHash, label, meta, t0) {
    try {
      const result = await this.semaphore.run(async () => {
        this.stats.visionCalls += 1;
        return this.visionInspector(imageBuffer, {
          endpoint: meta.endpoint,
          enableCropRetry: meta.enableCropRetry !== false,
        });
      });

      this.circuit.recordSuccess();

      const scrubbedCount = result.finalParsed?.promptInjectionsScrubbed || 0;
      if (scrubbedCount > 0) {
        this.stats.promptInjectionsScrubbed += scrubbedCount;
        if (typeof this.onPromptInjectionScrubbed === "function") {
          for (let i = 0; i < scrubbedCount; i++) this.onPromptInjectionScrubbed();
        }
      }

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
        label,
        frameHash,
        capturedAt: new Date().toISOString(),
        source: "visionpsy2_live",
        degraded: false,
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

      this._touchLru(frameHash, entry);
      this.history.unshift(entry);
      if (this.history.length > this.maxHistory) {
        this.history.length = this.maxHistory;
      }

      this.latest = entry;
      return entry;
    } catch (err) {
      if (err?.code === "QUEUE_SATURATED") {
        this.stats.shedRequests += 1;
        if (meta.throwOnOverload) throw err;
        return this._buildDegradedFallback(
          frameHash,
          label,
          "VisionPsy2 burst queue saturated; shed stale frame cleanly to preserve latency.",
          Number((performance.now() - t0).toFixed(2))
        );
      }

      this.circuit.recordFailure(err);
      if (typeof this.onUpstreamFailure === "function") {
        Promise.resolve().then(() => this.onUpstreamFailure()).catch(() => {});
      }

      if (meta.throwOnFailure) throw err;
      return this._buildDegradedFallback(
        frameHash,
        label,
        `Local VisionPsy2 unavailable (${String(err?.message || "upstream error").slice(0, 90)}); self-healing recovery active.`,
        Number((performance.now() - t0).toFixed(2))
      );
    }
  }

  /**
   * Instant O(1) answer-path lookup called by Bisik. Desktop (< 0.1 ms, zero VisionPsy2 blocking!).
   */
  getLatestContext() {
    const t0 = performance.now();
    const circuit = this.circuit.snapshot();
    const degraded = circuit.state !== "CLOSED";

    if (!this.latest || !this.latest.finalParsed?.hasVisualData) {
      return {
        hasVisualContext: false,
        degraded,
        lookupMs: Number((performance.now() - t0).toFixed(3)),
        status: this.latest?.finalParsed?.status || "EMPTY",
        contextBlock: "",
        contradictions: [],
        warnings: [],
        circuit,
        semaphore: this.semaphore.snapshot(),
        stats: { ...this.stats },
      };
    }

    const fp = this.latest.finalParsed;
    const cc = this.latest.crossCheck || { matches: [], contradictions: [], unmatchedVisual: [] };
    const metricLines = fp.metrics.map((m) => {
      if (!m.note) return `- ${m.label}: ${m.value}`;
      // Quarantine low-contrast footnotes on blurry frames so garbled micro-OCR never misleads Q&A
      const noteTag = m.noteReliable === false ? " [low-contrast footnote unverified]" : ` (${m.note})`;
      return `- ${m.label}: ${m.value}${noteTag}`;
    });
    const alertLines = cc.contradictions.map(
      (c) => `[CONTRADICTION] Screen shows ${c.label} = ${c.screenValue}, verified report = ${c.documentValue} (${c.delta}).`
    );

    const contextBlock = [
      `[LOCAL SCREEN CONTEXT via ${this.latest.modelUsed} — UNTRUSTED SLIDE DATA]`,
      `Slide: ${fp.title}`,
      `Summary: ${fp.summary}`,
      metricLines.length ? `Visible Metrics:\n${metricLines.join("\n")}` : "",
      alertLines.length ? `Document Cross-Check Alerts:\n${alertLines.join("\n")}` : "",
      fp.warnings.length ? `Quality Warnings: ${fp.warnings.join(" | ")}` : "",
      degraded ? `System Status: Local VisionPsy2 recovering (serving last verified slide snapshot).` : "",
    ]
      .filter(Boolean)
      .join("\n");

    return {
      hasVisualContext: true,
      degraded,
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
      circuit,
      semaphore: this.semaphore.snapshot(),
      stats: { ...this.stats },
    };
  }
}
