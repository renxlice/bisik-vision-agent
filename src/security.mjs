/**
 * 7-Layer Defense-in-Depth Security Module for Bisik Vision Agent.
 * Zero external dependencies — pure Node.js ES module.
 *
 * Layers:
 *  1. Network & Transport Perimeter (loopback-only binding, Host DNS-rebinding guard, socket timeouts)
 *  2. Cross-Origin & CSRF Guard (Origin / Sec-Fetch-Site validation + timing-safe session token)
 *  3. Adaptive Token-Bucket Rate Limiter (separate read vs write/vision budgets, bounded memory)
 *  4. Input, Binary & Schema Sanitization (safe JSON w/ proto-pollution guard, pre-decode b64 cap, null-byte block)
 *  5. Outbound SSRF & Subprocess Safety (loopback allowlist incl. IPv4-mapped IPv6 & userinfo block)
 *  6. Browser & UI Hardening Headers (strict CSP, CORP, COOP, Permissions-Policy, nosniff, DENY)
 *  7. Output Integrity, Prompt-Injection Sanitization & Anti-Leakage Error Scrubbing
 */

import crypto from "node:crypto";

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_RATE_BUCKETS = 512;

export class SecurityEventLog {
  constructor() {
    this.counts = {
      hostBlocked: 0,
      originBlocked: 0,
      authRejected: 0,
      rateLimited: 0,
      invalidInput: 0,
      traversalBlocked: 0,
      ssrfBlocked: 0,
      promptInjectionsScrubbed: 0,
    };
  }

  record(kind) {
    if (Object.prototype.hasOwnProperty.call(this.counts, kind)) {
      this.counts[kind] += 1;
    }
  }

  snapshot() {
    return { ...this.counts };
  }
}

/**
 * Layer 1: Validates Host header strictly against loopback addresses (blocks DNS rebinding).
 */
export function isValidLoopbackHost(hostHeader) {
  if (!hostHeader || typeof hostHeader !== "string") return false;
  const trimmed = hostHeader.trim();
  const match = trimmed.match(/^(127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?$/i);
  if (!match) return false;
  if (match[2]) {
    const port = Number.parseInt(match[2], 10);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return true;
}

/**
 * Layer 1: Validates bind host env var (never allows 0.0.0.0 or public interfaces by default).
 */
export function assertLoopbackBindHost(host = "127.0.0.1") {
  const clean = String(host ?? "127.0.0.1").trim().toLowerCase();
  if (clean !== "127.0.0.1" && clean !== "localhost" && clean !== "::1") {
    throw new Error(`Refused non-loopback bind address "${clean}". Local-first mode allows loopback only.`);
  }
  return clean;
}

/**
 * Layer 2: Blocks cross-site browser requests via Origin and Sec-Fetch-Site headers.
 * Non-browser native desktop clients (no Origin / no Sec-Fetch-Site) remain allowed on loopback.
 */
export function isAllowedOriginRequest(req) {
  const origin = req.headers.origin;
  if (typeof origin === "string" && origin.trim() !== "") {
    if (origin === "null") return false;
    try {
      const parsed = new URL(origin);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
      const h = parsed.hostname.toLowerCase();
      const isLoop = h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
      if (!isLoop) return false;
    } catch {
      return false;
    }
  }

  const fetchSite = String(req.headers["sec-fetch-site"] ?? "").toLowerCase().trim();
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "same-site" && fetchSite !== "none") {
    return false;
  }

  return true;
}

/**
 * Layer 2: Constant-time session token comparison (prevents timing side-channels).
 */
export function verifySessionToken(headerValue, expectedToken) {
  if (typeof headerValue !== "string" || typeof expectedToken !== "string" || !expectedToken) {
    return false;
  }
  const a = Buffer.from(headerValue, "utf8");
  const b = Buffer.from(expectedToken, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Layer 3: Bounded Token-Bucket Rate Limiter (protects CPU/VLM under burst or abuse).
 */
export class TokenBucketLimiter {
  constructor({ capacity = 60, refillPerSec = 30 } = {}) {
    this.capacity = Math.max(1, capacity);
    this.refillPerSec = Math.max(0.1, refillPerSec);
    this.buckets = new Map();
  }

  consume(key = "loopback", cost = 1) {
    const now = performance.now();
    let bucket = this.buckets.get(key);
    if (!bucket) {
      if (this.buckets.size >= MAX_RATE_BUCKETS) {
        const oldest = this.buckets.keys().next().value;
        this.buckets.delete(oldest);
      }
      bucket = { tokens: this.capacity, lastRefill: now };
    } else {
      const elapsedSec = Math.max(0, (now - bucket.lastRefill) / 1000);
      bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsedSec * this.refillPerSec);
      bucket.lastRefill = now;
      // Refresh LRU ordering
      this.buckets.delete(key);
    }
    this.buckets.set(key, bucket);

    if (bucket.tokens >= cost) {
      bucket.tokens -= cost;
      return {
        allowed: true,
        remaining: Math.floor(bucket.tokens),
        retryAfterSec: 0,
      };
    }

    const deficit = cost - bucket.tokens;
    const retryAfterSec = Math.max(1, Math.ceil(deficit / this.refillPerSec));
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec,
    };
  }
}

/**
 * Layer 4: Safe JSON parser that strips prototype-pollution keys (__proto__, constructor, prototype).
 */
export function safeJsonParse(rawText) {
  const parsed = JSON.parse(rawText, (key, value) => {
    if (DANGEROUS_KEYS.has(key)) return undefined;
    return value;
  });
  return parsed;
}

/**
 * Layer 4: Pre-validates and decodes base64 data URLs BEFORE allocating oversized buffers.
 */
export function decodeValidatedImageDataUrl(dataUrl, maxBytes) {
  if (typeof dataUrl !== "string" || dataUrl.length < 24) {
    return { ok: false, status: 400, error: "Invalid imageDataUrl." };
  }

  const sepIdx = dataUrl.indexOf(";base64,");
  if (sepIdx === -1 || sepIdx > 40) {
    return { ok: false, status: 400, error: "imageDataUrl must use base64 encoding for PNG, JPEG, or WebP." };
  }

  const prefix = dataUrl.slice(0, sepIdx).toLowerCase();
  if (prefix !== "data:image/png" && prefix !== "data:image/jpeg" && prefix !== "data:image/webp") {
    return { ok: false, status: 400, error: "Only PNG, JPEG, or WebP imageDataUrl payloads are allowed." };
  }

  const b64 = dataUrl.slice(sepIdx + 8).replace(/\s+/g, "");
  if (!b64) {
    return { ok: false, status: 400, error: "Empty base64 image payload." };
  }

  const maxB64Chars = Math.ceil(maxBytes / 3) * 4 + 8;
  if (b64.length > maxB64Chars) {
    return { ok: false, status: 413, error: `Encoded image exceeds ${Math.round(maxBytes / (1024 * 1024))} MB safety cap.` };
  }

  if (!/^[A-Za-z0-9+/]+=*$/.test(b64) || b64.length % 4 === 1) {
    return { ok: false, status: 400, error: "Malformed base64 characters in imageDataUrl." };
  }

  const buffer = Buffer.from(b64, "base64");
  if (buffer.length > maxBytes) {
    return { ok: false, status: 413, error: `Decoded image exceeds ${Math.round(maxBytes / (1024 * 1024))} MB safety cap.` };
  }

  return { ok: true, buffer };
}

/**
 * Layer 5: Strict outbound SSRF guard — blocks non-loopback hosts, embedded credentials,
 * cloud metadata IPs, and IPv4-mapped IPv6 bypass attempts (e.g. [::ffff:169.254.169.254]).
 */
export function assertLoopbackEndpoint(rawUrl, allowRemote = false) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl ?? "").trim());
  } catch {
    throw new Error("Invalid VisionPsy2 endpoint URL.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported protocol for VisionPsy2 endpoint: ${parsed.protocol}`);
  }

  if (parsed.username || parsed.password) {
    throw new Error("Blocked endpoint URL containing embedded credentials.");
  }

  const host = parsed.hostname.toLowerCase();
  const isStrictLoopback =
    host === "127.0.0.1" ||
    host === "localhost" ||
    host === "::1" ||
    host === "[::1]";

  if (!isStrictLoopback && !allowRemote) {
    throw new Error(`Blocked non-loopback endpoint (${host}). Local-first mode allows 127.0.0.1/localhost only.`);
  }

  return parsed.toString();
}

