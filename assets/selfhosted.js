"use strict";
/* Self-hosted detection engine: YOLO11n ONNX model running entirely in
   this browser via onnxruntime-web (WASM). No API key, no server, zero
   external network calls: model, runtime, OCR engine and language data
   all ship with the site (assets/vendor/), photos never leave the
   device. OCR (Tesseract.js) is best-effort and never blocks detection.
   See SECURITY.md. */

const SelfHosted = (() => {
  // All runtime assets are bundled in this repo (assets/vendor/):
  // zero external network calls in self-hosted mode. See SECURITY.md.
  const VENDOR = "assets/vendor/";
  let session = null;
  let sessionPromise = null;
  let meta = null;

  const cfg = () => (window.DCIA_CONFIG && window.DCIA_CONFIG.selfHosted) || {};
  const classes = () => (meta && meta.classes) || cfg().classes || [];
  const inputSize = () => (meta && meta.imgsz) || cfg().imgsz || 640;
  const confThreshold = () => cfg().confidenceThreshold ?? 0.3;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const el = document.createElement("script");
      el.src = src; el.onload = resolve; el.onerror = reject;
      document.head.appendChild(el);
    });
  }

  async function fetchWithProgress(url, onProgress) {
    const res = await fetch(url);
    if (!res.ok) throw new Error("Model download failed: HTTP " + res.status);
    const total = Number(res.headers.get("Content-Length")) || 0;
    if (!res.body || !total) return new Uint8Array(await res.arrayBuffer());
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      if (onProgress) onProgress(received / total, received, total);
    }
    const out = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
    return out;
  }

  /* Load runtime + model once. onProgress(fraction, label) for the UI. */
  async function ensureLoaded(onProgress) {
    if (session) return session;
    if (sessionPromise) return sessionPromise;
    sessionPromise = (async () => {
      if (!window.ort) {
        if (onProgress) onProgress(0.02, "Loading inference runtime...");
        await loadScript(VENDOR + "ort.min.js");
      }
      window.ort.env.wasm.wasmPaths = new URL(VENDOR, location.href).href;
      window.ort.env.wasm.numThreads = Math.min(4, navigator.hardwareConcurrency || 2);
      try {
        const metaRes = await fetch(cfg().metaUrl || "assets/model/model.json");
        if (metaRes.ok) meta = await metaRes.json();
      } catch (_) { /* fall back to config classes */ }
      if (onProgress) onProgress(0.05, "Downloading self-hosted model...");
      const bytes = await fetchWithProgress(
        cfg().modelUrl || "assets/model/dcia-yolo11n.onnx",
        (frac, received, total) => {
          if (onProgress) {
            onProgress(0.05 + frac * 0.85,
              `Downloading self-hosted model... ${(received / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB`);
          }
        });
      if (onProgress) onProgress(0.92, "Preparing model...");
      session = await window.ort.InferenceSession.create(bytes, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
      });
      if (onProgress) onProgress(1, "Self-hosted model ready. No API key needed.");
      return session;
    })();
    try {
      return await sessionPromise;
    } catch (err) {
      sessionPromise = null;
      throw err;
    }
  }

  function letterbox(img, size) {
    const scale = Math.min(size / img.naturalWidth, size / img.naturalHeight);
    const w = Math.round(img.naturalWidth * scale);
    const h = Math.round(img.naturalHeight * scale);
    const canvas = document.createElement("canvas");
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "rgb(114,114,114)";
    ctx.fillRect(0, 0, size, size);
    const padX = (size - w) / 2, padY = (size - h) / 2;
    ctx.drawImage(img, padX, padY, w, h);
    const data = ctx.getImageData(0, 0, size, size).data;
    const input = new Float32Array(3 * size * size);
    const plane = size * size;
    for (let i = 0; i < plane; i++) {
      input[i] = data[i * 4] / 255;
      input[plane + i] = data[i * 4 + 1] / 255;
      input[2 * plane + i] = data[i * 4 + 2] / 255;
    }
    return { input, scale, padX, padY };
  }

  function iou(a, b) {
    const al = a.x - a.width / 2, at = a.y - a.height / 2;
    const ar = a.x + a.width / 2, ab = a.y + a.height / 2;
    const bl = b.x - b.width / 2, bt = b.y - b.height / 2;
    const br = b.x + b.width / 2, bb = b.y + b.height / 2;
    const iw = Math.max(0, Math.min(ar, br) - Math.max(al, bl));
    const ih = Math.max(0, Math.min(ab, bb) - Math.max(at, bt));
    const inter = iw * ih;
    if (!inter) return 0;
    return inter / ((ar - al) * (ab - at) + (br - bl) * (bb - bt) - inter);
  }

  /* YOLO11 ONNX output: [1, 4 + numClasses, numAnchors], centre format. */
  function decode(output, img, lb) {
    const dims = output.dims;
    const channels = dims[1], anchors = dims[2];
    const data = output.data;
    const names = classes();
    const threshold = confThreshold();
    const candidates = [];
    for (let i = 0; i < anchors; i++) {
      let bestClass = -1, bestScore = threshold;
      for (let c = 0; c < names.length; c++) {
        const score = data[(4 + c) * anchors + i];
        if (score > bestScore) { bestScore = score; bestClass = c; }
      }
      if (bestClass < 0) continue;
      const cx = (data[i] - lb.padX) / lb.scale;
      const cy = (data[anchors + i] - lb.padY) / lb.scale;
      const w = data[2 * anchors + i] / lb.scale;
      const h = data[3 * anchors + i] / lb.scale;
      candidates.push({
        class: names[bestClass], confidence: bestScore,
        x: cx, y: cy, width: w, height: h,
      });
    }
    candidates.sort((a, b) => b.confidence - a.confidence);
    const kept = [];
    for (const det of candidates) {
      if (!kept.some((k) => k.class === det.class && iou(k, det) >= 0.45)) {
        kept.push(det);
      }
      if (kept.length >= 300) break;
    }
    return kept;
  }

  async function detect(dataUrl, onProgress) {
    const sess = await ensureLoaded(onProgress);
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve; img.onerror = reject; img.src = dataUrl;
    });
    const size = inputSize();
    const lb = letterbox(img, size);
    const tensor = new window.ort.Tensor("float32", lb.input, [1, 3, size, size]);
    const feeds = {};
    feeds[sess.inputNames[0]] = tensor;
    const results = await sess.run(feeds);
    const output = results[sess.outputNames[0]];
    return decode(output, img, lb);
  }

  /* Best-effort OCR of the whole capture (labels_text equivalent). */
  let ocrWorker = null;
  async function ocr(dataUrl) {
    try {
      if (!window.Tesseract) await loadScript(VENDOR + "tesseract.min.js");
      if (!ocrWorker) {
        ocrWorker = await window.Tesseract.createWorker("eng", 1, {
          workerPath: VENDOR + "worker.min.js",
          corePath: VENDOR + "tesseract-core-simd-lstm.wasm.js",
          langPath: VENDOR,
          gzip: true,
          cacheMethod: "none",
          logger: () => {},
        });
      }
      const { data } = await ocrWorker.recognize(dataUrl);
      return (data && data.text ? data.text : "").trim();
    } catch (_) {
      return "";
    }
  }

  return { ensureLoaded, detect, ocr, classes };
})();
