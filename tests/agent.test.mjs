/**
 * Automated QA & Security Test Suite for Bisik Vision Agent (node --test).
 * Covers:
 *  - Magic-byte image validation & spoofed binary rejection
 *  - 3-Layer Smart Vision Gate (0 ms DOM bypass + NO_VISUAL_DATA filtering)
 *  - Proactive slide-change frame hash cache (0 ms answer-path lookup + bounded memory)
 *  - Deterministic visual-vs-document contradiction detection & blur warning handling
 *  - SSRF loopback enforcement, Host-header DNS rebinding defense, token auth, & path traversal block
 */

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkScreenShareGate,
  computeFrameHash,
  crossCheckAgainstDocument,
  extractMetricPairs,
  parseVisionResponse,
  validateImageBuffer,
} from "../src/frame-gate.mjs";
import { ProactiveSlideCache } from "../src/proactive-cache.mjs";
import { createAgentServer, isValidLoopbackHost } from "../src/server.mjs";
import { assertLoopbackEndpoint } from "../src/visionpsy-client.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

describe("1. Image Security & Magic-Byte Validation", () => {
  it("accepts real generated PNG screenshots", async () => {
    const buf = await fs.readFile(path.join(ROOT, "examples", "case1-clean-slide-table.png"));
    const res = validateImageBuffer(buf);
    assert.equal(res.valid, true);
    assert.equal(res.mime, "image/png");
    assert.equal(res.width, 1280);
    assert.equal(res.height, 720);
  });

  it("rejects spoofed executable/HTML/PDF payloads renamed as .png", () => {
    const spoofedHtml = Buffer.from("<html><script>alert(1)</script></html>");
    const spoofedPdf = Buffer.from("%PDF-1.7 fake payload 1234567890");
    const spoofedExe = Buffer.from("MZ\x90\x00\x03\x00\x00\x00fakepeheader");
    assert.equal(validateImageBuffer(spoofedHtml).valid, false);
    assert.equal(validateImageBuffer(spoofedPdf).valid, false);
    assert.equal(validateImageBuffer(spoofedExe).valid, false);
  });

  it("rejects oversized buffers above 8 MB cap", () => {
    const huge = Buffer.alloc(8 * 1024 * 1024 + 64);
    huge[0] = 0x89;
    huge[1] = 0x50;
    huge[2] = 0x4e;
    huge[3] = 0x47;
    huge[4] = 0x0d;
    huge[5] = 0x0a;
    huge[6] = 0x1a;
    huge[7] = 0x0a;
    assert.equal(validateImageBuffer(huge).valid, false);
  });
});

