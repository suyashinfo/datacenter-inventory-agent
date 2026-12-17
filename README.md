# Data Centre Inventory Agent

Build an inventory database of **all active and passive elements** of a data
centre or central office transport hub — servers, switches, routers, optical
transport shelves, patch panels, PDUs, UPS, rectifiers, battery strings,
racks, blanking panels, cable trays, HVAC units, power distribution, and
empty rack space — from **pictures and videos** of rack front/back, HVAC,
and power plant.

Detection runs **self-hosted, in the visitor's browser**: a YOLO11n model
trained on our own labelled dataset, exported to ONNX, executed by ONNX
Runtime Web (WASM) from files shipped in this repo. No API key, no server,
no per-image cost, and client images never leave the device (see
[SECURITY.md](SECURITY.md)). A [Roboflow Workflow](https://roboflow.com/workflows)
remains available as an optional engine for visitors with their own key.

This repo provides two front ends over the same class taxonomy:

1. **Web UI** (`index.html` + `assets/`) — static, no build step, designed
   for GitHub Pages or private intranet hosting. Tag captures by site /
   room / row / rack / view, upload photos or a walkthrough video (frames
   extracted in the browser), run detection, review annotated results, and
   export the accumulated inventory as CSV or JSON. Works on phone and
   desktop. All runtime assets (ONNX Runtime, Tesseract.js OCR, fonts) are
   bundled in `assets/vendor/` — zero external network calls in
   self-hosted mode, enforced by a strict Content-Security-Policy.
2. **Python CLI** (`datacenter_inventory/`) — ingest an image, a folder, or
   a video into a **SQLite inventory database** (`site > room > row > rack >
   asset`), then list, report, and export.

## Architecture

```
photos / video ──► tagging (site/room/row/rack/view)
                        │
                        ▼
        Self-hosted model (default): YOLO11n ONNX in-browser
        assets/model/dcia-yolo11n.onnx via ONNX Runtime Web (WASM)
        + Tesseract.js OCR for label text, all bundled locally
        ── or, optional engine: Roboflow Workflow (visitor's key) ──
                        │
                        ▼
        de-duplication (IoU) · taxonomy mapping (active/passive)
        U-position estimate from box geometry · low-confidence flagging
                        │
              ┌─────────┴──────────┐
              ▼                    ▼
     Web inventory table     SQLite database
     CSV / JSON export       list / report / export
```

The class taxonomy lives in one file, [`taxonomy.json`](taxonomy.json), read
by both the web UI and the Python package. Class names there should match
the labels your Roboflow model/workflow emits; per-class `aliases` absorb
label variants from different models.

Engine settings live in exactly one place per front end:
[`assets/config.js`](assets/config.js) for the web UI (default engine,
model path, classes, optional Roboflow workspace/workflow) and
`datacenter_inventory/config.py` (overridable by environment variables) for
the CLI.

## Quick start: web UI

Open `index.html` from any static host (or GitHub Pages, see below).

1. **Connect** — the self-hosted model is selected by default; click
   *Load self-hosted model* (or just run: it loads on first use, downloads
   once, then is browser-cached). No API key. Alternatively switch to the
   Roboflow engine and paste your own API key; it is stored only in your
   browser's `localStorage` and sent only to Roboflow. Switching engines
   reloads the page so the Content-Security-Policy matches the engine
   (strict `connect-src 'self'` for self-hosted; see SECURITY.md).
2. **Tag & upload** — set site / room / row / rack ID / view
   (front, back, HVAC, power, room), then drop in photos or video. Change
   tags between uploads to label each rack and view correctly.
3. **Run inventory** — each capture is analysed on-device (self-hosted)
   or sent to the workflow (Roboflow engine); detection boxes are drawn,
   items accumulate into one
   inventory table with class, category, U-position estimate, and
   confidence. Overlapping detections are de-duplicated; items below the
   review threshold are flagged **needs review** for human confirmation.
4. **Export** — CSV or JSON at any time. Inventory persists in the browser
   between visits until you clear it.

A **Load sample data** button fills the table with clearly labelled demo
rows so you can see the layout. Sample rows are not real detections —
clear them before real use.

## Self-hosted model

- **Architecture:** YOLO11n (Ultralytics), fine-tuned from COCO weights,
  exported to ONNX (`assets/model/dcia-yolo11n.onnx`, 512x512 input),
  run in-browser by ONNX Runtime Web (WASM). Chosen over RF-DETR/YOLO11s
  because it trains and runs acceptably on CPU-only hardware.
- **Classes (7 trained):** Server, Network switch, Router, Firewall,
  Patch panel, Rack cabinet, Empty rack space. The remaining taxonomy
  classes (PDU, UPS, HVAC, optical shelf, storage, rectifier, battery,
  blanking panel, cable manager/tray, KVM, power panel) need labelled
  site photos and a retrain; they are not detected by the shipped model.
- **Training data:** 271 human-labelled public images (233 train /
  38 validation) from `acig/rack-scanner` and
  `sample-qfbjl/rack-analyzer-box` (CC BY 4.0), classes remapped to our
  taxonomy. No client imagery. No automatic labelling was used.
- **Metrics (measured on the exact shipped weights, Dec 2026):**
  validation (38 images) **mAP@50 0.874**, mAP@50-95 0.681, precision
  0.822, recall 0.858. Per-class AP@50: Network switch 1.000, Firewall
  0.957, Server 0.947, Router 0.916, Patch panel 0.852, Empty rack space
  0.807, Rack cabinet 0.638. Held-out test (35 images, Rack cabinet +
  Empty rack space only): mAP@50 0.635. Full detail in
  `assets/model/model.json`. Reference point: the earlier Roboflow-hosted
  RF-DETR Small model scored validation mAP@50 0.866 on the same split;
  the self-hosted YOLO11n matches it at a fraction of the size (11 MB
  ONNX) with zero inference cost.
- **Reproduce:** `selfhosted/prepare_dataset.py` builds the dataset from
  `training-data/manifest.json`; `selfhosted/train.py` trains (CPU,
  ~1 hour); `selfhosted/export_onnx.py` exports ONNX + `model.json`;
  `selfhosted/verify_onnx.py` checks the ONNX file with onnxruntime.
- **Licences:** Ultralytics YOLO is **AGPL-3.0**; the trained weights and
  this tool's use of them must comply with AGPL-3.0 (or an Ultralytics
  enterprise licence) — see the licence note at the end of this README.
  Bundled vendor assets keep their own licences in
  `assets/vendor/licenses/` (ONNX Runtime MIT, Tesseract.js Apache-2.0,
  PeerJS MIT, HLS.js Apache-2.0, Inter OFL).

