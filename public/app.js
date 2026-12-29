/**
 * Bisik. Vision Agent Workbench UI Controller — 100% safe DOM APIs (zero raw innerHTML).
 * Clean tabbed inspector, compact deduped warnings, auto-reconnect health polling.
 */

const state = {
  token: "",
  examples: [],
  activeExampleId: null,
  lastUploadedDataUrl: null,
  lastUploadedLabel: null,
  busy: false,
};

const SCENARIO_META = {
  case1: { short: "Slide contradiction", tag: "01", icon: "table" },
  case2: { short: "Webcam grid only", tag: "02", icon: "users" },
  case3: { short: "Blurry & cropped", tag: "03", icon: "scan" },
};

const els = {
  serverPill: document.getElementById("server-pill"),
  serverPillText: document.getElementById("server-pill-text"),
  lookupPill: document.getElementById("lookup-pill"),
  exampleList: document.getElementById("example-list"),
  toggleShare: document.getElementById("toggle-share-active"),
  uploadBtn: document.getElementById("upload-btn"),
  fileInput: document.getElementById("file-input"),
  refDoc: document.getElementById("ref-doc"),
  saveDocBtn: document.getElementById("save-doc-btn"),
  docStatus: document.getElementById("doc-status"),
  activeTitle: document.getElementById("active-title"),
  activeSubtitle: document.getElementById("active-subtitle"),
  viewportCaption: document.getElementById("viewport-caption"),
  recheckCacheBtn: document.getElementById("recheck-cache-btn"),
  forceRefreshBtn: document.getElementById("force-refresh-btn"),
  previewImg: document.getElementById("preview-img"),
  previewEmpty: document.getElementById("preview-empty"),
  loadingOverlay: document.getElementById("loading-overlay"),
  loadingText: document.getElementById("loading-text"),
  tStatus: document.getElementById("t-status"),
  tVisionMs: document.getElementById("t-vision-ms"),
  tLookupMs: document.getElementById("t-lookup-ms"),
  tConfidence: document.getElementById("t-confidence"),
  tSource: document.getElementById("t-source"),
  alertsArea: document.getElementById("alerts-area"),
  metricsContainer: document.getElementById("metrics-container"),
  correctionsBox: document.getElementById("corrections-box"),
  contextOutput: document.getElementById("context-output"),
  rawOutput: document.getElementById("raw-output"),
  modelTag: document.getElementById("model-tag"),
  statsSummary: document.getElementById("stats-summary"),
  tabButtons: Array.from(document.querySelectorAll(".tab-btn")),
  panes: {
    verify: document.getElementById("pane-verify"),
    bridge: document.getElementById("pane-bridge"),
    raw: document.getElementById("pane-raw"),
  },
};

function clearNode(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function createLineIcon(kind) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "ico");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  const add = (tag, attrs) => {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.appendChild(el);
  };

  if (kind === "table") {
    add("rect", { x: "3", y: "4", width: "18", height: "16", rx: "2" });
    add("line", { x1: "3", y1: "10", x2: "21", y2: "10" });
    add("line", { x1: "9", y1: "10", x2: "9", y2: "20" });
  } else if (kind === "users") {
    add("rect", { x: "3", y: "4", width: "8", height: "7", rx: "1.5" });
    add("rect", { x: "13", y: "4", width: "8", height: "7", rx: "1.5" });
    add("rect", { x: "3", y: "13", width: "8", height: "7", rx: "1.5" });
    add("rect", { x: "13", y: "13", width: "8", height: "7", rx: "1.5" });
  } else {
    add("path", { d: "M4 8V5a1 1 0 0 1 1-1h3" });
    add("path", { d: "M20 8V5a1 1 0 0 0-1-1h-3" });
    add("path", { d: "M4 16v3a1 1 0 0 0 1 1h3" });
    add("path", { d: "M20 16v3a1 1 0 0 1-1 1h-3" });
    add("circle", { cx: "12", cy: "12", r: "3" });
  }
  return svg;
}

function selectTab(tabKey) {
  for (const btn of els.tabButtons) {
    const active = btn.dataset.tab === tabKey;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  }
  for (const [k, pane] of Object.entries(els.panes)) {
    const active = k === tabKey;
    pane.hidden = !active;
    pane.classList.toggle("active", active);
  }
}

for (const btn of els.tabButtons) {
  btn.addEventListener("click", () => selectTab(btn.dataset.tab));
}

