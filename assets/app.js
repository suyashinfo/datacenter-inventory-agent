"use strict";
/* Data Centre Inventory Agent - static web UI.
   Default engine: self-hosted YOLO11n ONNX model running in this browser
   (assets/selfhosted.js), no API key and no server. Optional engine:
   Roboflow workflow, where the visitor's API key lives only in this
   browser's localStorage and is sent only to Roboflow. */

const CFG = window.DCIA_CONFIG || {};
const LS = {
  engine: "dcia_engine",
  key: "dcia_roboflow_api_key",
  workspace: "dcia_workspace",
  workflow: "dcia_workflow_id",
  inventory: "dcia_inventory",
};

const state = {
  engine: "selfhosted",
  captures: [],   // {id, name, dataUrl, width, height, tags, status, detections, annotatedUrl}
  inventory: [],  // accumulated asset rows
  taxonomy: null, // {byKey: Map}
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[c]));

/* ---------------- taxonomy ---------------- */
// Fallback if taxonomy.json cannot be fetched (e.g. opened via file://).
const FALLBACK_TAXONOMY = {
  "Server": "active", "Network switch": "active", "Router": "active",
  "Firewall": "active", "Optical transport shelf": "active",
  "Patch panel": "active", "Storage array": "active", "KVM console": "active",
  "PDU": "active", "UPS": "active", "Rectifier": "active",
  "Battery string": "active", "Rack cabinet": "passive",
  "Blanking panel": "passive", "Cable manager": "passive",
  "Cable tray": "passive", "HVAC unit": "passive",
  "Power distribution panel": "passive", "Empty rack space": "passive",
  "Blanking/empty U space": "passive",
};
const RACK_MOUNTED = new Set([
  "Server", "Network switch", "Router", "Firewall", "Optical transport shelf",
  "Patch panel", "Storage array", "KVM console", "PDU", "Rectifier",
  "Blanking panel", "Cable manager", "Empty rack space",
  "Blanking/empty U space",
]);

async function loadTaxonomy() {
  const byKey = new Map();
  try {
    const res = await fetch("taxonomy.json");
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    for (const entry of data.classes) {
      byKey.set(entry.name.toLowerCase(), entry);
      for (const alias of entry.aliases || []) byKey.set(alias.toLowerCase(), entry);
    }
  } catch (_) {
    for (const [name, category] of Object.entries(FALLBACK_TAXONOMY)) {
      byKey.set(name.toLowerCase(), {
        name, category, rack_mounted: RACK_MOUNTED.has(name),
      });
    }
  }
  state.taxonomy = byKey;
}

function lookupClass(raw) {
  const entry = state.taxonomy?.get(String(raw || "").trim().toLowerCase());
  return entry || { name: String(raw || "Unknown"), category: "unknown", rack_mounted: false };
}

/* ---------------- settings ---------------- */
function loadSettings() {
  $("api-key").value = localStorage.getItem(LS.key) || "";
  $("workspace").value = localStorage.getItem(LS.workspace) || CFG.workspace || "";
  $("workflow-id").value = localStorage.getItem(LS.workflow) || CFG.workflowId || "";
  $("rack-total-u").value = CFG.rackTotalU || 42;
  $("review-threshold").value = CFG.reviewThreshold ?? 0.5;
  $("frame-interval").value = CFG.videoFrameIntervalSeconds || 2;
  setEngine(localStorage.getItem(LS.engine) || CFG.engine || "selfhosted", false);
}

function saveSettings() {
  localStorage.setItem(LS.key, $("api-key").value.trim());
  localStorage.setItem(LS.workspace, $("workspace").value.trim());
  localStorage.setItem(LS.workflow, $("workflow-id").value.trim());
  setStatus("settings-status", "Saved in this browser.", "ok");
}

function setStatus(id, message, kind = "") {
  const el = $(id);
  el.textContent = message;
  el.className = "status " + kind;
}

