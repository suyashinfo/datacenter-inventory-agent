# Data Centre Inventory Agent

Build an inventory database of **all active and passive elements** of a data
centre or central office transport hub — servers, switches, routers, optical
transport shelves, patch panels, PDUs, UPS, rectifiers, battery strings,
racks, blanking panels, cable trays, HVAC units, power distribution, and
empty rack space — from **pictures and videos** of rack front/back, HVAC,
and power plant.

Detection runs on a [Roboflow Workflow](https://roboflow.com/workflows). This
repo provides two front ends over the same workflow and the same class
taxonomy:

1. **Web UI** (`index.html` + `assets/`) — static, no build step, designed
   for GitHub Pages. Tag captures by site / room / row / rack / view, upload
   photos or a walkthrough video (frames extracted in the browser), run the
   workflow, review annotated results, and export the accumulated inventory
   as CSV or JSON. Works on phone and desktop.
2. **Python CLI** (`datacenter_inventory/`) — ingest an image, a folder, or
   a video into a **SQLite inventory database** (`site > room > row > rack >
   asset`), then list, report, and export.

## Architecture

```
photos / video ──► tagging (site/room/row/rack/view)
                        │
                        ▼
              Roboflow Workflow (serverless)
              POST /{workspace}/workflows/{workflow_id}
              outputs: inventory_items, inventory_by_type,
                       total_detected, output_image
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

Workflow connection settings live in exactly one place per front end:
[`assets/config.js`](assets/config.js) for the web UI and
`datacenter_inventory/config.py` (overridable by environment variables) for
the CLI. When an enhanced workflow is ready, change the workflow ID there —
nothing else hard-codes it.

## Quick start: web UI

Open `index.html` from any static host (or GitHub Pages, see below).

1. **Connect** — paste your Roboflow API key. It is stored only in your
   browser's `localStorage` and sent only to Roboflow. Workspace and
   workflow ID default to the current workflow and can be overridden.
2. **Tag & upload** — set site / room / row / rack ID / view
   (front, back, HVAC, power, room), then drop in photos or video. Change
   tags between uploads to label each rack and view correctly.
3. **Run inventory** — each capture is sent to the workflow; annotated
   images and detection boxes come back, items accumulate into one
   inventory table with class, category, U-position estimate, and
   confidence. Overlapping detections are de-duplicated; items below the
   review threshold are flagged **needs review** for human confirmation.
4. **Export** — CSV or JSON at any time. Inventory persists in the browser
   between visits until you clear it.

A **Load sample data** button fills the table with clearly labelled demo
rows so you can see the layout without a key. Sample rows are not real
detections — clear them before real use.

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

## Getting a Roboflow API key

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

The current workflow bootstraps detection. To reach commercial-grade
accuracy on real sites:

1. **Collect site imagery** — front/back of representative racks (transport,
   IP, power), HVAC/CRAC units, UPS/rectifier/battery plant, cable trays,
   under varied lighting and angles. Video walkthroughs are a fast source;
   extract frames at 1–2 fps and de-duplicate near-identical frames.
2. **Label in Roboflow** — one object-detection project using exactly the
   classes in `taxonomy.json`. Label tight boxes per device; include
   partial/occluded examples; keep a held-out test set from a different
   site or row so metrics mean something.
3. **Train a custom model** — start with a Roboflow-hosted detector
   (e.g. RF-DETR / YOLO family) at 640–1280px input; racks are dense, so
   favour higher resolution and tiling for small devices (1U switches,
   patch panels). Track per-class precision/recall; the long tail will be
   optical shelves, rectifiers, and blanking/empty space.
4. **Add label reading** — extend the workflow with OCR/barcode blocks
   cropped to each detection to capture serials and asset tags into
   `serial_text`.
5. **Swap the model into the workflow** — replace the detection block with
   the trained model version, keep the output contract
   (`inventory_items`, `inventory_by_type`, `total_detected`,
   `output_image`), then update the workflow ID in `assets/config.js` and
   `datacenter_inventory/config.py`. Both front ends pick it up unchanged.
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
   open it, enter **their own** Roboflow API key, and run inventory on
   their own captures. No server, no shared key, no data leaves the
   visitor's browser except the images they send to Roboflow.

Note: because the site is public, never commit a real API key. The key
field is per-visitor and stored only in that visitor's browser.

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

MIT — see [LICENSE](LICENSE).