describe("2. 3-Layer Smart Vision Gate & Contradiction Matcher", () => {
  it("Layer 1 bypasses VisionPsy2 immediately when shareScreenActive is false", () => {
    const gate = checkScreenShareGate({ shareScreenActive: false });
    assert.equal(gate.shouldRunVision, false);
  });

  it("Layer 2 cleanly filters NO_VISUAL_DATA, webcam_grid_only enum, and webcam-only frames", () => {
    const p1 = parseVisionResponse("NO_VISUAL_DATA");
    assert.equal(p1.hasVisualData, false);
    assert.equal(p1.status, "NO_VISUAL_DATA");

    const p2 = parseVisionResponse("The image shows only participant webcam faces and video-call tiles with no shared slide.");
    assert.equal(p2.hasVisualData, false);
    assert.equal(p2.status, "NO_VISUAL_DATA");

    const p3 = parseVisionResponse(
      JSON.stringify({
        screen_type: "webcam_grid_only",
        has_visual_data: false,
        title: "",
        is_blurry_or_cropped: false,
        confidence: "high",
        warnings: [],
        summary: "Four video-call participant avatars.",
        metrics: [],
      })
    );
    assert.equal(p3.hasVisualData, false);
    assert.equal(p3.status, "NO_VISUAL_DATA");

    // Regression: clean slide JSON with "is_blurry_or_cropped": false must NOT trigger false blur warning!
    const clean = parseVisionResponse(
      JSON.stringify({
        screen_type: "slide_or_document",
        has_visual_data: true,
        title: "Aurora Evaluation",
        is_blurry_or_cropped: false,
        confidence: "high",
        warnings: [],
        summary: "Clean slide table.",
        metrics: [{ label: "F1 Score", value: "90.4%" }],
      })
    );
    assert.equal(clean.confidence, "high");
    assert.equal(clean.warnings.length, 0);
  });

  it("enforces strict period compatibility so Q1/Q2 bars never falsely contradict Q3 Gross Margin", async () => {
    const refDoc = await fs.readFile(path.join(ROOT, "examples", "reference-report.md"), "utf8");
    const parsed = parseVisionResponse(
      JSON.stringify({
        screen_type: "slide_or_document",
        has_visual_data: true,
        title: "Q3 Margin Ledger",
        is_blurry_or_cropped: false,
        confidence: "high",
        warnings: [],
        summary: "Quarterly margin chart.",
        metrics: [
          { label: "Q1 Gross Margin (%)", value: "36.4%" },
          { label: "Q2 Gross Margin (%)", value: "38.9%" },
          { label: "Q3 Gross Margin", value: "44.8%" },
          { label: "Quarterly Gross Margin (%)", value: "44.8%", note: "Q3 (Slide)" },
        ],
      })
    );
    const check = crossCheckAgainstDocument(parsed, refDoc);
    assert.equal(check.contradictions.length, 1);
    assert.equal(check.contradictions[0].label, "Q3 Gross Margin");
    assert.equal(check.contradictions[0].screenValue, "44.8%");
  });

  it("extracts metrics and flags exact contradiction against verified reference report", async () => {
    const refDoc = await fs.readFile(path.join(ROOT, "examples", "reference-report.md"), "utf8");
    const docMetrics = extractMetricPairs(refDoc);
    assert.ok(docMetrics.length >= 6);

    const mockVision = parseVisionResponse(
      JSON.stringify({
        has_visual_data: true,
        title: "Aurora Edge Classifier — Chapter 4 Evaluation",
        is_blurry_or_cropped: false,
        confidence: "high",
        warnings: [],
        summary: "Slide 14 displays model validation metrics.",
        metrics: [
          { label: "Validation Accuracy", value: "94.2%" },
          { label: "F1 Score", value: "90.4%" },
          { label: "Median Latency (p50)", value: "142 ms" },
          { label: "False Positive Rate", value: "2.1%" },
        ],
      })
    );

    const check = crossCheckAgainstDocument(mockVision, refDoc);
    assert.equal(check.matches.length, 3);
    assert.equal(check.contradictions.length, 1);
    assert.equal(check.contradictions[0].label, "Validation Accuracy");
    assert.equal(check.contradictions[0].screenValue, "94.2%");
    assert.equal(check.contradictions[0].documentValue, "91.8%");
  });

  it("preserves blurry/cropped warnings and lowers confidence honestly", () => {
    const parsed = parseVisionResponse(
      JSON.stringify({
        has_visual_data: true,
        title: "Q3 Margin Ledger",
        is_blurry_or_cropped: true,
        confidence: "high",
        warnings: ["Rightmost notes column is cut off."],
        summary: "Compressed slide showing Q3 gross margin 44.8%.",
        metrics: [{ label: "Q3 Gross Margin", value: "44.8%" }],
      })
    );
    assert.equal(parsed.confidence, "medium");
    assert.ok(parsed.warnings.length >= 2);
  });
});

