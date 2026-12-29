/**
 * Hardened Local Companion Bridge Server & Interactive Workbench UI.
 *
 * Security invariants:
 *  - Binds strictly to 127.0.0.1 (never 0.0.0.0).
 *  - Rejects non-loopback Host headers (blocks DNS rebinding attacks).
 *  - Strict Content-Security-Policy & security headers on all responses.
 *  - Session token required on bridge/write endpoints (prevents cross-site request forgery).
 *  - Magic-byte validation + 8 MB cap on uploaded screenshots.
 *  - Zero cloud calls, zero external CDN dependencies.
 */

import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_IMAGE_BYTES } from "./frame-gate.mjs";
import { ProactiveSlideCache } from "./proactive-cache.mjs";
import {
  checkVisionServerHealth,
  DEFAULT_MODEL_NAME,
  DEFAULT_VISION_ENDPOINT,
} from "./visionpsy-client.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(ROOT_DIR, "public");
const EXAMPLES_DIR = path.join(ROOT_DIR, "examples");

const ALLOWED_EXAMPLES = Object.freeze({
  case1: {
    id: "case1",
    file: "case1-clean-slide-table.png",
    title: "Case 1 — Clean Meeting Slide (Contradiction Check)",
    description: "Live meeting share-screen showing Slide 14 where Validation Accuracy (94.2%) disagrees with the verified report (91.8%).",
    shareScreenActive: true,
    expected: "Extract all 4 metrics accurately and flag Validation Accuracy (94.2% screen vs 91.8% report).",
  },
  case2: {
    id: "case2",
    file: "case2-webcam-no-slide.png",
    title: "Case 2 — Webcam Grid Only (Smart Vision Gate)",
    description: "Video-call participant grid with NO shared slide. Tests Layer 2 NO_VISUAL_DATA gate so faces never pollute meeting answers.",
    shareScreenActive: true, // Intentionally sent to VisionPsy2 to test Layer 2 visual filter!
    expected: "Return NO_VISUAL_DATA with zero hallucinated slide metrics.",
  },
  case3: {
    id: "case3",
    file: "case3-blurry-cropped-tricky.png",
    title: "Case 3 — Tricky Low-Bandwidth Blurry & Cropped Slide",
    description: "Heavily compressed, mildly blurred, right-edge cropped Q3 KPI slide. Tests crop-zoom verification, honest uncertainty flags, and Q3 Gross Margin (44.8% vs 41.2%) check.",
    shareScreenActive: true,
    expected: "Flag blur/cropped edge, extract Q3 Gross Margin (44.8% vs 41.2% ledger), and avoid guessing cut-off notes.",
  },
});

const MIME_MAP = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

export function isValidLoopbackHost(hostHeader) {
  if (!hostHeader || typeof hostHeader !== "string") return false;
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i.test(hostHeader.trim());
}

export function securityHeaders(contentType) {
  return {
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "Content-Security-Policy":
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self';",
  };
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, securityHeaders("application/json; charset=utf-8"));
  res.end(body);
}

async function readJsonBody(req, maxBytes = MAX_IMAGE_BYTES + 2 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error("Request body exceeds maximum allowed size.");
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) return {};
  return JSON.parse(raw);
}