/* ---------------- detection engine ---------------- */
function setEngine(engine, persist = true) {
  state.engine = engine === "roboflow" ? "roboflow" : "selfhosted";
  if (persist) {
    localStorage.setItem(LS.engine, state.engine);
    /* CSP is fixed at page load (see index.html). The Roboflow engine and
       phone/CCTV signalling need external connections; self-hosted mode
       forbids them. Switching therefore reloads with the matching CSP. */
    const wantExternal = state.engine === "roboflow" ? "1" : "0";
    if (localStorage.getItem("dcia_external_features") !== wantExternal) {
      localStorage.setItem("dcia_external_features", wantExternal);
      location.reload();
      return;
    }
  }
  document.querySelectorAll("[data-engine]").forEach((btn) =>
    btn.classList.toggle("active", btn.dataset.engine === state.engine));
  $("engine-selfhosted").classList.toggle("hidden", state.engine !== "selfhosted");
  $("engine-roboflow").classList.toggle("hidden", state.engine !== "roboflow");
  if (state.engine === "selfhosted") {
    $("connect-hint").textContent =
      "Self-hosted model: detection runs entirely in this browser. No API key, no server, photos never leave your device.";
    $("engine-name").textContent = "Self-hosted model";
    $("engine-meta").textContent = "7 classes \u00b7 runs in your browser \u00b7 no API key";
    $("engine-badge").textContent = "Self-hosted model";
    $("sidebar-note").innerHTML = "Self-hosted detection.<br>Photos never leave this browser.";
  } else {
    $("connect-hint").textContent =
      "Your API key is stored only in this browser and sent only to Roboflow. It is never uploaded anywhere else.";
    $("engine-name").textContent = "Data Center Inventory Pro";
    $("engine-meta").textContent = "17 classes \u00b7 OCR labels \u00b7 confidence filtered";
    $("engine-badge").textContent = "Roboflow Workflow";
    $("sidebar-note").innerHTML = "Powered by Roboflow Workflows.<br>Your key never leaves this browser.";
  }
}

async function loadSelfHostedModel() {
  const btn = $("load-model");
  const barWrap = $("model-progress");
  const bar = $("model-progress-bar");
  btn.disabled = true;
  barWrap.classList.remove("hidden");
  try {
    await SelfHosted.ensureLoaded((frac, label) => {
      bar.style.width = Math.round(frac * 100) + "%";
      setStatus("model-status", label, frac >= 1 ? "ok" : "");
    });
  } catch (err) {
    setStatus("model-status", "Model failed to load: " + (err.message || err), "error");
    btn.disabled = false;
  }
}

/* ---------------- geometry (mirrors the Python package) ---------------- */
function bounds(d) {
  return [d.x - d.width / 2, d.y - d.height / 2, d.x + d.width / 2, d.y + d.height / 2];
}
function iou(a, b) {
  const [al, at, ar, ab] = bounds(a);
  const [bl, bt, br, bb] = bounds(b);
  const iw = Math.max(0, Math.min(ar, br) - Math.max(al, bl));
  const ih = Math.max(0, Math.min(ab, bb) - Math.max(at, bt));
  const inter = iw * ih;
  if (!inter) return 0;
  const union = (ar - al) * (ab - at) + (br - bl) * (bb - bt) - inter;
  return union > 0 ? inter / union : 0;
}
function dedupe(detections, threshold = 0.5) {
  const ordered = [...detections].sort(
    (a, b) => (b.confidence || 0) - (a.confidence || 0));
  const kept = [];
  for (const det of ordered) {
    if (!kept.some((k) => k.class === det.class && iou(k, det) >= threshold)) {
      kept.push(det);
    }
  }
  return kept;
}
function estimateU(det, imageHeight, rackBox, totalU) {
  let rackTop = 0, rackBottom = imageHeight;
  if (rackBox) [, rackTop, , rackBottom] = bounds(rackBox);
  const rackHeight = Math.max(1, rackBottom - rackTop);
  const [, top, , bottom] = bounds(det);
  const uHeight = Math.max(1, Math.round((bottom - top) / rackHeight * totalU));
  const uPos = Math.min(totalU, Math.max(1,
    Math.round((rackBottom - bottom) / rackHeight * totalU) + 1));
  return { uPos, uHeight };
}

/* ---------------- captures ---------------- */
function currentTags() {
  return {
    site: $("tag-site").value.trim(),
    room: $("tag-room").value.trim(),
    row: $("tag-row").value.trim(),
    rack: $("tag-rack").value.trim(),
    view: $("tag-view").value,
  };
}

let captureSeq = 0;
function addCapture(name, dataUrl, width, height) {
  state.captures.push({
    id: ++captureSeq, name, dataUrl, width, height,
    tags: currentTags(), status: "queued", detections: [], annotatedUrl: null,
  });
  renderCaptures();
  const runBtn = document.getElementById("run-all");
  if (runBtn) runBtn.disabled = state.captures.length === 0;
}

function readImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => resolve({
        dataUrl: reader.result, width: img.naturalWidth, height: img.naturalHeight,
      });
      img.onerror = reject;
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function extractVideoFrames(file) {
  const interval = Math.max(0.5, parseFloat($("frame-interval").value) || 2);
  const maxFrames = CFG.videoMaxFrames || 30;
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.src = url;
  await new Promise((resolve, reject) => {
    video.onloadedmetadata = resolve;
    video.onerror = () => reject(new Error("Could not read video " + file.name));
  });
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext("2d");
  const frames = [];
  for (let t = 0; t < video.duration && frames.length < maxFrames; t += interval) {
    await new Promise((resolve) => {
      video.onseeked = resolve;
      video.currentTime = Math.min(t, Math.max(0, video.duration - 0.05));
    });
    ctx.drawImage(video, 0, 0);
    frames.push({
      name: `${file.name.replace(/\.[^.]+$/, "")}_frame_${String(frames.length).padStart(3, "0")}.jpg`,
      dataUrl: canvas.toDataURL("image/jpeg", 0.9),
      width: canvas.width, height: canvas.height,
    });
  }
  URL.revokeObjectURL(url);
  return frames;
}

async function handleFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  setStatus("run-status", `Loading ${files.length} file(s)...`);
  for (const file of files) {
    try {
      if (file.type.startsWith("video/")) {
        for (const frame of await extractVideoFrames(file)) {
          addCapture(frame.name, frame.dataUrl, frame.width, frame.height);
        }
      } else if (file.type.startsWith("image/")) {
        const img = await readImageFile(file);
        addCapture(file.name, img.dataUrl, img.width, img.height);
      }
    } catch (err) {
      setStatus("run-status", String(err.message || err), "error");
    }
  }
  setStatus("run-status", `${state.captures.length} capture(s) queued.`, "ok");
  $("run-all").disabled = state.captures.length === 0;
}

function renderCaptures() {
  const list = $("capture-list");
  list.innerHTML = state.captures.map((cap) => {
    const boxes = (!cap.annotatedUrl && cap.detections.length)
      ? cap.detections.map((d) => {
          const [l, t, r, b] = bounds(d);
          const style = `left:${l / cap.width * 100}%;top:${t / cap.height * 100}%;` +
            `width:${(r - l) / cap.width * 100}%;height:${(b - t) / cap.height * 100}%`;
          return `<div class="box" style="${style}"><span>${esc(d.class)}</span></div>`;
        }).join("")
      : "";
    const stateText = {
      queued: "Queued", running: "Running detection...",
      done: `Done: ${cap.detections.length} item(s)`,
      error: "Error: " + (cap.error || "request failed"),
    }[cap.status];
    return `<div class="capture">
      <div class="thumb-wrap">
        <img class="thumb" src="${cap.annotatedUrl || cap.dataUrl}" alt="${esc(cap.name)}">
        ${boxes}
      </div>
      <div class="meta">
        <div><strong>${esc(cap.name)}</strong></div>
        <div class="tags">${esc([cap.tags.site, cap.tags.room, cap.tags.row,
          cap.tags.rack, cap.tags.view].filter(Boolean).join(" / ") || "untagged")}</div>
        <div class="state ${cap.status}">${esc(stateText)}</div>
        ${cap.labelsText ? `<div class="tags">OCR: ${esc(cap.labelsText.slice(0, 120))}</div>` : ""}
      </div>
    </div>`;
  }).join("");
  $("run-all").disabled = state.captures.length === 0;
}

/* ---------------- workflow run ---------------- */
function normaliseOutputs(payload) {
  if (payload && Array.isArray(payload.outputs) && payload.outputs.length) {
    return payload.outputs[0];
  }
  if (payload && payload.outputs && typeof payload.outputs === "object") {
    return payload.outputs;
  }
  return payload || {};
}

async function runWorkflow(capture) {
  const apiKey = $("api-key").value.trim();
  const workspace = $("workspace").value.trim() || CFG.workspace;
  const workflowId = $("workflow-id").value.trim() || CFG.workflowId;
  if (!apiKey) throw new Error("Enter your Roboflow API key first (step 1).");
  const endpoint = `${CFG.apiBase || "https://serverless.roboflow.com"}` +
    `/${workspace}/workflows/${workflowId}`;
  const base64 = capture.dataUrl.split(",")[1];
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ inputs: { image: { type: "base64", value: base64 } } }),
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    throw new Error(`Roboflow HTTP ${res.status}: ${detail}`);
  }
  const outputs = normaliseOutputs(await res.json());
  if (outputs.detection_error) {
    throw new Error("Workflow detection_error: " + outputs.detection_error);
  }
  return outputs;
}