describe("3. Proactive Cache (0 ms Answer Path & Bounded Memory)", () => {
  it("deduplicates unchanged slides without re-invoking VisionPsy2", async () => {
    let calls = 0;
    const cache = new ProactiveSlideCache({
      visionInspector: async () => {
        calls += 1;
        return {
          modelUsed: "mock-visionpsy2",
          elapsedMs: 1200,
          firstPassMs: 1200,
          retryMs: 0,
          rawModelAnswer: '{"has_visual_data":true,"title":"Slide 14","confidence":"high","warnings":[],"summary":"Test","metrics":[{"label":"Validation Accuracy","value":"94.2%"}]}',
          retryRawAnswer: null,
          corrections: [],
          finalParsed: parseVisionResponse('{"has_visual_data":true,"title":"Slide 14","confidence":"high","warnings":[],"summary":"Test","metrics":[{"label":"Validation Accuracy","value":"94.2%"}]}'),
          imageMeta: { width: 1280, height: 720 },
        };
      },
    });
    const refDoc = await fs.readFile(path.join(ROOT, "examples", "reference-report.md"), "utf8");
    cache.setReferenceDocument(refDoc);

    const imgBuf = await fs.readFile(path.join(ROOT, "examples", "case1-clean-slide-table.png"));
    const first = await cache.ingestFrame(imgBuf, { shareScreenActive: true });
    const second = await cache.ingestFrame(imgBuf, { shareScreenActive: true });
    const ctx = cache.getLatestContext();

    assert.equal(calls, 1);
    assert.equal(first.cacheHit, false);
    assert.equal(second.cacheHit, true);
    assert.equal(computeFrameHash(imgBuf), first.frameHash);
    assert.ok(ctx.lookupMs < 50, `Expected instant RAM lookup (< 50 ms), got ${ctx.lookupMs} ms`);
    assert.equal(ctx.contradictions.length, 1);
  });

  it("enforces zero VisionPsy2 calls on Layer 1 DOM bypass", async () => {
    let calls = 0;
    const cache = new ProactiveSlideCache({
      visionInspector: async () => {
        calls += 1;
        throw new Error("Should not be called!");
      },
    });
    const imgBuf = await fs.readFile(path.join(ROOT, "examples", "case2-webcam-no-slide.png"));
    const res = await cache.ingestFrame(imgBuf, { shareScreenActive: false });
    assert.equal(calls, 0);
    assert.equal(res.source, "gate_bypass");
  });
});

describe("4. Security Hardening (SSRF, DNS Rebinding, Auth Token, Path Traversal)", () => {
  it("blocks non-loopback VisionPsy2 endpoints by default (SSRF protection)", () => {
    assert.doesNotThrow(() => assertLoopbackEndpoint("http://127.0.0.1:47292/v1/chat/completions"));
    assert.doesNotThrow(() => assertLoopbackEndpoint("http://localhost:47292/v1/chat/completions"));
    assert.throws(() => assertLoopbackEndpoint("http://169.254.169.254/latest/meta-data/"), /Blocked non-loopback/);
    assert.throws(() => assertLoopbackEndpoint("https://evil.example.com/v1/chat/completions"), /Blocked non-loopback/);
  });

  it("validates loopback Host headers cleanly", () => {
    assert.equal(isValidLoopbackHost("127.0.0.1:47291"), true);
    assert.equal(isValidLoopbackHost("localhost:47291"), true);
    assert.equal(isValidLoopbackHost("attacker.example.com"), false);
  });

  it("enforces session token on POST endpoints and blocks path traversal on HTTP server", async () => {
    const app = await createAgentServer({ port: 0, sessionToken: "test-secret-token-1234567890" });
    const { port } = await app.listen();
    try {
      const base = `http://127.0.0.1:${port}`;

      // Missing token must be rejected (401)
      const unauth = await fetch(`${base}/api/document`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "hello" }),
      });
      assert.equal(unauth.status, 401);

      // Valid token succeeds
      const auth = await fetch(`${base}/api/document`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Bisik-Token": "test-secret-token-1234567890",
        },
        body: JSON.stringify({ text: "Validation Accuracy: 91.8%" }),
      });
      assert.equal(auth.status, 200);

      // Path traversal must fail (403 or 404)
      const trav = await fetch(`${base}/examples/..%2fpackage.json`);
      assert.ok(trav.status === 403 || trav.status === 404);

      // Strict CSP header present on HTML
      const home = await fetch(`${base}/`);
      assert.equal(home.status, 200);
      assert.match(home.headers.get("content-security-policy") || "", /default-src 'self'/);
      assert.equal(home.headers.get("x-frame-options"), "DENY");
    } finally {
      await app.close();
    }
  });
});
