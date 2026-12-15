"use strict";
/* Data Centre Inventory Agent - static web UI.
   The Roboflow API key lives only in this browser's localStorage and is
   sent only to the Roboflow endpoint below. */

const CFG = window.DCIA_CONFIG || {};
const LS = {
  key: "dcia_roboflow_api_key",
  workspace: "dcia_workspace",
  workflow: "dcia_workflow_id",
  inventory: "dcia_inventory",
};

const state = {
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
      queued: "Queued", running: "Running workflow...",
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

async function runAll() {
  saveSettings();
  $("run-all").disabled = true;
  let done = 0, failed = 0;
  for (const capture of state.captures) {
    if (capture.status === "done") { done++; continue; }
    capture.status = "running";
    renderCaptures();
    try {
      const outputs = await runWorkflow(capture);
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
  setStatus("run-status", "Sample demo data loaded. Clear it before real use.", "ok");
}

/* ---------------- wiring ---------------- */
document.addEventListener("DOMContentLoaded", async () => {
  loadSettings();
  await loadTaxonomy();
  restoreInventory();
  renderInventory();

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