function addDetectionsToInventory(capture, detections) {
  const totalU = parseInt($("rack-total-u").value, 10) || 42;
  const threshold = parseFloat($("review-threshold").value);
  const reviewThreshold = Number.isNaN(threshold) ? 0.5 : threshold;
  const rackBox = detections.find(
    (d) => lookupClass(d.class).name === "Rack cabinet") || null;

  for (const det of detections) {
    const entry = lookupClass(det.class);
    let uPos = null, uHeight = null;
    if (entry.rack_mounted && capture.height) {
      ({ uPos, uHeight } = estimateU(det, capture.height, rackBox, totalU));
    }
    const row = {
      site: capture.tags.site, room: capture.tags.room, row: capture.tags.row,
      rack: capture.tags.rack, view: capture.tags.view,
      class: entry.name, category: entry.category,
      confidence: det.confidence ?? null,
      u_position: uPos, u_height: uHeight,
      serial_text: det.serial || det.label_text || det.ocr_text || det.text || "",
      bbox_x: det.x, bbox_y: det.y, bbox_width: det.width, bbox_height: det.height,
      source_image: capture.name,
      review_status: (det.confidence == null || det.confidence < reviewThreshold)
        ? "needs_review" : "pending",
      captured_at: new Date().toISOString(),
    };
    // Cross-capture de-duplication: same rack/view/class/U slot already
    // inventoried -> keep only the higher-confidence record.
    const dupeIdx = state.inventory.findIndex((r) =>
      r.rack && r.rack === row.rack && r.view === row.view &&
      r.class === row.class && r.u_position !== null &&
      r.u_position === row.u_position);
    if (dupeIdx >= 0) {
      if ((row.confidence || 0) > (state.inventory[dupeIdx].confidence || 0)) {
        state.inventory[dupeIdx] = row;
      }
      continue;
    }
    state.inventory.push(row);
  }
  persistInventory();
  renderInventory();
}

async function runSelfHosted(capture) {
  const detections = await SelfHosted.detect(capture.dataUrl, (frac, label) => {
    setStatus("model-status", label, frac >= 1 ? "ok" : "");
    const bar = $("model-progress-bar");
    if (bar) { $("model-progress").classList.remove("hidden"); bar.style.width = Math.round(frac * 100) + "%"; }
  });
  const ocrText = await SelfHosted.ocr(capture.dataUrl);
  // Only surface OCR that looks like real label text, not noise.
  const alnum = (ocrText.match(/[A-Za-z0-9]/g) || []).length;
  capture.labelsText = (ocrText.length >= 4 && alnum / ocrText.length > 0.55)
    ? ocrText.replace(/\s+/g, " ") : "";
  return { inventory_items: detections, labels_text: capture.labelsText };
}

async function runAll() {
  saveSettings();
  if (state.engine === "roboflow" && !$("api-key").value.trim()) {
    setStatus("run-status", "Connect first: paste your Roboflow API key in step 1, save settings, then run.", "error");
    document.getElementById("settings-card").scrollIntoView({ behavior: "smooth" });
    return;
  }
  $("run-all").disabled = true;
  let done = 0, failed = 0;
  for (const capture of state.captures) {
    if (capture.status === "done") { done++; continue; }
    capture.status = "running";
    renderCaptures();
    try {
      const outputs = state.engine === "selfhosted"
        ? await runSelfHosted(capture)
        : await runWorkflow(capture);
      const items = outputs.inventory_items || [];
      const rawDetections = Array.isArray(items) ? items : (items.predictions || []);
      const detections = dedupe(rawDetections);
      capture.detections = detections;
      const out = outputs.output_image;
      const outValue = typeof out === "string" ? out : out?.value;
      if (outValue) {
        capture.annotatedUrl = outValue.startsWith("data:")
          ? outValue : "data:image/jpeg;base64," + outValue;
      }
      capture.status = "done";
      addDetectionsToInventory(capture, detections);
      done++;
    } catch (err) {
      capture.status = "error";
      capture.error = String(err.message || err);
      failed++;
    }
    renderCaptures();
  }
  $("run-all").disabled = false;
  setStatus("run-status",
    `Finished: ${done} capture(s) processed${failed ? `, ${failed} failed` : ""}.`,
    failed ? "error" : "ok");
}

/* ---------------- inventory table / export ---------------- */
function persistInventory() {
  try { localStorage.setItem(LS.inventory, JSON.stringify(state.inventory)); }
  catch (_) { /* storage full: inventory still lives in memory */ }
}
function restoreInventory() {
  try {
    const saved = JSON.parse(localStorage.getItem(LS.inventory) || "[]");
    if (Array.isArray(saved)) state.inventory = saved;
  } catch (_) { state.inventory = []; }
}

