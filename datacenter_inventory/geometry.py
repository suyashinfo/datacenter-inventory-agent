"""Bounding-box helpers: IoU, de-duplication, rack U-position estimation.

Detection boxes use the Roboflow convention: ``x``/``y`` are the box centre
in image pixels, ``width``/``height`` are box size in pixels.
"""
from __future__ import annotations


def box_bounds(det: dict) -> tuple[float, float, float, float]:
    """Return (left, top, right, bottom) for a centre-format detection."""
    x, y = float(det["x"]), float(det["y"])
    w, h = float(det["width"]), float(det["height"])
    return x - w / 2, y - h / 2, x + w / 2, y + h / 2


def iou(a: dict, b: dict) -> float:
    al, at, ar, ab = box_bounds(a)
    bl, bt, br, bb = box_bounds(b)
    iw = max(0.0, min(ar, br) - max(al, bl))
    ih = max(0.0, min(ab, bb) - max(at, bt))
    inter = iw * ih
    if inter <= 0:
        return 0.0
    area_a = (ar - al) * (ab - at)
    area_b = (br - bl) * (bb - bt)
    union = area_a + area_b - inter
    return inter / union if union > 0 else 0.0


def dedupe_detections(detections: list[dict], iou_threshold: float = 0.5) -> list[dict]:
    """Drop overlapping same-class detections, keeping the highest confidence."""
    ordered = sorted(detections, key=lambda d: float(d.get("confidence", 0)), reverse=True)
    kept: list[dict] = []
    for det in ordered:
        duplicate = any(
            k.get("class") == det.get("class") and iou(k, det) >= iou_threshold
            for k in kept
        )
        if not duplicate:
            kept.append(det)
    return kept


def estimate_u_position(
    det: dict,
    image_height: float,
    rack_box: dict | None = None,
    total_u: int = 42,
) -> tuple[int, int]:
    """Estimate (bottom U position, height in U) from box geometry.

    If a rack-cabinet detection is available its box defines the rack extent;
    otherwise the full image height is treated as the rack extent. U1 is the
    bottom of the rack, per industry convention. This is an estimate for
    triage and review, not a surveyed position.
    """
    if rack_box is not None:
        _, rack_top, _, rack_bottom = box_bounds(rack_box)
    else:
        rack_top, rack_bottom = 0.0, float(image_height)
    rack_height = max(1.0, rack_bottom - rack_top)
    _, top, _, bottom = box_bounds(det)

    height_u = max(1, round((bottom - top) / rack_height * total_u))
    u_from_bottom = round((rack_bottom - bottom) / rack_height * total_u) + 1
    u_position = min(max(1, u_from_bottom), total_u)
    return u_position, height_u
