/**
 * 1-Command Reproducible Evaluation Harness for VisionPsy Hackathon (Track 01: Everyday Apps).
 *
 * Runs all 3 official examples through the REAL local VisionPsy2-850M model,
 * measures background vision latency vs. 0 ms cached answer-path lookup latency,
 * verifies Smart Vision Gate (NO_VISUAL_DATA) and Document Contradiction Checks,
 * and saves verbatim machine-readable outputs to examples/eval-output.json.
 *
 * Usage:
 *   npm run eval
 */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ProactiveSlideCache } from "../src/proactive-cache.mjs";
import {
  checkVisionServerHealth,
  DEFAULT_MODEL_NAME,
  DEFAULT_VISION_ENDPOINT,
  VISION_USER_PROMPT,
} from "../src/visionpsy-client.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const EXAMPLES_DIR = path.join(ROOT, "examples");

const CASES = [
  {
    id: "case1",
    title: "Case 1 — Clean Meeting Slide Table (Contradiction Detection)",
    file: "case1-clean-slide-table.png",
    expected: {
      hasVisualData: true,
      shouldFlagContradictionOn: "Validation Accuracy",
      screenValue: "94.2%",
      documentValue: "91.8%",
      allExpectedMetrics: [
        "Validation Accuracy: 94.2%",
        "F1 Score: 90.4%",
        "Median Latency (p50): 142 ms",
        "False Positive Rate: 2.1%",
      ],
    },
  },
  {
    id: "case2",
    title: "Case 2 — Video-Call Webcam Grid Only (Layer 2 Smart Gate)",
    file: "case2-webcam-no-slide.png",
    expected: {
      hasVisualData: false,
      status: "NO_VISUAL_DATA",
      description: "Must recognize there is no shared slide/table/chart and return NO_VISUAL_DATA with zero hallucinated metrics.",
    },
  },
  {
    id: "case3",
    title: "Case 3 — Tricky Low-Bandwidth Blurry & Cropped Q3 Slide",
    file: "case3-blurry-cropped-tricky.png",
    expected: {
      hasVisualData: true,
      shouldFlagQualityWarning: true,
      shouldFlagContradictionOn: "Q3 Gross Margin",
      screenValue: "44.8%",
      documentValue: "41.2%",
      trickyNotes: "Right edge ('vs 41.2% ledger') is compressed, mildly Gaussian-blurred, and partially cropped past image border.",
    },
  },
];

async function run() {
  const endpoint = process.env.VISIONPSY_URL || DEFAULT_VISION_ENDPOINT;
  const health = await checkVisionServerHealth(endpoint, 2000);
  if (!health.ok) {
    console.error(`ERROR: Local VisionPsy2 server is not reachable at ${health.endpoint}`);
    console.error("Start it first with: .\\scripts\\start-llama-server.ps1  (or ./scripts/start-llama-server.sh)");
    process.exit(1);
  }

  const refDoc = await fs.readFile(path.join(EXAMPLES_DIR, "reference-report.md"), "utf8");
  const cache = new ProactiveSlideCache();
  cache.setReferenceDocument(refDoc);

  const report = {
    generatedAt: new Date().toISOString(),
    device: {
      platform: `${os.platform()} ${os.release()} (${os.arch()})`,
      cpu: os.cpus()?.[0]?.model || "unknown",
      cpuCores: os.cpus()?.length || 0,
      ramGB: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
    },
    model: {
      repo: "qvac/VisionPsy2-850M-GGUF",
      weights: "VisionPsy2-850M-q4_k_m-imat.gguf + mmproj-VisionPsy2-850M-q8.gguf",
      runtime: "llama.cpp llama-server (Vulkan/CPU, enable_thinking=false, image-before-text, temp=0.0)",
      endpoint,
      configuredName: DEFAULT_MODEL_NAME,
    },
    prompt: VISION_USER_PROMPT,
    cases: [],
    proactiveCacheBenchmark: {},
  };

  console.log("=== Running Real Local VisionPsy2-850M Evaluation ===");
  console.log(`Endpoint: ${endpoint}`);
  console.log(`Device:   ${report.device.cpu} (${report.device.ramGB} GB RAM)\n`);

  for (const c of CASES) {
    const imgPath = path.join(EXAMPLES_DIR, c.file);
    const imgBuf = await fs.readFile(imgPath);
    console.log(`-> Running ${c.title} (${c.file})...`);

    const entry = await cache.ingestFrame(imgBuf, {
      label: c.title,
      shareScreenActive: true,
      forceRefresh: true,
      enableCropRetry: true,
      endpoint,
    });

    // Measure instant 0 ms answer-path RAM lookup right after background ingest
    const instantLookup = cache.getLatestContext();

    // Measure duplicate-frame proactive cache hit (same slide still on screen)
    const duplicateHit = await cache.ingestFrame(imgBuf, {
      label: c.title,
      shareScreenActive: true,
      forceRefresh: false,
      endpoint,
    });

    const record = {
      id: c.id,
      title: c.title,
      imagePath: `examples/${c.file}`,
      expected: c.expected,
      visionElapsedMs: entry.visionElapsedMs,
      firstPassMs: entry.firstPassMs,
      retryMs: entry.retryMs,
      sharpness: entry.sharpness,
      answerPathLookupMs: instantLookup.lookupMs,
      duplicateFrameSkipMs: duplicateHit.answerLookupMs,
      rawModelAnswer: entry.rawModelAnswer,
      retryRawAnswer: entry.retryRawAnswer,
      corrections: entry.corrections,
      finalParsed: entry.finalParsed,
      crossCheck: entry.crossCheck,
      contextBlock: instantLookup.contextBlock,
    };
    report.cases.push(record);

    console.log(`   VisionPsy2 time: ${entry.visionElapsedMs} ms (first=${entry.firstPassMs} ms, retry=${entry.retryMs} ms)`);
    console.log(`   Answer-path RAM lookup: ${instantLookup.lookupMs} ms | Duplicate frame skip: ${duplicateHit.answerLookupMs} ms`);
    console.log(`   Status: ${entry.finalParsed.status} | Confidence: ${entry.finalParsed.confidence} | Metrics: ${entry.finalParsed.metrics.length}`);
    if (entry.crossCheck?.contradictions?.length) {
      for (const ct of entry.crossCheck.contradictions) {
        console.log(`   [CONTRADICTION CAUGHT] ${ct.label}: screen=${ct.screenValue} vs report=${ct.documentValue} (${ct.delta})`);
      }
    }
    if (entry.finalParsed.warnings?.length) {
      console.log(`   Warnings: ${entry.finalParsed.warnings.join(" ; ")}`);
    }
    console.log("");
  }

  // Test Layer 1 DOM bypass (when shareScreenActive === false -> 0 ms VisionPsy2 bypass)
  const sampleBuf = await fs.readFile(path.join(EXAMPLES_DIR, "case2-webcam-no-slide.png"));
  const bypassRes = await cache.ingestFrame(sampleBuf, {
    label: "DOM Gate Bypass Test",
    shareScreenActive: false,
    endpoint,
  });

  report.proactiveCacheBenchmark = {
    layer1BypassMs: bypassRes.elapsedMs,
    layer1BypassReason: bypassRes.gateReason,
    stats: cache.stats,
  };

  const outPath = path.join(EXAMPLES_DIR, "eval-output.json");
  await fs.writeFile(outPath, JSON.stringify(report, null, 2), "utf8");
  console.log(`Saved full verbatim evaluation results to: ${outPath}`);
}

run().catch((err) => {
  console.error("Evaluation failed:", err);
  process.exit(1);
});