function renderInventory() {
  const filter = $("filter-review").value;
  const rows = state.inventory.filter((r) =>
    !filter || r.review_status === filter || r.category === filter);
  $("inventory-table").querySelector("tbody").innerHTML = rows.map((r) => {
    const idx = state.inventory.indexOf(r);
    const conf = r.confidence == null ? "?" : Number(r.confidence).toFixed(2);
    const statusPill = r.review_status === "needs_review"
      ? '<span class="pill review">needs review</span>'
      : r.review_status === "confirmed"
        ? '<span class="pill confirmed">confirmed</span>'
        : '<span class="pill pending">pending</span>';
    return `<tr class="${r.review_status === "needs_review" ? "needs-review" : ""}">
      <td>${esc(r.site)}</td><td>${esc(r.room)}</td><td>${esc(r.row)}</td>
      <td>${esc(r.rack)}</td><td>${esc(r.view)}</td>
      <td><strong>${esc(r.class)}</strong></td>
      <td><span class="pill ${esc(r.category)}">${esc(r.category)}</span></td>
      <td>${r.u_position ? "U" + r.u_position : "-"}</td>
      <td>${conf}</td><td>${statusPill}</td><td>${esc(r.source_image)}</td>
      <td>
        ${r.review_status !== "confirmed"
          ? `<button class="btn btn-small" data-confirm="${idx}">Confirm</button>` : ""}
        <button class="btn btn-small btn-ghost" data-remove="${idx}">Remove</button>
      </td></tr>`;
  }).join("");
  $("empty-state").style.display = state.inventory.length ? "none" : "block";

  const byClass = {};
  let review = 0;
  for (const r of state.inventory) {
    byClass[r.class] = (byClass[r.class] || 0) + 1;
    if (r.review_status === "needs_review") review++;
  }
  const chips = [`<span class="chip"><strong>${state.inventory.length}</strong> items</span>`];
  if (review) chips.push(`<span class="chip warn"><strong>${review}</strong> need review</span>`);
  for (const [name, count] of Object.entries(byClass).sort((a, b) => b[1] - a[1])) {
    chips.push(`<span class="chip">${esc(name)}: <strong>${count}</strong></span>`);
  }
  $("summary").innerHTML = chips.join("");
}

const EXPORT_COLUMNS = ["site", "room", "row", "rack", "view", "class", "category",
  "confidence", "u_position", "u_height", "serial_text", "bbox_x", "bbox_y",
  "bbox_width", "bbox_height", "source_image", "review_status", "captured_at"];

function download(filename, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
function exportCsv() {
  const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [EXPORT_COLUMNS.join(",")].concat(
    state.inventory.map((r) => EXPORT_COLUMNS.map((c) => cell(r[c])).join(",")));
  download("inventory.csv", lines.join("\n"), "text/csv");
}
function exportJson() {
  download("inventory.json", JSON.stringify(state.inventory, null, 2),
    "application/json");
}

/* ---------------- sample data (clearly labelled) ---------------- */
function loadSample() {
  const sample = [
    ["Rack cabinet", "passive", 0.97, null], ["Network switch", "active", 0.91, 40],
    ["Server", "active", 0.88, 36], ["Server", "active", 0.42, 22],
    ["Patch panel", "active", 0.79, 42], ["Blanking panel", "passive", 0.83, 12],
    ["PDU", "active", 0.76, 4], ["HVAC unit", "passive", 0.9, null],
  ];
  for (const [name, category, confidence, u] of sample) {
    state.inventory.push({
      site: "SAMPLE Site (demo data)", room: "Sample Hall", row: "A",
      rack: "A-01", view: name === "HVAC unit" ? "hvac" : "front",
      class: name, category, confidence, u_position: u, u_height: 1,
      serial_text: "", bbox_x: null, bbox_y: null, bbox_width: null,
      bbox_height: null, source_image: "SAMPLE (demo data, not a real detection)",
      review_status: confidence < 0.5 ? "needs_review" : "pending",
      captured_at: new Date().toISOString(),
    });
  }
  persistInventory();
  renderInventory();
  // Queue demo captures too, so "Run inventory" is clickable after loading sample.
  if (!state.captures.some((c) => c.name.startsWith("SAMPLE-"))) {
    for (const view of ["front", "back", "hvac"]) {
      const canvas = document.createElement("canvas");
      canvas.width = 480; canvas.height = 640;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#1b1f2e"; ctx.fillRect(0, 0, 480, 640);
      ctx.strokeStyle = "#8315f9"; ctx.lineWidth = 4; ctx.strokeRect(90, 40, 300, 560);
      for (let i = 0; i < 10; i++) {
        ctx.fillStyle = i % 3 ? "#2a3049" : "#3b2a5e";
        ctx.fillRect(105, 60 + i * 54, 270, 40);
        ctx.fillStyle = "#0f9d63";
        ctx.beginPath(); ctx.arc(125, 80 + i * 54, 5, 0, 7); ctx.fill();
      }
      ctx.fillStyle = "#ffffff"; ctx.font = "bold 26px Inter, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("SAMPLE " + view.toUpperCase(), 240, 625);
      addCapture("SAMPLE-rack-" + view + ".jpg", canvas.toDataURL("image/jpeg", 0.9), 480, 640);
    }
  }
  $("run-all").disabled = false;
  setStatus("run-status", "Sample demo data loaded, with 3 demo captures queued. Run inventory to try the engine. Clear sample data before real use.", "ok");
}

/* ---------------- wiring ---------------- */
document.addEventListener("DOMContentLoaded", async () => {
  loadSettings();
  await loadTaxonomy();
  restoreInventory();
  renderInventory();

  document.querySelectorAll("[data-engine]").forEach((btn) =>
    btn.addEventListener("click", () => setEngine(btn.dataset.engine)));
  $("load-model").addEventListener("click", loadSelfHostedModel);
  $("save-settings").addEventListener("click", saveSettings);
  $("clear-key").addEventListener("click", () => {
    localStorage.removeItem(LS.key);
    $("api-key").value = "";
    setStatus("settings-status", "API key forgotten.", "ok");
  });

  const dropzone = $("dropzone");
  const fileInput = $("file-input");
  dropzone.addEventListener("click", () => fileInput.click());
  dropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") fileInput.click();
  });
  fileInput.addEventListener("change", () => handleFiles(fileInput.files));
  for (const event of ["dragover", "dragenter"]) {
    dropzone.addEventListener(event, (e) => {
      e.preventDefault();
      dropzone.classList.add("dragover");
    });
  }
  for (const event of ["dragleave", "drop"]) {
    dropzone.addEventListener(event, (e) => {
      e.preventDefault();
      dropzone.classList.remove("dragover");
    });
  }
  dropzone.addEventListener("drop", (e) => handleFiles(e.dataTransfer.files));

  initSources();
  $("run-all").addEventListener("click", runAll);
  $("load-sample").addEventListener("click", loadSample);
  $("filter-review").addEventListener("change", renderInventory);
  $("export-csv").addEventListener("click", exportCsv);
  $("export-json").addEventListener("click", exportJson);
  $("clear-inventory").addEventListener("click", () => {
    state.inventory = [];
    persistInventory();
    renderInventory();
  });
  $("inventory-table").addEventListener("click", (e) => {
    const confirmIdx = e.target.dataset?.confirm;
    const removeIdx = e.target.dataset?.remove;
    if (confirmIdx !== undefined) {
      state.inventory[Number(confirmIdx)].review_status = "confirmed";
    } else if (removeIdx !== undefined) {
      state.inventory.splice(Number(removeIdx), 1);
    } else {
      return;
    }
    persistInventory();
    renderInventory();
  });
});