export async function createAgentServer({
  port = Number(process.env.BISIK_VISION_PORT || 47291),
  visionEndpoint = DEFAULT_VISION_ENDPOINT,
  cache = new ProactiveSlideCache(),
  sessionToken = crypto.randomBytes(24).toString("hex"),
} = {}) {
  // Preload fictional verified reference report on startup
  try {
    const defaultDoc = await fs.readFile(path.join(EXAMPLES_DIR, "reference-report.md"), "utf8");
    cache.setReferenceDocument(defaultDoc);
  } catch {
    // Optional if file removed
  }

  const server = http.createServer(async (req, res) => {
    try {
      // DNS rebinding protection: strictly validate Host header
      if (!isValidLoopbackHost(req.headers.host)) {
        return sendJson(res, 403, { error: "Forbidden host header (loopback only)." });
      }

      const urlObj = new URL(req.url || "/", `http://${req.headers.host}`);
      const pathname = decodeURIComponent(urlObj.pathname);

      // Token verification helper for POST / state-changing requests
      const hasValidToken = () => {
        const hdr = req.headers["x-bisik-token"];
        if (typeof hdr !== "string" || hdr.length !== sessionToken.length) return false;
        return crypto.timingSafeEqual(Buffer.from(hdr), Buffer.from(sessionToken));
      };

      // ---- API ROUTES ----
      if (pathname === "/api/bootstrap" && req.method === "GET") {
        const health = await checkVisionServerHealth(visionEndpoint);
        return sendJson(res, 200, {
          ok: true,
          token: sessionToken,
          visionEndpoint,
          modelName: DEFAULT_MODEL_NAME,
          visionServer: health,
          examples: Object.values(ALLOWED_EXAMPLES),
          referenceDocument: cache.referenceDocument,
          latestContext: cache.getLatestContext(),
        });
      }

      if (pathname === "/api/health" && req.method === "GET") {
        const health = await checkVisionServerHealth(visionEndpoint);
        return sendJson(res, 200, {
          agent: "ok",
          visionServer: health,
          stats: cache.stats,
        });
      }

      // Ultra-fast answer-path bridge endpoint for Bisik. Desktop (< 2 ms lookup!)
      if (pathname === "/api/context" && req.method === "GET") {
        return sendJson(res, 200, cache.getLatestContext());
      }

      if (pathname === "/api/document" && req.method === "POST") {
        if (!hasValidToken()) return sendJson(res, 401, { error: "Missing or invalid session token." });
        const body = await readJsonBody(req, 512 * 1024);
        const text = String(body.text ?? "");
        if (text.length > 250000) {
          return sendJson(res, 413, { error: "Reference document exceeds 250 KB limit." });
        }
        const status = cache.setReferenceDocument(text);
        return sendJson(res, 200, { ...status, latestContext: cache.getLatestContext() });
      }

      if (pathname === "/api/inspect-example" && req.method === "POST") {
        if (!hasValidToken()) return sendJson(res, 401, { error: "Missing or invalid session token." });
        const body = await readJsonBody(req, 64 * 1024);
        const ex = ALLOWED_EXAMPLES[String(body.exampleId || "")];
        if (!ex) return sendJson(res, 400, { error: "Unknown exampleId." });

        const imgBuf = await fs.readFile(path.join(EXAMPLES_DIR, ex.file));
        const result = await cache.ingestFrame(imgBuf, {
          label: ex.title,
          shareScreenActive: body.shareScreenActive !== undefined ? Boolean(body.shareScreenActive) : ex.shareScreenActive,
          forceRefresh: Boolean(body.forceRefresh),
          enableCropRetry: body.enableCropRetry !== false,
          endpoint: visionEndpoint,
        });
        return sendJson(res, 200, {
          example: ex,
          result,
          latestContext: cache.getLatestContext(),
        });
      }

      if (pathname === "/api/inspect-upload" && req.method === "POST") {
        if (!hasValidToken()) return sendJson(res, 401, { error: "Missing or invalid session token." });
        const body = await readJsonBody(req);
        const dataUrl = String(body.imageDataUrl || "");
        const b64Match = dataUrl.match(/^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
        if (!b64Match) {
          return sendJson(res, 400, { error: "Invalid imageDataUrl (PNG, JPEG, or WebP base64 required)." });
        }
        const imgBuf = Buffer.from(b64Match[1], "base64");
        const result = await cache.ingestFrame(imgBuf, {
          label: String(body.label || "Uploaded Screenshot").slice(0, 120),
          shareScreenActive: body.shareScreenActive !== false,
          forceRefresh: Boolean(body.forceRefresh),
          enableCropRetry: body.enableCropRetry !== false,
          endpoint: visionEndpoint,
        });
        return sendJson(res, 200, {
          result,
          latestContext: cache.getLatestContext(),
        });
      }

      // ---- STATIC ASSETS (strict path containment) ----
      if (req.method === "GET") {
        let baseDir = PUBLIC_DIR;
        let relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");

        if (relPath.startsWith("examples/")) {
          baseDir = EXAMPLES_DIR;
          relPath = relPath.slice("examples/".length);
        }

        const resolved = path.resolve(baseDir, relPath);
        if (!resolved.startsWith(baseDir + path.sep) && resolved !== baseDir) {
          return sendJson(res, 403, { error: "Path traversal blocked." });
        }

        try {
          const stat = await fs.stat(resolved);
          if (!stat.isFile()) return sendJson(res, 404, { error: "Not found." });
          const ext = path.extname(resolved).toLowerCase();
          const mime = MIME_MAP[ext] || "application/octet-stream";
          const content = await fs.readFile(resolved);
          res.writeHead(200, securityHeaders(mime));
          res.end(content);
          return;
        } catch {
          return sendJson(res, 404, { error: "Not found." });
        }
      }

      return sendJson(res, 405, { error: "Method not allowed." });
    } catch (err) {
      return sendJson(res, 500, { error: String(err?.message || err) });
    }
  });

  return {
    server,
    cache,
    sessionToken,
    listen: () =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          const addr = server.address();
          resolve({ host: "127.0.0.1", port: typeof addr === "object" && addr ? addr.port : port });
        });
      }),
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}

// Direct CLI invocation
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = await createAgentServer();
  const { host, port } = await app.listen();
  console.log(`Bisik Vision Agent running locally at http://${host}:${port}`);
  console.log(`Local VisionPsy2 endpoint: ${DEFAULT_VISION_ENDPOINT}`);
  console.log(`Local Desktop Bridge endpoint: http://${host}:${port}/api/context`);
}
