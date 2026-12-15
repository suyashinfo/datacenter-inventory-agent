"""Ingest images, folders, and video into the inventory database."""
from __future__ import annotations

import struct
from pathlib import Path

from .client import RoboflowWorkflowClient
from .db import InventoryDB
from .geometry import dedupe_detections, estimate_u_position
from .taxonomy import Taxonomy

IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
VIDEO_EXTENSIONS = {".mp4", ".mov", ".avi", ".mkv", ".webm"}
VIEWS = ("front", "back", "hvac", "power", "room")


def image_dimensions(data: bytes) -> tuple[int, int] | None:
    """Read (width, height) from PNG/JPEG bytes without external deps."""
    if data[:8] == b"\x89PNG\r\n\x1a\n" and len(data) >= 24:
        width, height = struct.unpack(">II", data[16:24])
        return width, height
    if data[:2] == b"\xff\xd8":  # JPEG: scan for a Start-Of-Frame marker
        i = 2
        while i + 9 < len(data):
            if data[i] != 0xFF:
                i += 1
                continue
            marker = data[i + 1]
            if marker in (0xC0, 0xC1, 0xC2):
                height, width = struct.unpack(">HH", data[i + 5:i + 9])
                return width, height
            length = struct.unpack(">H", data[i + 2:i + 4])[0]
            i += 2 + length
    return None


def extract_video_frames(video_path: str | Path, interval_seconds: float = 2.0,
                         max_frames: int = 60) -> list[tuple[str, bytes]]:
    """Sample JPEG frames from a video. Requires opencv-python-headless."""
    try:
        import cv2  # type: ignore
    except ImportError as exc:
        raise RuntimeError(
            "Video ingest requires opencv-python-headless: "
            "pip install -r requirements.txt"
        ) from exc
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open video: {video_path}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    step = max(1, int(fps * interval_seconds))
    frames: list[tuple[str, bytes]] = []
    index = 0
    try:
        while len(frames) < max_frames:
            ok, frame = cap.read()
            if not ok:
                break
            if index % step == 0:
                ok, encoded = cv2.imencode(".jpg", frame)
                if ok:
                    name = f"{Path(video_path).stem}_frame_{index:06d}.jpg"
                    frames.append((name, encoded.tobytes()))
            index += 1
    finally:
        cap.release()
    return frames


def store_outputs(db: InventoryDB, taxonomy: Taxonomy, outputs: dict, *,
                  site, room, row_name, rack, view, source_image,
                  image_width=None, image_height=None, total_u=42,
                  review_threshold=0.5) -> dict:
    """Persist one workflow response as a capture plus its assets."""
    items = outputs.get("inventory_items") or []
    if isinstance(items, dict):
        # Live Roboflow shape: {"image": {"width", "height"}, "predictions": [...]}
        image_meta = items.get("image") or {}
        image_width = image_width or image_meta.get("width")
        image_height = image_height or image_meta.get("height")
        items = items.get("predictions") or []
    detections = dedupe_detections(items)
    capture_id = db.add_capture(
        site=site, room=room, row_name=row_name, rack=rack, view=view,
        source_image=source_image, image_width=image_width,
        image_height=image_height, raw_response=outputs, total_u=total_u,
    )
    rack_id = db.capture_rack_id(capture_id)

    rack_box = next(
        (d for d in detections
         if taxonomy.canonical_name(d.get("class", "")) == "Rack cabinet"),
        None,
    )
    stored = 0
    flagged = 0
    for det in detections:
        entry = taxonomy.lookup(det.get("class", ""))
        confidence = det.get("confidence")
        u_position = u_height = None
        if entry.get("rack_mounted") and (rack_box is not None or image_height):
            u_position, u_height = estimate_u_position(
                det, image_height or 0, rack_box=rack_box, total_u=total_u)
        needs_review = confidence is None or float(confidence) < review_threshold
        flagged += int(needs_review)
        db.add_asset(
            capture_id=capture_id, rack_id=rack_id,
            class_name=entry["name"], category=entry["category"], view=view,
            confidence=confidence, bbox=det, u_position=u_position,
            u_height=u_height,
            serial_text=(det.get("serial") or det.get("label_text")
                         or det.get("ocr_text") or det.get("text")),
            source_image=source_image,
            review_status="needs_review" if needs_review else "pending",
        )
        stored += 1
    return {"capture_id": capture_id, "assets_stored": stored,
            "needs_review": flagged, "source_image": source_image}


def ingest_image_bytes(db, client, taxonomy, image_bytes, source_name, **meta):
    dims = image_dimensions(image_bytes)
    outputs = client.run_on_image_bytes(image_bytes)
    return store_outputs(
        db, taxonomy, outputs, source_image=source_name,
        image_width=dims[0] if dims else None,
        image_height=dims[1] if dims else None, **meta)


def ingest_path(db: InventoryDB, client: RoboflowWorkflowClient,
                taxonomy: Taxonomy, path: str | Path, *,
                frame_interval: float = 2.0, max_frames: int = 60,
                **meta) -> list[dict]:
    """Ingest a single image, a video, or a folder of images/videos."""
    path = Path(path)
    results: list[dict] = []
    if path.is_dir():
        files = sorted(p for p in path.rglob("*")
                       if p.suffix.lower() in IMAGE_EXTENSIONS | VIDEO_EXTENSIONS)
        if not files:
            raise RuntimeError(f"No images or videos found under {path}")
        for file in files:
            results.extend(ingest_path(db, client, taxonomy, file,
                                       frame_interval=frame_interval,
                                       max_frames=max_frames, **meta))
        return results
    suffix = path.suffix.lower()
    if suffix in IMAGE_EXTENSIONS:
        results.append(ingest_image_bytes(
            db, client, taxonomy, path.read_bytes(), path.name, **meta))
    elif suffix in VIDEO_EXTENSIONS:
        for name, frame_bytes in extract_video_frames(
                path, frame_interval, max_frames):
            results.append(ingest_image_bytes(
                db, client, taxonomy, frame_bytes, name, **meta))
    else:
        raise RuntimeError(f"Unsupported file type: {path}")
    return results
