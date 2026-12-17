# Security and data flow

Client site images are sensitive. This tool is designed so that, in its
default **self-hosted mode**, images never leave the device they were
captured or opened on.

## Data flow in self-hosted mode (default)

- **Inference is in-browser only.** Detection runs on the visitor's own
  device via ONNX Runtime Web (WASM) with the model file shipped in this
  repo (`assets/model/dcia-yolo11n.onnx`). There is no inference server.
- **OCR is in-browser only.** Label reading uses Tesseract.js with the
  engine, worker and English language data bundled in `assets/vendor/`.
- **Zero external network calls.** Every runtime asset is bundled in this
  repository: ONNX Runtime, Tesseract.js + core + language data, PeerJS,
  QRCode.js, HLS.js and the Inter font (21 MB total in `assets/vendor/`).
  No CDN, no Google Fonts, no analytics, no telemetry, no tracking.
- **Content-Security-Policy.** `index.html` injects a CSP before anything
  else loads. In self-hosted mode it is:

  ```
  default-src 'self'; connect-src 'self';
  script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:;
  style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:;
  media-src 'self' data: blob:; font-src 'self';
  object-src 'none'; base-uri 'self'; form-action 'none'
  ```

  `connect-src 'self'` means the page *cannot* send data anywhere except
  back to the origin that served it, even if a future bug tried. The
  browser enforces this; it is not just a promise in code.
- **Local storage.** The accumulated inventory and settings live in the
  browser's `localStorage` on that device only. Exports (CSV/JSON) are
  generated locally as file downloads.
- **Model weights contain no client data.** The shipped model was trained
  only on two public, human-labelled datasets (CC BY 4.0:
  `acig/rack-scanner`, `sample-qfbjl/rack-analyzer-box`) with classes
  remapped to our taxonomy. No client or site imagery was used.

## Opt-in external features (off by default)

These features inherently need the network. They are **disabled by the
strict CSP** in self-hosted mode and only become possible if the user
explicitly switches the engine toggle to "Roboflow workflow", which sets
a stored flag and reloads the page with a relaxed CSP:

- **Roboflow engine** — sends captures to `serverless.roboflow.com` with
  the visitor's own API key. Only use with non-sensitive imagery or under
  your own Roboflow agreement.
- **Phone capture (QR)** — photos travel phone → desktop over an encrypted
  WebRTC peer connection, but connection signalling uses the public
  PeerJS cloud (`0.peerjs.com`). Signalling metadata (peer IDs, IP
  addresses) is visible to that service; image bytes are peer-to-peer.
- **Network / CCTV stream and Image URL** — the browser connects directly
  to the URL the user enters.

Trade-off, plainly: a CSP cannot be loosened after page load, so
switching engines reloads the page. That reload is deliberate — it makes
the moment external connections become possible explicit and visible.

For a deployment that must never allow external connections, serve the
site with the strict CSP above as an HTTP header as well; the header and
the meta tag intersect, so the Roboflow toggle then cannot relax it.

## Deployment options for clients

1. **Public GitHub Pages** (current): anyone with the link can open the
   tool; detection still runs on their device and images are not uploaded.
   Suitable for demos and non-sensitive use.
2. **Private intranet / VPN static hosting** (recommended for client
   sites): copy this repo to any static file server inside the client
   network (nginx, IIS, SharePoint-hosted files, an S3 bucket behind VPN).
   No server-side code, no database, no outbound internet needed after
   deployment. Field devices on the VPN open the internal URL.
3. **Air-gapped**: the same static copy works fully offline after first
   load — model, OCR and fonts are local files. Copy the folder to the
   isolated network by your approved media process; nothing phones home.
4. **Single device**: open `index.html` from a local folder served by any
   static server (e.g. `python -m http.server`). Note: browsers restrict
   some features on `file://`, so a localhost server is preferred.

## What this does not protect against

- A compromised device or browser, or a user who manually exports and
  shares the inventory.
- The opt-in external features above, once explicitly enabled.
- Physical observation of screens and cameras in the facility.

## Reporting

Security questions: open an issue on the GitHub repository, without
attaching any client imagery.