function setBusy(isBusy, label = "Inspecting locally with VisionPsy2-850M") {
  state.busy = isBusy;
  els.loadingText.textContent = label;
  els.loadingOverlay.hidden = !isBusy;
  els.recheckCacheBtn.disabled = isBusy || (!state.activeExampleId && !state.lastUploadedDataUrl);
  els.forceRefreshBtn.disabled = isBusy || (!state.activeExampleId && !state.lastUploadedDataUrl);
}

function renderExamples() {
  clearNode(els.exampleList);
  for (const ex of state.examples) {
    const meta = SCENARIO_META[ex.id] || { short: ex.title, tag: "", icon: "table" };
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "nav-item" + (state.activeExampleId === ex.id ? " active" : "");
    btn.dataset.id = ex.id;

    btn.appendChild(createLineIcon(meta.icon));

    const label = document.createElement("span");
    label.className = "nav-item-text";
    label.textContent = meta.short;
    btn.appendChild(label);

    if (meta.tag) {
      const badge = document.createElement("span");
      badge.className = "nav-badge";
      badge.textContent = meta.tag;
      btn.appendChild(badge);
    }

    btn.addEventListener("click", () => runExample(ex.id, false));
    els.exampleList.appendChild(btn);
  }
}

function updateStats(stats) {
  if (!stats) return;
  els.statsSummary.textContent = `${stats.framesReceived} frames · ${stats.cacheHits} cached · ${stats.gateSkips} bypassed`;
}

function renderAlerts(result, latestContext) {
  clearNode(els.alertsArea);
  const cards = [];

  if (result?.source === "gate_bypass") {
    cards.push({
      kind: "ok",
      title: "Layer 1 gate · 0 ms bypass",
      body: result.gateReason || "No active share-screen detected. VisionPsy2 skipped at 0% compute.",
    });
  } else if (result?.source === "degraded_fallback") {
    cards.push({
      kind: "warn",
      title: "Self-healing degraded fallback",
      body: result.degradedReason || "Local VisionPsy2 is recovering; continuing on cached/audio path.",
    });
  } else if (result?.finalParsed?.status === "NO_VISUAL_DATA") {
    cards.push({
      kind: "ok",
      title: "Layer 2 gate · NO_VISUAL_DATA",
      body: "Only webcam tiles detected (no slide, chart, or table). Zero hallucinated metrics injected.",
    });
  }

  for (const c of latestContext?.contradictions || []) {
    cards.push({
      kind: "danger",
      title: `Contradiction · ${c.label} (${c.delta})`,
      body: `Screen shows ${c.screenValue} vs. verified report ${c.documentValue}. Cite your local report.`,
    });
  }

  // Collapse multiple quality warnings into ONE concise callout (zero noisy warning spam!)
  const warnings = latestContext?.warnings || result?.finalParsed?.warnings || [];
  if (warnings.length > 0) {
    const primary = warnings.find((w) => /Laplacian/i.test(w)) || warnings[0];
    cards.push({
      kind: "warn",
      title: "Frame quality warning · Confidence lowered",
      body: primary,
    });
  }

  if (cards.length === 0) {
    els.alertsArea.hidden = true;
    return;
  }

  for (const item of cards) {
    const div = document.createElement("div");
    div.className = "alert-card" + (item.kind === "warn" ? " warn" : item.kind === "ok" ? " ok" : "");
    const titleEl = document.createElement("span");
    titleEl.className = "alert-title";
    titleEl.textContent = item.title;
    const bodyEl = document.createElement("span");
    bodyEl.textContent = item.body;
    div.appendChild(titleEl);
    div.appendChild(bodyEl);
    els.alertsArea.appendChild(div);
  }
  els.alertsArea.hidden = false;
}