## Quick start: Python CLI

Requires Python 3.10+. The core CLI uses only the standard library; video
frame sampling needs OpenCV.

```bash
pip install -r requirements.txt        # only needed for video ingest
export ROBOFLOW_API_KEY="your-key"     # never commit this

# Ingest one rack photo
python -m datacenter_inventory ingest rack_a01_front.jpg \
  --site "Dallas CO" --room "Transport Hall 1" --row A --rack A-01 --view front

# Ingest a folder of captures, or a walkthrough video (frames sampled)
python -m datacenter_inventory ingest ./captures/ --site "Dallas CO" --rack A-01 --view back
python -m datacenter_inventory ingest walkthrough.mp4 --site "Dallas CO" --view room \
  --frame-interval 2 --max-frames 60

# Inspect and export
python -m datacenter_inventory list --rack A-01
python -m datacenter_inventory report
python -m datacenter_inventory export --format csv --out inventory.csv
python -m datacenter_inventory export --format json --out inventory.json
```

Useful flags: `--db PATH` (default `inventory.db`), `--total-u 42`,
`--review-threshold 0.5`. Run `python -m datacenter_inventory --help` or
`... ingest --help` for the full list. `pip install -e .` also provides a
`datacenter-inventory` console command.

## Getting a Roboflow API key (optional engine only)

1. Create a free account at [roboflow.com](https://roboflow.com) (or use
   your existing workspace).
2. Go to **Settings → API Keys** in your workspace and copy your private
   API key.
3. Web UI: paste it into the Connect panel. CLI:
   `export ROBOFLOW_API_KEY="..."`.

Treat the key like a password. It is never stored in this repo, and the web
UI never sends it anywhere except `serverless.roboflow.com`.

## Inventory schema

SQLite tables: `sites`, `rooms`, `rows_`, `racks`, `captures`, `assets`.
Each asset row records:

| Field | Meaning |
|---|---|
| site / room / row / rack / view | Capture tags (view: front, back, hvac, power, room) |
| class / category | Canonical taxonomy class; `active` or `passive` |
| confidence | Model confidence (0–1) |
| u_position / u_height | Estimated rack unit position (U1 = bottom) and height |
| bbox_x/y/width/height | Detection box, centre format, image pixels |
| serial_text | Serial/label text if the workflow emits it |
| source_image | Capture file/frame the item came from |
| review_status | `pending`, `needs_review` (low confidence), or `confirmed` |
| created_at | Ingest timestamp (UTC) |

U-positions are **estimates from detection geometry** (rack-cabinet box if
detected, otherwise full frame height), intended for triage and review —
not a substitute for a surveyed rack elevation.

## Training roadmap

The shipped model covers 7 classes from public data. To reach
commercial-grade accuracy on real sites:

1. **Collect site imagery** — front/back of representative racks (transport,
   IP, power), HVAC/CRAC units, UPS/rectifier/battery plant, cable trays,
   under varied lighting and angles. Video walkthroughs are a fast source;
   extract frames at 1–2 fps and de-duplicate near-identical frames.
2. **Label** — one object-detection dataset using exactly the classes in
   `taxonomy.json`. Label tight boxes per device; include
   partial/occluded examples; keep a held-out test set from a different
   site or row so metrics mean something. Client imagery used for
   training must stay inside the client's boundary (see SECURITY.md).
3. **Retrain** — `selfhosted/train.py` on CPU, or the same recipe on a
   GPU for a larger model (YOLO11s / RF-DETR) at 640-1280px input; racks
   are dense, so favour higher resolution and tiling for small devices
   (1U switches, patch panels). Track per-class precision/recall; the
   long tail will be optical shelves, rectifiers, and blanking/empty
   space.
4. **Label reading** — Tesseract.js OCR already reads capture-level label
   text in-browser; next step is per-detection crops for serials and
   asset tags into `serial_text`.
5. **Swap the model** — replace `assets/model/dcia-yolo11n.onnx` and
   `model.json` via `selfhosted/export_onnx.py`. The web UI picks it up
   unchanged; no server deploy.
6. **Close the loop** — items flagged `needs_review` in production are the
   highest-value new labels. Export them, correct, retrain, and version
   the model.

## Deployment: GitHub Pages

This repo is ready to publish as a public site:

1. Push the repository to GitHub.
2. In the repo, go to **Settings → Pages** and set **Source** to
   *Deploy from a branch*, branch `main`, folder `/ (root)`.
3. The tool is then live at
   `https://<username>.github.io/<repo-name>/` — anyone with the link can
   open it and run inventory immediately: the self-hosted model loads
   from the same site and detection happens on their device. No server,
   no key, no data leaves the visitor's browser in self-hosted mode.

For client sites, prefer private intranet/VPN or air-gapped static
hosting of this same folder — see [SECURITY.md](SECURITY.md) for the
deployment options and the CSP trade-off for opt-in external features
(Roboflow engine, phone QR signalling, CCTV/image URLs).

Note: because the site may be public, never commit a real API key. The
optional Roboflow key field is per-visitor and stored only in that
visitor's browser.

## Roadmap

- **Phase 2: Android field app** — field team captures photos/videos in a
  native app and sends them directly to the tool/server for inventory.
  Not part of the current self-hosted web build.
- Retrain with labelled site imagery to cover all taxonomy classes.

## Development

```bash
python -m unittest discover -s tests -v
```

Tests run offline against a clearly labelled sample workflow response
(`tests/fixtures/mock_workflow_response.json`) via the `DCIA_MOCK_RESPONSE`
hook in the client. They cover taxonomy mapping, IoU de-duplication,
U-position estimation, mocked ingest into SQLite, and the CLI
ingest/list/report/export round trip.

## License

MIT — see [LICENSE](LICENSE) — for this repo's own code, with two
exceptions to be aware of:

- The shipped detector weights (`assets/model/dcia-yolo11n.onnx`) were
  produced with Ultralytics YOLO11, which is **AGPL-3.0** licensed.
  Ultralytics treats trained weights as subject to AGPL-3.0 unless you
  hold an Ultralytics enterprise licence. Keep that in mind before
  commercial redistribution; the training recipe in `selfhosted/` makes
  retraining with a differently-licensed architecture straightforward.
- Bundled third-party assets in `assets/vendor/` keep their own licences
  (copies in `assets/vendor/licenses/`). Training images are CC BY 4.0
  (attribution: acig/rack-scanner, sample-qfbjl/rack-analyzer-box).
