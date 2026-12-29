/**
 * Bisik Vision Agent Workbench UI — 100% safe DOM creation (zero raw innerHTML).
 */

const state = {
  token: "",
  examples: [],
  activeExampleId: null,
  lastUploadedDataUrl: null,
  lastUploadedLabel: null,
  busy: false,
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
};

function clearNode(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function setBusy(isBusy, label = "Running local VisionPsy2-850M on 127.0.0.1…") {
  state.busy = isBusy;
  els.loadingText.textContent = label;
  els.loadingOverlay.hidden = !isBusy;
  els.recheckCacheBtn.disabled = isBusy || (!state.activeExampleId && !state.lastUploadedDataUrl);
  els.forceRefreshBtn.disabled = isBusy || (!state.activeExampleId && !state.lastUploadedDataUrl);
}

function renderExamples() {
  clearNode(els.exampleList);
  for (const ex of state.examples) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "example-card" + (state.activeExampleId === ex.id ? " active" : "");
    btn.dataset.id = ex.id;

    const title = document.createElement("span");
    title.className = "example-card-title";
    title.textContent = ex.title;

    const desc = document.createElement("span");
    desc.className = "example-card-desc";
    desc.textContent = ex.description;

    btn.appendChild(title);
    btn.appendChild(desc);
    btn.addEventListener("click", () => runExample(ex.id, false));
    els.exampleList.appendChild(btn);
  }
}

function updateStats(stats) {
  if (!stats) return;
  els.statsSummary.textContent =
    `Frames ${stats.framesReceived} · VisionPsy2 ${stats.visionCalls} · Cache hits ${stats.cacheHits} · Gate skips ${stats.gateSkips}`;
}

function renderAlerts(result, latestContext) {
  clearNode(els.alertsArea);
  const cards = [];

  if (result?.source === "gate_bypass") {
    cards.push({
      kind: "ok",
      title: "Layer 1 Smart Vision Gate — 0 ms Bypass",
      body: result.gateReason || "No active share-screen detected. Skipped VisionPsy2 completely (0% compute).",
    });
  } else if (result?.source === "degraded_fallback") {
    cards.push({
      kind: "warn",
      title: "Self-Healing Degraded Fallback Active",
      body: result.degradedReason || "Local VisionPsy2 is recovering; continuing on cached/audio path without crashing.",
    });
  } else if (result?.finalParsed?.status === "NO_VISUAL_DATA") {
    cards.push({
      kind: "ok",
      title: "Layer 2 Relevance Gate — NO_VISUAL_DATA",
      body: "VisionPsy2 confirmed only webcam/participant tiles are visible (no slide, chart, or document). Zero hallucinated visual context injected.",
    });
  }

  const contradictions = latestContext?.contradictions || [];
  for (const c of contradictions) {
    cards.push({
      kind: "danger",
      title: `Contradiction Alert: ${c.label} (${c.delta})`,
      body: c.guidance,
    });
  }

  const warnings = latestContext?.warnings || result?.finalParsed?.warnings || [];
  for (const w of warnings) {
    cards.push({
      kind: "warn",
      title: "Frame Quality / Uncertainty Warning",
      body: w,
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
        ? "No slide metrics present (webcam-only meeting frame cleanly filtered)."
        : "No numerical metrics extracted for this frame.";
    els.metricsContainer.appendChild(p);
  } else {
    const table = document.createElement("table");
    table.className = "metrics-table";

    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    for (const h of ["Metric", "On screen", "Verified report", "Check"]) {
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
        (x) => x.screenValue === m.value && (x.label.toLowerCase() === m.label.toLowerCase() || x.label.toLowerCase().includes(m.label.toLowerCase().slice(0, 6)))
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
        tdStatus.textContent = `Mismatch (${diff.delta})`;
      } else if (match) {
        tdStatus.className = "badge-match";
        tdStatus.textContent = "Verified";
      } else {
        tdStatus.textContent = m.note || "Screen only";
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
    strong.textContent = "Crop-Zoom Verification Notes: ";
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

  els.lookupPill.textContent = `Answer lookup: ${lookupMs} ms`;
  els.tLookupMs.textContent = `${lookupMs} ms`;

  if (result?.source === "gate_bypass") {
    els.tStatus.textContent = "BYPASSED";
    els.tVisionMs.textContent = "0 ms (skipped)";
    els.tConfidence.textContent = "N/A";
    els.tSource.textContent = "Layer 1 Gate";
    els.rawOutput.textContent = "VisionPsy2 was skipped because share-screen is inactive (0% compute).";
  } else if (result?.source === "degraded_fallback") {
    els.tStatus.textContent = "DEGRADED";
    els.tVisionMs.textContent = `${result.visionElapsedMs ?? 0} ms (fallback)`;
    els.tConfidence.textContent = "LOW";
    els.tSource.textContent = "Self-Healing Fallback";
    els.rawOutput.textContent = result.degradedReason || "VisionPsy2 temporarily unavailable; self-healing watchdog recovering.";
  } else {
    const fp = result?.finalParsed || {};
    els.tStatus.textContent = fp.status || "OK";
    els.tVisionMs.textContent = result?.cacheHit
      ? `0 ms (cached; orig ${result.visionElapsedMs} ms)`
      : `${result?.visionElapsedMs ?? 0} ms`;
    els.tConfidence.textContent = (fp.confidence || "—").toUpperCase();
    els.tSource.textContent =
      result?.source === "coalesced_hit"
        ? "Single-Flight Coalesced"
        : result?.cacheHit
          ? "Proactive RAM Cache"
          : "VisionPsy2-850M Live";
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

  setBusy(true, forceRefresh ? "Re-running local VisionPsy2-850M…" : "Inspecting frame locally with VisionPsy2-850M…");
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
  els.activeSubtitle.textContent = "Custom local screenshot (never leaves 127.0.0.1).";
  els.previewImg.src = dataUrl;
  els.previewImg.hidden = false;
  els.previewEmpty.hidden = true;

  setBusy(true, "Inspecting uploaded screenshot locally with VisionPsy2-850M…");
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
    els.serverPill.className = "meta-status is-ok";
    els.serverPillText.textContent = `VisionPsy2-850M ready (${visionServer.latencyMs} ms)`;
  } else if (circuit?.state === "OPEN") {
    els.serverPill.className = "meta-status is-warn";
    els.serverPillText.textContent = "Self-healing: circuit open";
  } else {
    els.serverPill.className = "meta-status is-warn";
    els.serverPillText.textContent = "VisionPsy2 offline (auto-polling)";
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
    // Keep UI stable if local agent restarts momentarily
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
    els.serverPill.className = "meta-status is-warn";
    els.serverPillText.textContent = `Bootstrap error: ${err.message}`;
  }
}

els.uploadBtn.addEventListener("click", () => els.fileInput.click());
els.fileInput.addEventListener("change", () => {
  const file = els.fileInput.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    if (typeof reader.result === "string") {
      runUpload(reader.result, file.name, false);
    }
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
  els.docStatus.textContent = "Updating cross-check…";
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
    els.docStatus.textContent = `Reference updated (${data.documentLength} chars) — cross-check refreshed in ${data.latestContext?.lookupMs ?? 0} ms.`;
    if (data.latestContext?.hasVisualContext) {
      renderMetrics(data.latestContext);
      els.contextOutput.textContent = data.latestContext.contextBlock;
    }
  } catch (err) {
    els.docStatus.textContent = `Update failed: ${err.message}`;
  }
});

bootstrap();