/* ---------------- sources: file / webcam / stream ---------------- */
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const el = document.createElement("script");
    el.src = src; el.onload = resolve; el.onerror = reject;
    document.head.appendChild(el);
  });
}

function frameToCapture(video, name) {
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth; canvas.height = video.videoHeight;
  canvas.getContext("2d").drawImage(video, 0, 0);
  addCapture(name, canvas.toDataURL("image/jpeg", 0.92), canvas.width, canvas.height);
}

let webcamStream = null;
async function startWebcam() {
  try {
    webcamStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment", width: { ideal: 1920 } }, audio: false,
    });
    $("webcam-video").srcObject = webcamStream;
    $("webcam-capture").disabled = false;
    $("webcam-stop").disabled = false;
    $("webcam-start").disabled = true;
    setStatus("webcam-status", "Camera live.", "ok");
  } catch (err) {
    setStatus("webcam-status", "Camera blocked: " + err.message, "error");
  }
}
function stopWebcam() {
  if (webcamStream) webcamStream.getTracks().forEach((t) => t.stop());
  webcamStream = null;
  $("webcam-video").srcObject = null;
  $("webcam-capture").disabled = true;
  $("webcam-stop").disabled = true;
  $("webcam-start").disabled = false;
  setStatus("webcam-status", "Camera stopped.");
}

/* Phone source: QR opens this tool on the phone; photos travel phone -> desktop
   over a WebRTC data channel (PeerJS cloud signalling). No server of ours. */