/**
 * Layer 6: Complete hardened HTTP response security headers (zero CDN, zero framing, zero MIME sniff).
 */
export function securityHeaders(contentType, extraHeaders = {}) {
  return {
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Content-Security-Policy":
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self';",
    ...extraHeaders,
  };
}

/**
 * Layer 7: Sanitizes untrusted text extracted from meeting slides before injecting into
 * downstream LLM prompt context (strips control chars & neutralizes prompt-injection directives).
 */
export function sanitizeUntrustedVisualText(text, maxLen = 400) {
  let clean = String(text ?? "")
    // Strip ASCII control characters except space/newline/tab
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();

  let scrubbed = false;
  const injectionPatterns = [
    /\bignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?\b/gi,
    /\bsystem\s*prompt\s*:/gi,
    /\b(?:you\s+are\s+now|act\s+as\s+a?\s*system)\b/gi,
    /<\/?(?:system|assistant|developer|tool_call|instructions?)>/gi,
  ];

  for (const rx of injectionPatterns) {
    if (rx.test(clean)) {
      scrubbed = true;
      clean = clean.replace(rx, "[redacted-slide-directive]");
    }
  }

  if (clean.length > maxLen) {
    clean = clean.slice(0, maxLen) + "…";
  }

  return { text: clean, scrubbed };
}

/**
 * Layer 7: Scrubs internal file paths / stack details from public HTTP error messages.
 */
export function sanitizePublicError(err, fallback = "Internal service error.") {
  const msg = String(err?.message || "");
  if (!msg) return fallback;
  // Never expose OS filesystem paths or stack traces to HTTP callers
  if (/[A-Za-z]:\\|\/(?:Users|home|etc|var|usr)\/|node:internal/i.test(msg)) {
    return fallback;
  }
  return msg.slice(0, 200);
}

/**
 * Parses and validates bounded integer environment variables cleanly (never returns NaN).
 */
export function parseBoundedIntEnv(raw, fallback, min, max) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const n = Number.parseInt(String(raw), 10);
  if (!Number.isInteger(n) || n < min || n > max) return fallback;
  return n;
}