function renderMetrics(latestContext) {
  clearNode(els.metricsContainer);
  const metrics = latestContext?.metrics || [];
  if (metrics.length === 0) {
    const p = document.createElement("p");
    p.className = "empty-copy";
    p.textContent =
      latestContext?.status === "NO_VISUAL_DATA"
        ? "No slide metrics present (webcam-only frame cleanly filtered)."
        : "No numerical metrics extracted for this frame.";
    els.metricsContainer.appendChild(p);
  } else {
    const table = document.createElement("table");
    table.className = "metrics-table";

    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    for (const h of ["Metric", "Screen", "Report", "Check"]) {
      const th = document.createElement("th");
      th.textContent = h;
      hr.appendChild(th);
    }
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    const contradictions = latestContext?.contradictions || [];
    const matches = latestContext?.matches || [];

    for (const m of metrics) {
      const tr = document.createElement("tr");
      const diff = contradictions.find(
        (c) => c.screenLabel?.toLowerCase() === m.label.toLowerCase() || c.label.toLowerCase() === m.label.toLowerCase()
      );
      const match = matches.find(
        (x) =>
          x.screenValue === m.value &&
          (x.label.toLowerCase() === m.label.toLowerCase() ||
            x.label.toLowerCase().includes(m.label.toLowerCase().slice(0, 6)))
      );

      const tdLabel = document.createElement("td");
      tdLabel.textContent = m.label;

      const tdScreen = document.createElement("td");
      tdScreen.textContent = m.value;

      const tdDoc = document.createElement("td");
      tdDoc.textContent = diff ? diff.documentValue : match ? match.documentValue : "—";

      const tdStatus = document.createElement("td");
      if (diff) {
        tdStatus.className = "badge-diff";
        tdStatus.textContent = diff.delta;
      } else if (match) {
        tdStatus.className = "badge-match";
        tdStatus.textContent = "Verified";
      } else {
        tdStatus.textContent = "Screen only";
      }

      tr.appendChild(tdLabel);
      tr.appendChild(tdScreen);
      tr.appendChild(tdDoc);
      tr.appendChild(tdStatus);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    els.metricsContainer.appendChild(table);
  }

  const corrections = latestContext?.corrections || [];
  if (corrections.length > 0) {
    clearNode(els.correctionsBox);
    const strong = document.createElement("strong");
    strong.textContent = "Corrections & recovery: ";
    els.correctionsBox.appendChild(strong);
    els.correctionsBox.appendChild(document.createTextNode(corrections.join(" ")));
    els.correctionsBox.hidden = false;
  } else {
    els.correctionsBox.hidden = true;
  }
}

function renderResult(payload) {
  const { result, latestContext } = payload;
  const lookupMs = latestContext?.lookupMs ?? 0;

  els.lookupPill.textContent = `Lookup ${lookupMs} ms`;
  els.tLookupMs.textContent = `${lookupMs} ms`;

  if (result?.sharpness) {
    const s = result.sharpness;
    els.viewportCaption.textContent = `${s.width}×${s.height} · Laplacian std ${s.lapStd}${s.isBlurry ? " (blur detected)" : " (crisp)"} · 0 bytes uploaded`;
  }

  if (result?.source === "gate_bypass") {
    els.tStatus.textContent = "Bypassed";
    els.tVisionMs.textContent = "0 ms";
    els.tConfidence.textContent = "N/A";
    els.tSource.textContent = "Layer 1 gate";
    els.rawOutput.textContent = "VisionPsy2 skipped because share-screen is inactive (0% compute).";
  } else if (result?.source === "degraded_fallback") {
    els.tStatus.textContent = "Degraded";
    els.tVisionMs.textContent = `${result.visionElapsedMs ?? 0} ms`;
    els.tConfidence.textContent = "Low";
    els.tSource.textContent = "Auto-heal fallback";
    els.rawOutput.textContent = result.degradedReason || "Recovering local VisionPsy2.";
  } else {
    const fp = result?.finalParsed || {};
    els.tStatus.textContent = fp.status || "OK";
    els.tVisionMs.textContent = result?.cacheHit ? "0 ms (cached)" : `${result?.visionElapsedMs ?? 0} ms`;
    els.tConfidence.textContent = fp.confidence ? fp.confidence[0].toUpperCase() + fp.confidence.slice(1) : "—";
    els.tSource.textContent =
      result?.source === "coalesced_hit"
        ? "Single-flight"
        : result?.cacheHit
          ? "RAM cache"
          : "VisionPsy2 live";
    if (result?.modelUsed) els.modelTag.textContent = result.modelUsed;

    const rawPieces = [result?.rawModelAnswer || "(empty)"];
    if (result?.retryRawAnswer) {
      rawPieces.push("\n--- Crop-Zoom Retry Pass (VisionPsy2-850M) ---\n" + result.retryRawAnswer);
    }
    els.rawOutput.textContent = rawPieces.join("\n");
  }

  els.contextOutput.textContent = latestContext?.contextBlock || "(No visual context injected — clean audio + document path)";
  renderAlerts(result, latestContext);
  renderMetrics(latestContext);
  updateStats(latestContext?.stats);
}

async function runExample(exampleId, forceRefresh) {
  if (state.busy) return;
  const ex = state.examples.find((x) => x.id === exampleId);
  if (!ex) return;

  state.activeExampleId = exampleId;
  state.lastUploadedDataUrl = null;
  renderExamples();

  els.activeTitle.textContent = ex.title;
  els.activeSubtitle.textContent = ex.description;
  els.previewImg.src = `/examples/${ex.file}`;
  els.previewImg.hidden = false;
  els.previewEmpty.hidden = true;

  setBusy(true, forceRefresh ? "Re-running local VisionPsy2-850M" : "Inspecting frame locally with VisionPsy2-850M");
  try {
    const res = await fetch("/api/inspect-example", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Bisik-Token": state.token,
      },
      body: JSON.stringify({
        exampleId,
        shareScreenActive: els.toggleShare.checked,
        forceRefresh,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    renderResult(data);
  } catch (err) {
    els.rawOutput.textContent = `Error: ${err.message}`;
  } finally {
    setBusy(false);
  }
}

async function runUpload(dataUrl, label, forceRefresh) {
  if (state.busy) return;
  state.activeExampleId = null;
  state.lastUploadedDataUrl = dataUrl;
  state.lastUploadedLabel = label;
  renderExamples();

  els.activeTitle.textContent = label;
  els.activeSubtitle.textContent = "Custom local screenshot · stays on 127.0.0.1";
  els.previewImg.src = dataUrl;
  els.previewImg.hidden = false;
  els.previewEmpty.hidden = true;

  setBusy(true, "Inspecting uploaded screenshot locally");
  try {
    const res = await fetch("/api/inspect-upload", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Bisik-Token": state.token,
      },
      body: JSON.stringify({
        imageDataUrl: dataUrl,
        label,
        shareScreenActive: els.toggleShare.checked,
        forceRefresh,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    renderResult(data);
  } catch (err) {
    els.rawOutput.textContent = `Error: ${err.message}`;
  } finally {
    setBusy(false);
  }
}

function updateHealthPill(visionServer, circuit) {
  if (visionServer?.ok) {
    els.serverPill.className = "engine-status is-ok";
    els.serverPillText.textContent = `VisionPsy2 ready (${visionServer.latencyMs} ms)`;
  } else if (circuit?.state === "OPEN") {
    els.serverPill.className = "engine-status is-warn";
    els.serverPillText.textContent = "Self-healing · circuit open";
  } else {
    els.serverPill.className = "engine-status is-warn";
    els.serverPillText.textContent = "VisionPsy2 offline (polling)";
  }
}

async function pollHealth() {
  if (state.busy) return;
  try {
    const res = await fetch("/api/health");
    if (!res.ok) return;
    const data = await res.json();
    updateHealthPill(data.visionServer, data.circuit);
    if (data.stats) updateStats(data.stats);
  } catch {
    // Non-fatal during local restart
  }
}

async function bootstrap() {
  try {
    const res = await fetch("/api/bootstrap");
    const data = await res.json();
    state.token = data.token || "";
    state.examples = data.examples || [];
    els.refDoc.value = data.referenceDocument || "";
    renderExamples();
    updateHealthPill(data.visionServer, data.circuit);
    if (data.latestContext) {
      updateStats(data.latestContext.stats);
    }
    setInterval(pollHealth, 10000);
  } catch (err) {
    els.serverPill.className = "engine-status is-warn";
    els.serverPillText.textContent = `Error: ${err.message}`;
  }
}

els.uploadBtn.addEventListener("click", () => els.fileInput.click());
els.fileInput.addEventListener("change", () => {
  const file = els.fileInput.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    if (typeof reader.result === "string") runUpload(reader.result, file.name, false);
  };
  reader.readAsDataURL(file);
  els.fileInput.value = "";
});

els.recheckCacheBtn.addEventListener("click", () => {
  if (state.activeExampleId) runExample(state.activeExampleId, false);
  else if (state.lastUploadedDataUrl) runUpload(state.lastUploadedDataUrl, state.lastUploadedLabel, false);
});

els.forceRefreshBtn.addEventListener("click", () => {
  if (state.activeExampleId) runExample(state.activeExampleId, true);
  else if (state.lastUploadedDataUrl) runUpload(state.lastUploadedDataUrl, state.lastUploadedLabel, true);
});

els.saveDocBtn.addEventListener("click", async () => {
  els.docStatus.textContent = "Re-checking…";
  try {
    const res = await fetch("/api/document", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Bisik-Token": state.token,
      },
      body: JSON.stringify({ text: els.refDoc.value }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    els.docStatus.textContent = `Checked in ${data.latestContext?.lookupMs ?? 0} ms`;
    if (data.latestContext?.hasVisualContext) {
      renderMetrics(data.latestContext);
      els.contextOutput.textContent = data.latestContext.contextBlock;
    }
  } catch (err) {
    els.docStatus.textContent = `Failed: ${err.message}`;
  }
});

bootstrap();