let phonePeer = null;
async function startPhoneReceiver() {
  const status = (m, k) => setStatus("phone-status", m, k);
  try {
    if (!window.Peer) await loadScript("assets/vendor/peerjs.min.js");
    if (!window.QRCode) await loadScript("assets/vendor/qrcode.min.js");
  } catch (_) {
    status("Could not load the phone-link libraries. Check your connection and tap New code.", "error");
    return;
  }
  if (localStorage.getItem("dcia_external_features") !== "1") {
    // Strict self-hosted CSP: PeerJS cloud signalling is an external
    // connection and is blocked by design (see SECURITY.md). Still render
    // the QR so the layout is intact, with an honest status.
    const id = (crypto.randomUUID ? crypto.randomUUID() : "phone-" + Date.now());
    const url = location.origin + location.pathname + "?phone=" + encodeURIComponent(id);
    $("phone-qr").innerHTML = "";
    new QRCode($("phone-qr"), { text: url, width: 210, height: 210, colorDark: "#14161f" });
    status("Strict self-hosted mode: phone-link signalling is an external connection and is blocked. Switch to the Roboflow engine (external features) to use phone capture, or use File / Webcam here.", "error");
    return;
  }
  if (phonePeer) phonePeer.destroy();
  phonePeer = new Peer();
  phonePeer.on("open", (id) => {
    const url = location.origin + location.pathname + "?phone=" + encodeURIComponent(id);
    $("phone-qr").innerHTML = "";
    new QRCode($("phone-qr"), { text: url, width: 210, height: 210, colorDark: "#14161f" });
    status("Waiting for phone. Scan the code to connect.");
  });
  phonePeer.on("connection", (conn) => {
    status("Phone connected. Take photos on the phone; they will appear here.", "ok");
    conn.on("data", (msg) => {
      if (msg && msg.dataUrl) {
        addCapture(msg.name || "phone-capture.jpg", msg.dataUrl, msg.width || 0, msg.height || 0);
        status(`Received ${msg.name || "photo"} from phone. ${state.captures.length} capture(s) queued.`, "ok");
      }
    });
    conn.on("close", () => status("Phone disconnected. Scan again to reconnect."));
  });
  phonePeer.on("error", (err) => status("Phone link error: " + err.type + ". Tap New code to retry.", "error"));
}

/* Phone side: opened via QR (?phone=<peer id>). Capture and send to desktop. */
async function initPhoneSender(peerId) {
  document.querySelector(".shell").innerHTML = `
    <div style="max-width:560px;margin:0 auto;padding:28px 20px;font-family:Inter,system-ui,sans-serif">
      <h1 style="font-size:22px;margin:0 0 6px">Phone camera</h1>
      <p style="color:#6b7280;margin:0 0 18px">Photograph rack fronts, backs, HVAC and power. Each photo is sent to the desktop tool and queued for inventory.</p>
      <video id="phone-video" autoplay playsinline muted style="width:100%;border-radius:14px;background:#14161f"></video>
      <div style="display:flex;gap:10px;margin-top:14px;flex-wrap:wrap">
        <button id="phone-snap" class="btn btn-primary" type="button">Take photo &amp; send</button>
        <label class="btn" style="cursor:pointer">Choose from gallery
          <input id="phone-file" type="file" accept="image/*" capture="environment" hidden>
        </label>
      </div>
      <p id="phone-send-status" class="status" role="status" style="margin-top:14px">Connecting to desktop...</p>
    </div>`;
  const status = (m, k) => setStatus("phone-send-status", m, k);
  let conn = null;
  try {
    if (!window.Peer) await loadScript("assets/vendor/peerjs.min.js");
    const peer = new Peer();
    peer.on("open", () => {
      conn = peer.connect(peerId, { reliable: true });
      conn.on("open", () => status("Connected to desktop. Ready to send.", "ok"));
      conn.on("error", (e) => status("Connection error: " + e.type, "error"));
    });
    peer.on("error", (e) => status("Connection error: " + e.type + ". Re-scan the QR code.", "error"));
  } catch (_) {
    status("Could not load the connection library.", "error");
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment", width: { ideal: 1920 } }, audio: false,
    });
    $("phone-video").srcObject = stream;
  } catch (_) {
    status("Camera blocked. Use Choose from gallery instead.", "error");
  }
  let seq = 0;
  const send = (dataUrl, width, height) => {
    if (!conn || !conn.open) { status("Not connected yet. Wait a moment, then retry.", "error"); return; }
    seq += 1;
    conn.send({ name: `phone-${String(seq).padStart(3, "0")}.jpg`, dataUrl, width, height });
    status(`Sent photo ${seq} to desktop.`, "ok");
  };
  $("phone-snap").addEventListener("click", () => {
    const v = $("phone-video");
    if (!v.videoWidth) { status("Camera not ready yet.", "error"); return; }
    const canvas = document.createElement("canvas");
    canvas.width = v.videoWidth; canvas.height = v.videoHeight;
    canvas.getContext("2d").drawImage(v, 0, 0);
    send(canvas.toDataURL("image/jpeg", 0.92), canvas.width, canvas.height);
  });
  $("phone-file").addEventListener("change", async (e) => {
    for (const file of e.target.files) {
      const img = await readImageFile(file);
      send(img.dataUrl, img.width, img.height);
    }
  });
}

/* Network / CCTV stream: HLS, MJPEG, or snapshot URL. */
let networkHls = null;
async function connectNetwork() {
  const url = $("network-url").value.trim();
  if (!url) { setStatus("network-status", "Enter a stream URL first.", "error"); return; }
  const video = $("network-video"), img = $("network-img");
  video.classList.add("hidden"); img.classList.add("hidden");
  $("network-capture").disabled = true;
  if (/\.m3u8($|\?)/i.test(url)) {
    video.classList.remove("hidden");
    video.crossOrigin = "anonymous";
    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = url;
    } else {
      try {
        if (!window.Hls) await loadScript("assets/vendor/hls.min.js");
        if (networkHls) networkHls.destroy();
        networkHls = new Hls();
        networkHls.loadSource(url);
        networkHls.attachMedia(video);
        networkHls.on(Hls.Events.ERROR, (_, data) => {
          if (data.fatal) setStatus("network-status", "Stream error: " + data.details, "error");
        });
      } catch (_) {
        setStatus("network-status", "Could not load the HLS player.", "error");
        return;
      }
    }
    video.onloadeddata = () => {
      $("network-capture").disabled = false;
      setStatus("network-status", "Stream live. Capture frames as needed.", "ok");
    };
    video.onerror = () => setStatus("network-status", "Could not play that stream URL.", "error");
  } else {
    img.crossOrigin = "anonymous";
    img.onload = () => {
      $("network-capture").disabled = false;
      setStatus("network-status", "Camera feed live. Capture frames as needed.", "ok");
    };
    img.onerror = () => setStatus("network-status", "Could not load that URL. Check it is an MJPEG or snapshot feed.", "error");
    img.src = url;
    img.classList.remove("hidden");
  }
}
function captureNetwork() {
  const video = $("network-video"), img = $("network-img");
  try {
    if (!video.classList.contains("hidden") && video.videoWidth) {
      frameToCapture(video, "cctv-frame.jpg");
    } else if (!img.classList.contains("hidden") && img.naturalWidth) {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
      canvas.getContext("2d").drawImage(img, 0, 0);
      addCapture("cctv-frame.jpg", canvas.toDataURL("image/jpeg", 0.92), canvas.width, canvas.height);
    } else {
      setStatus("network-status", "Stream not ready yet.", "error");
      return;
    }
    setStatus("network-status", `Frame captured. ${state.captures.length} capture(s) queued.`, "ok");
  } catch (_) {
    setStatus("network-status", "Frame capture blocked by cross-origin rules on that camera. Use a snapshot URL with CORS enabled, or the File source.", "error");
  }
}

async function addImageUrl() {
  const url = $("image-url").value.trim();
  if (!url) { setStatus("image-url-status", "Enter an image URL first.", "error"); return; }
  setStatus("image-url-status", "Loading image...");
  try {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    const blob = await resp.blob();
    const img = await readImageFile(new File([blob], "url-image.jpg", { type: blob.type }));
    addCapture(url.split("/").pop().split("?")[0] || "url-image.jpg", img.dataUrl, img.width, img.height);
    setStatus("image-url-status", `Image added. ${state.captures.length} capture(s) queued.`, "ok");
  } catch (err) {
    setStatus("image-url-status", "Could not load that image (" + err.message + "). The host may block cross-origin access.", "error");
  }
}

function initSources() {
  const phoneId = new URLSearchParams(location.search).get("phone");
  if (phoneId) { initPhoneSender(phoneId); return; }

  document.querySelectorAll(".source-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".source-item").forEach((b) => b.classList.toggle("active", b === btn));
      ["file", "webcam", "stream"].forEach((name) =>
        $("panel-" + name).classList.toggle("hidden", name !== btn.dataset.source));
      if (btn.dataset.source === "stream" && !phonePeer) startPhoneReceiver();
    });
  });
  document.querySelectorAll(".stream-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".stream-tab").forEach((t) => t.classList.toggle("active", t === tab));
      ["phone", "network", "url"].forEach((name) =>
        $("stream-" + name).classList.toggle("hidden", name !== tab.dataset.stream));
    });
  });

  $("webcam-start").addEventListener("click", startWebcam);
  $("webcam-stop").addEventListener("click", stopWebcam);
  $("webcam-capture").addEventListener("click", () => {
    const v = $("webcam-video");
    if (!v.videoWidth) { setStatus("webcam-status", "Camera not ready yet.", "error"); return; }
    frameToCapture(v, "webcam-capture.jpg");
    setStatus("webcam-status", `Photo captured. ${state.captures.length} capture(s) queued.`, "ok");
  });
  $("phone-new-code").addEventListener("click", startPhoneReceiver);
  $("network-connect").addEventListener("click", connectNetwork);
  $("network-capture").addEventListener("click", captureNetwork);
  $("image-url-add").addEventListener("click", addImageUrl);
}
